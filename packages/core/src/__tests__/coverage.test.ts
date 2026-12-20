/**
 * Verification coverage (ADR 0015): what one verification checked, derived
 * from the decision, without values, queries or search.
 */

import { readFileSync } from "node:fs"
import { describe, expect, test } from "vitest"
import {
  Instant,
  createSandbox,
  createSeam,
  defineManifest,
  expr,
  fixedClock,
  memoryStore,
  resource,
  rule,
  seededRandom,
  type StoreAdapter,
} from "../index.js"
import { coverageOf } from "../coverage.js"
import { decide } from "../decide.js"
import { makePlan } from "../plan.js"
import { ledgerOf } from "../sandbox.js"

const rows = (name: string) => resource("db", name)
const clock = fixedClock(Instant.parse("2026-06-01T10:00:00Z"))
const gen = { key: ["id"], generated: ["id"] }

describe("identity and verdict", () => {
  test("satisfied: bound and ambiguous entries; nothing about locations", async () => {
    const db = memoryStore({ orders: gen, users: gen })
    db.insert("orders", { status: "new" })
    db.insert("orders", { status: "new" })
    db.insert("users", { email: "kim@example.test" })
    const m = defineManifest("m", (s) => {
      s.entry("a", rows("orders"), { id: expr.generated(), status: "new" })
      s.entry("b", rows("orders"), { id: expr.generated(), status: "new" })
      s.entry("u", rows("users"), { id: expr.generated(), email: "kim@example.test" })
    })
    const r = await createSeam({ stores: { db }, clock, random: seededRandom(1) }).verify(m)
    expect(r.coverage.verdict).toBe("satisfied")
    expect(r.coverage.entries.a!.identity).toBe("ambiguous")
    expect(r.coverage.entries.u!.identity).toBe("bound")
    expect(r.coverage.entries.u!.role).toBe("checked")
    expect(JSON.stringify(r.coverage)).not.toMatch(/kim@example|"location"/)
  })

  test("violated: every checked entry is undecided", async () => {
    const db = memoryStore({ users: gen })
    db.insert("users", { email: "other@example.test" })
    const m = defineManifest("m", (s) =>
      s.entry("u", rows("users"), { id: expr.generated(), email: "kim@example.test" }),
    )
    const r = await createSeam({ stores: { db }, clock }).verify(m)
    expect(r.coverage.verdict).toBe("violated")
    expect(r.coverage.entries.u!.identity).toBe("undecided")
    expect(r.coverage.inconclusive).toBeUndefined()
  })

  test.each([false, true])(
    "inconclusive: the phase, and no identity (concat %s)",
    async (concat) => {
      const db = memoryStore({ p: gen, c: gen })
      const sandbox = createSandbox({ stores: { db } })
      for (let i = 0; i < 3; i++) {
        const p = db.insert("p", { kind: "p" })
        db.insert("c", { parent: concat ? "p" + String(p.id) : p.id! })
      }
      const m = defineManifest("m", (s) => {
        for (let i = 0; i < 3; i++) {
          const p = s.entry(`p${i}`, rows("p"), { id: expr.generated(), kind: "p" })
          s.entry(`c${i}`, rows("c"), {
            id: expr.generated(),
            parent: concat ? expr.concat("p", expr.ref(p, "id")) : expr.ref(p, "id"),
          })
        }
      })
      const env = {
        sandbox: sandbox.name,
        sandboxId: sandbox.id,
        stores: sandbox.stores,
        ledger: ledgerOf(sandbox),
        random: seededRandom(1),
      }
      const plan = makePlan(env, m, { kind: "application" })
      // Growing budgets: no solution yet, then a solution with identities
      // undecided, then satisfied. Each inconclusive coverage says which.
      const phases = new Set<string>()
      for (let budget = 1; budget < 100_000; budget *= 2) {
        const decision = await decide(env, plan, clock.now(), budget)
        const coverage = coverageOf(env, plan, decision)
        if (coverage.verdict === "satisfied") break
        expect(coverage.verdict).toBe("inconclusive")
        phases.add(coverage.inconclusive!.phase)
        expect(Object.values(coverage.entries).every((e) => e.identity === "undecided")).toBe(true)
      }
      expect([...phases].sort()).toEqual(["identity", "witness"])
    },
  )
})

describe("how each field was checked", () => {
  const world = () => {
    const db = memoryStore({
      orders: {
        ...gen,
        secrets: ["pin"],
        fields: {
          id: { type: "number", nullable: false },
          status: { type: "string", nullable: false },
          meta: { type: "json", nullable: true },
          note: { type: "string", nullable: true },
          pin: { type: "string", nullable: true },
        },
      },
      customers: gen,
    })
    const store: StoreAdapter = { ...db, checkSecret: async () => true }
    return { db, seam: createSeam({ stores: { db: store }, clock, random: seededRandom(1) }) }
  }
  const root = defineManifest("root", (s) => {
    const customer = s.entry("customer", rows("customers"), { id: expr.generated(), name: "a" })
    const order = s.entry("order", rows("orders"), {
      id: expr.generated(),
      status: "new",
      meta: expr.object({ by: expr.ref(customer, "id"), tag: "x" }),
      pin: "1234",
    })
    return { order }
  })
  const paid = root.extend("paid", (s) => s.update(root.handles.order, { status: "paid" }))

  test("without before: everything against its expression, nothing redeclared or pinned", async () => {
    const { seam } = world()
    await seam.setup(root)
    const order = (await seam.verify(root)).coverage.entries.order!
    expect(order.pinned).toBe(false)
    expect(order.fields.status).toEqual({
      expression: "literal",
      against: "expression",
      redeclared: false,
      references: [],
      secret: false,
    })
    expect(order.fields.meta).toEqual({
      expression: "structure",
      against: "expression",
      redeclared: false,
      references: ["customer"],
      secret: false,
    })
    expect(order.fields.pin!.secret).toBe(true)
    expect(order.fields.id!.expression).toBe("generated")
    // The schema is known: `note` is declared by the store, constrained by no entry.
    expect(order.unconstrained).toEqual(["note"])
  })

  test("with before: pinned, framed fields, a redeclared field, live references", async () => {
    const { db, seam } = world()
    const fixture = await seam.setup(root)
    db.update("orders", {}, { status: "paid" })
    const order = (await seam.verify(paid, { before: fixture })).coverage.entries.order!
    expect(order.pinned).toBe(true)
    expect(order.fields.status).toMatchObject({ against: "expression", redeclared: true })
    // A generated id is held at the value `before` observed, not free to change.
    expect(order.fields.id).toMatchObject({
      expression: "generated",
      against: "observed",
      redeclared: false,
    })
    // A structure mixing a reference and a fixed value: held at the observed
    // value, with its reference checked live.
    expect(order.fields.meta).toMatchObject({ against: "observed", references: ["customer"] })
    // A secret is never observed, so it is always checked against its expression.
    expect(order.fields.pin).toMatchObject({ against: "expression", secret: true })
  })

  test("a store without a schema: unconstrained fields are unknown, not none", async () => {
    const db = memoryStore({ customers: gen })
    db.insert("customers", { name: "a", email: "a@example.test" })
    db.insert("customers", { name: "b", email: "b@example.test" })
    const m = defineManifest("m", (s) => {
      s.entry("a", rows("customers"), { id: expr.generated(), name: "a", email: "a@example.test" })
      s.entry("b", rows("customers"), { id: expr.generated(), name: "b" })
    })
    const c = (await createSeam({ stores: { db }, clock }).verify(m)).coverage
    expect(c.entries.a!.unconstrained).toBe("unknown")
    // Per entry: `a` constrains email, `b` does not.
    expect(Object.keys(c.entries.a!.fields)).toContain("email")
    expect(Object.keys(c.entries.b!.fields)).not.toContain("email")
  })
})

describe("events, scopes and removals", () => {
  test("a carried event is carried, not checked; scopes and removals are listed without values", async () => {
    const db = memoryStore({
      mails: { ...gen, kind: "event", occurredAt: "at" },
      orders: gen,
      users: gen,
    })
    const seam = createSeam({ stores: { db }, clock, random: seededRandom(1) })
    const window = {
      start: Instant.parse("2026-06-01T10:00:00Z"),
      end: Instant.parse("2026-06-01T10:00:10Z"),
    }
    db.insert("mails", {
      to: "secret-address@example.test",
      at: Instant.parse("2026-06-01T10:00:01Z"),
    })
    db.insert("users", { name: "u" })
    db.insert("users", { name: "u" })
    db.insert("orders", { state: "old" })
    const root = defineManifest("root", (s) => {
      s.entry("mail", rows("mails"), {
        id: expr.generated(),
        at: rule.instantInWindow(),
        to: "secret-address@example.test",
      })
      return { order: s.entry("order", rows("orders"), { id: expr.generated(), state: "old" }) }
    })
    const first = await seam.verify(root, { window })
    db.delete("orders", {})
    const next = root.extend("next", (s) => {
      s.remove(root.handles.order)
      // Two users, so `u` is ambiguous; the scopes reference it.
      const u = s.entry("u", rows("users"), { id: expr.generated(), name: "u" })
      s.complete(rows("orders"), { owner: expr.ref(u, "id") })
      s.absent(rows("users"), { name: "nobody" })
    })
    const c = (
      await seam.verify(next, {
        before: first.snapshot,
        window: {
          start: Instant.parse("2026-06-01T10:00:20Z"),
          end: Instant.parse("2026-06-01T10:00:30Z"),
        },
      })
    ).coverage
    expect(c.verdict).toBe("satisfied")
    expect(c.entries.mail).toMatchObject({ role: "carried", fields: {} })
    expect(c.entries.u!.identity).toBe("ambiguous")
    expect(c.removals).toEqual(["order"])
    expect(c.scopes).toEqual([
      { kind: "complete", store: "db", resource: "orders", fields: ["owner"], references: ["u"] },
      { kind: "absent", store: "db", resource: "users", fields: ["name"], references: [] },
    ])
    const json = JSON.stringify(c)
    expect(json).not.toMatch(/secret-address|nobody|"old"/)
  })
})

describe("coverage never changes the decision and costs no I/O", () => {
  test("the same coverage with and without explanation; no extra reads", async () => {
    const db = memoryStore({ users: gen })
    db.insert("users", { email: "x@example.test" })
    let reads = 0
    const store: StoreAdapter = {
      ...db,
      discover: async (resource, filters) => {
        reads++
        return db.discover(resource, filters)
      },
    }
    const sandbox = createSandbox({ stores: { db: store } })
    const seam = createSeam({ sandbox, clock })
    const m = defineManifest("m", (s) =>
      s.entry("u", rows("users"), { id: expr.generated(), email: "y@example.test" }),
    )
    const silent = await seam.verify(m, { explain: false })
    const explained = await seam.verify(m)
    expect(explained.coverage).toEqual(silent.coverage)
    expect(silent.coverage.verdict).toBe(silent.snapshot.verdict)
    // Coverage from the plan and decision alone: computing it again reads nothing.
    const env = {
      sandbox: sandbox.name,
      sandboxId: sandbox.id,
      stores: sandbox.stores,
      ledger: ledgerOf(sandbox),
      random: seededRandom(1),
    }
    const plan = makePlan(env, m, { kind: "application" })
    const decision = await decide(env, plan, clock.now())
    const before = reads
    coverageOf(env, plan, decision)
    expect(reads).toBe(before)
  })
})

describe("the published JSON Schema describes the coverage", () => {
  // A minimal validator for the schema's subset: objects, arrays, enums,
  // const, oneOf and local $ref.
  type Schema = Record<string, unknown>
  const schema = JSON.parse(
    readFileSync(new URL("../../../../docs/coverage.schema.json", import.meta.url), "utf8"),
  ) as Schema
  const resolve = (s: Schema): Schema =>
    typeof s.$ref === "string"
      ? (schema.$defs as Record<string, Schema>)[s.$ref.split("/").pop()!]!
      : s
  const valid = (value: unknown, raw: Schema): boolean => {
    const s = resolve(raw)
    if (s.enum) return (s.enum as unknown[]).includes(value)
    if ("const" in s) return value === s.const
    if (s.oneOf) return (s.oneOf as Schema[]).some((o) => valid(value, o))
    if (s.type === "string") return typeof value === "string"
    if (s.type === "boolean") return typeof value === "boolean"
    if (s.type === "array")
      return Array.isArray(value) && value.every((v) => valid(v, s.items as Schema))
    if (s.type === "object") {
      if (typeof value !== "object" || value === null) return false
      const o = value as Record<string, unknown>
      if (!((s.required as string[] | undefined) ?? []).every((k) => k in o)) return false
      const props = (s.properties as Record<string, Schema> | undefined) ?? {}
      return Object.entries(o).every(([k, v]) =>
        props[k]
          ? valid(v, props[k])
          : s.additionalProperties === false
            ? false
            : s.additionalProperties
              ? valid(v, s.additionalProperties as Schema)
              : true,
      )
    }
    return true
  }

  test("satisfied, violated and inconclusive coverages validate", async () => {
    const db = memoryStore({
      users: {
        ...gen,
        fields: {
          id: { type: "number", nullable: false },
          name: { type: "string", nullable: false },
        },
      },
    })
    db.insert("users", { name: "a" })
    const seam = createSeam({ stores: { db }, clock })
    const ok = defineManifest("ok", (s) =>
      s.entry("u", rows("users"), { id: expr.generated(), name: "a" }),
    )
    const bad = defineManifest("bad", (s) =>
      s.entry("u", rows("users"), { id: expr.generated(), name: "b" }),
    )
    for (const m of [ok, bad]) expect(valid((await seam.verify(m)).coverage, schema)).toBe(true)
    expect(
      valid(
        {
          verdict: "inconclusive",
          inconclusive: { phase: "identity" },
          entries: {},
          removals: [],
          scopes: [],
          resourceTypes: [],
        },
        schema,
      ),
    ).toBe(true)
    expect(
      valid(
        { verdict: "passed", entries: {}, removals: [], scopes: [], resourceTypes: [] },
        schema,
      ),
    ).toBe(false)
  })
})

describe("review of #106", () => {
  test("an entry or field named __proto__ stays in the coverage", async () => {
    const db = memoryStore({ rows: { key: ["id"] } })
    db.insert("rows", JSON.parse('{"id":1,"__proto__":"x"}'))
    const m = defineManifest("m", (s) =>
      s.entry("__proto__", rows("rows"), JSON.parse('{"id":1,"__proto__":"x"}')),
    )
    const c = (await createSeam({ stores: { db }, clock }).verify(m)).coverage
    expect(Object.hasOwn(c.entries, "__proto__")).toBe(true)
    expect(Object.hasOwn(c.entries["__proto__"]!.fields, "__proto__")).toBe(true)
    expect(JSON.stringify(c)).toContain('"__proto__":{"store"')
  })

  test("a carried event claims no identity when the run is not satisfied", async () => {
    const db = memoryStore({ mails: { ...gen, kind: "event", occurredAt: "at" }, users: gen })
    const seam = createSeam({ stores: { db }, clock, random: seededRandom(1) })
    const window = {
      start: Instant.parse("2026-06-01T10:00:00Z"),
      end: Instant.parse("2026-06-01T10:00:10Z"),
    }
    db.insert("mails", { to: "a", at: Instant.parse("2026-06-01T10:00:01Z") })
    const root = defineManifest("root", (s) =>
      s.entry("mail", rows("mails"), { id: expr.generated(), at: rule.instantInWindow(), to: "a" }),
    )
    const first = await seam.verify(root, { window })
    const next = root.extend("next", (s) =>
      s.entry("u", rows("users"), { id: expr.generated(), name: "missing" }),
    )
    const c = (await seam.verify(next, { before: first.snapshot, window })).coverage
    expect(c.verdict).toBe("violated")
    expect(c.entries.mail).toMatchObject({ role: "carried", identity: "undecided" })
  })

  test("resource types are those the run read: a removal's type in, an unread type out", async () => {
    const db = memoryStore({ orders: gen, gone: gen, users: gen })
    const seam = createSeam({ stores: { db }, clock, random: seededRandom(1) })
    db.insert("gone", { k: 1 })
    const root = defineManifest("root", (s) => ({
      g: s.entry("g", rows("gone"), { id: expr.generated(), k: 1 }),
    }))
    const fixture = await seam.verify(root)
    db.delete("gone", {})
    const removed = root.extend("removed", (s) => s.remove(root.handles.g))
    const c = (await seam.verify(removed, { before: fixture.snapshot })).coverage
    expect(c.resourceTypes).toEqual([{ store: "db", resource: "gone" }])
  })
})
