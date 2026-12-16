/**
 * Regressions from the #79 architecture review (ADR 0010). Each case is a
 * contract property; the engine is correct when it satisfies the contract,
 * not when it matches earlier behaviour.
 */

import { describe, expect, test } from "vitest"
import {
  Instant,
  SetupError,
  createSandbox,
  createSeam,
  defineManifest,
  expr,
  fixedClock,
  memoryStore,
  rule,
  seededRandom,
  resource,
  type StoreRecord,
  type StoreAdapter,
} from "../index.js"

const clock = fixedClock(Instant.parse("2026-06-01T10:00:00Z"))
const t = (s: string) => Instant.parse(`2026-06-01T${s}Z`)

describe("references are live relations (ADR 0010 §1)", () => {
  const root = defineManifest("root", (m) => {
    const p = m.entry("p", resource("db", "rows"), { id: 1, code: "old" })
    m.entry("c", resource("db", "rows"), { id: 2, code: expr.ref(p, "code") })
    m.entry("n", resource("db", "rows"), {
      id: 3,
      meta: expr.object({ code: expr.ref(p, "code") }),
    })
    return { p }
  })
  const renamed = root.extend("renamed", (m) => m.update(root.handles.p, { code: "new" }))

  test("an inherited reference follows a changed source", async () => {
    const db = memoryStore({ rows: { key: ["id"] } })
    const seam = createSeam({ stores: { db }, clock, random: seededRandom(1) })
    const fixture = await seam.setup(root)
    // The application changes the source but not the referencing rows.
    db.update("rows", { id: 1 }, { code: "new" })
    const result = await seam.verify(renamed, { before: fixture })
    expect(result.passed).toBe(false)
    expect(result.failures.map((f) => f.path).sort()).toEqual(["c.code", "n.meta.code"])
    // When the application updates them too, the same contract passes.
    db.update("rows", { id: 2 }, { code: "new" })
    db.update("rows", { id: 3 }, { meta: { code: "new" } })
    expect((await seam.verify(renamed, { before: fixture })).failures).toEqual([])
  })

  test("setting up the descendant resolves the same relation", async () => {
    const db = memoryStore({ rows: { key: ["id"] } })
    await createSeam({ stores: { db }, clock, random: seededRandom(1) }).setup(renamed)
    expect(db.all("rows").find((r) => r.id === 2)!.code).toBe("new")
  })
})

describe("a located persistent entry keeps its identity (ADR 0010 §2)", () => {
  const root = defineManifest("root", (m) => ({
    a: m.entry("a", resource("db", "rows"), { status: "old" }),
  }))
  const updated = root.extend("updated", (m) => m.update(root.handles.a, { status: "new" }))

  test("an inserted look-alike never passes as an update", async () => {
    const db = memoryStore({ rows: { key: ["id"], generated: ["id"] } })
    const seam = createSeam({ stores: { db }, clock, random: seededRandom(1) })
    const fixture = await seam.setup(root)
    db.insert("rows", { status: "new" }) // the application inserted instead of updating
    const result = await seam.verify(updated, { before: fixture })
    expect(result.passed).toBe(false)
    db.update("rows", { id: 1 }, { status: "new" })
    db.delete("rows", { id: 2 })
    expect((await seam.verify(updated, { before: fixture })).failures).toEqual([])
  })
})

describe("a fixture is exactly what setup constructed, read back (ADR 0010 §3)", () => {
  test("a value changed after it was written fails setup, even if the rule still accepts it", async () => {
    const db = memoryStore({ rows: { key: ["id"] }, logs: { key: ["id"] } })
    // Writing a log row "triggers" a change of the first row to the other
    // member of the same rule.
    const store: StoreAdapter = {
      target: async () => ({ kind: "memory" as const }),
      resources: db.resources,
      discover: (r, f) => db.discover(r, f),
      async materialize(resource, values) {
        const row = db.insert(resource, values)
        if (resource === "logs") {
          const kind = db.all("rows")[0]!.kind
          db.update("rows", { id: 1 }, { kind: kind === "a" ? "b" : "a" })
        }
        return row
      },
    }
    const seam = createSeam({ stores: { db: store }, clock, random: seededRandom(4) })
    const manifest = defineManifest("s", (m) => {
      m.entry("a", resource("db", "rows"), { id: 1, kind: rule.oneOf(["a", "b"]) })
      m.entry("log", resource("db", "logs"), { id: 1, note: "x" })
    })
    const error = (await seam.setup(manifest).catch((e: unknown) => e)) as SetupError
    expect(error).toBeInstanceOf(SetupError)
    expect(error.failures.map((f) => f.path)).toEqual(["a.kind"])
  })

  test("the returned snapshot is the readback", async () => {
    const db = memoryStore({ rows: { key: ["id"], generated: ["id"] } })
    const seam = createSeam({ stores: { db }, clock, random: seededRandom(1) })
    const fixture = await seam.setup(
      defineManifest("s", (m) =>
        m.entry("a", resource("db", "rows"), { id: expr.generated(), x: 1 }),
      ),
    )
    expect(fixture.entries.a!.fields.x!.provenance).toBe("materialized")
    expect(fixture.entries.a!.identity).toBe("bound")
  })
})

describe("event provenance belongs to the sandbox (ADR 0010 §4)", () => {
  const signedUp = defineManifest("signedUp", (m) => ({
    user: m.entry("user", resource("db", "users"), {
      id: expr.generated(),
      email: "a@example.test",
    }),
  }))
  const welcomed = signedUp.extend("welcomed", (m) =>
    m.entry("welcome", resource("db", "mails"), {
      id: expr.generated(),
      sentAt: expr.generated(),
      to: expr.ref(signedUp.handles.user, "email"),
    }),
  )
  const stores = () => {
    const db = memoryStore({
      users: { key: ["id"], generated: ["id"] },
      mails: { key: ["id"], generated: ["id", "sentAt"], kind: "event", occurredAt: "sentAt" },
    })
    const store: StoreAdapter = {
      target: async () => ({ kind: "memory" as const }),
      resources: db.resources,
      discover: (r, f) => db.discover(r, f),
      materialize: async (r, v) =>
        db.insert(r, r === "mails" ? { sentAt: t("10:00:00"), ...v } : v),
    }
    return { db, store }
  }

  test("another instance on the same sandbox never takes a setup's mail as evidence", async () => {
    const { store } = stores()
    const sandbox = createSandbox({ name: "shared", stores: { db: store } })
    const a = createSeam({ sandbox, clock, random: seededRandom(1) })
    const b = createSeam({ sandbox, clock, random: seededRandom(2) })
    await a.setup(welcomed)
    const result = await b.verify(welcomed, {
      window: { start: t("09:00:00"), end: t("11:00:00") },
    })
    expect(result.passed).toBe(false)
  })

  test("an event write whose result cannot be recorded taints the type", async () => {
    const { db } = stores()
    const broken: StoreAdapter = {
      target: async () => ({ kind: "memory" as const }),
      resources: db.resources,
      discover: (r, f) => db.discover(r, f),
      // Sends the mail, then returns a record without its key.
      async materialize(r, v) {
        const row = db.insert(r, r === "mails" ? { sentAt: t("10:00:00"), ...v } : v)
        return r === "mails" ? ({ ...row, id: undefined } as unknown as StoreRecord) : row
      },
    }
    const seam = createSeam({ stores: { db: broken }, clock, random: seededRandom(1) })
    await expect(seam.setup(welcomed)).rejects.toThrow()
    await expect(
      seam.verify(welcomed, { window: { start: t("09:00:00"), end: t("11:00:00") } }),
    ).rejects.toThrow(/could not record/)
  })
})

describe("locations are canonical (ADR 0010 §5)", () => {
  /** A store whose discovery returns exactly the given records. */
  const fixed = (records: StoreRecord[], key = ["id"]): StoreAdapter => ({
    target: async () => ({ kind: "memory" as const }),
    resources: { rows: { key, capabilities: { setup: true, discover: "all" } } },
    discover: async () => records,
    materialize: async (_r, v) => v,
  })

  test("a structured key value is refused instead of collapsing records", async () => {
    const store = fixed([
      { id: { "a: 1, b": 2 }, tag: "x" },
      { id: { a: 1, b: 2 }, tag: "x" },
    ] as unknown as StoreRecord[])
    const seam = createSeam({ stores: { db: store }, clock, random: seededRandom(1) })
    const manifest = defineManifest("s", (m) => m.complete(resource("db", "rows"), { tag: "x" }))
    await expect(seam.verify(manifest)).rejects.toThrow(/key field "id" must be a scalar/)
  })

  test("a missing or null key field is refused", async () => {
    const seam = createSeam({
      stores: { db: fixed([{ tag: "x" }]) },
      clock,
      random: seededRandom(1),
    })
    await expect(
      seam.verify(defineManifest("s", (m) => m.complete(resource("db", "rows"), { tag: "x" }))),
    ).rejects.toThrow(/key field "id"/)
  })

  test("two different records at one location are refused; identical duplicates merge", async () => {
    const twins = fixed([
      { id: 1, tag: "x" },
      { id: 1, tag: "x" },
    ])
    const seam = createSeam({ stores: { db: twins }, clock, random: seededRandom(1) })
    const one = defineManifest("s", (m) => {
      m.entry("a", resource("db", "rows"), { id: 1, tag: "x" })
      m.complete(resource("db", "rows"), { tag: "x" })
    })
    expect((await seam.verify(one)).failures).toEqual([])
    const conflicting = createSeam({
      stores: {
        db: fixed([
          { id: 1, tag: "x" },
          { id: 1, tag: "y" },
        ]),
      },
      clock,
      random: seededRandom(1),
    })
    await expect(conflicting.verify(one)).rejects.toThrow(/two different records at one location/)
  })

  test("equal composite keys in a different field order are one location", async () => {
    const store = fixed([{ b: 2, a: 1, tag: "x" }], ["a", "b"])
    const seam = createSeam({ stores: { db: store }, clock, random: seededRandom(1) })
    const manifest = defineManifest("s", (m) => {
      m.entry("r", resource("db", "rows"), { a: 1, b: 2, tag: "x" })
      m.complete(resource("db", "rows"), { tag: "x" })
    })
    expect((await seam.verify(manifest)).failures).toEqual([])
  })
})

describe("diagnosis never changes a decision (ADR 0010 §7)", () => {
  test("an invalid component publishes no bindings", async () => {
    const db = memoryStore({
      rows: { key: ["id"], generated: ["id"] },
      refs: { key: ["id"], generated: ["id"] },
    })
    db.insert("rows", { tag: "x" })
    db.insert("rows", { tag: "x" }) // an extra row breaks the complete scope
    const manifest = defineManifest("s", (m) => {
      m.entry("a", resource("db", "rows"), { id: expr.generated(), tag: "x" })
      m.complete(resource("db", "rows"), { tag: "x" })
    })
    const result = await createSeam({ stores: { db }, clock, random: seededRandom(1) }).verify(
      manifest,
    )
    expect(result.passed).toBe(false)
    expect(result.snapshot.verdict).toBe("violated")
    expect(result.snapshot.entries).toEqual({})
  })

  test("verification without explanation decides the same", async () => {
    const db = memoryStore({ rows: { key: ["id"], generated: ["id"] } })
    db.insert("rows", { tag: "x", n: 1 })
    db.insert("rows", { tag: "y", n: 2 })
    db.insert("rows", { tag: "z", n: 3 })
    const manifest = defineManifest("s", (m) => {
      m.entry("a", resource("db", "rows"), { id: expr.generated(), tag: "x", n: 9 }) // fails; closest is row 1
      m.entry("b", resource("db", "rows"), { id: expr.generated(), n: 2 })
      m.complete(resource("db", "rows"), {})
    })
    const seam = createSeam({ stores: { db }, clock, random: seededRandom(1) })
    const explained = await seam.verify(manifest)
    const silent = await seam.verify(manifest, { explain: false })
    expect(explained.snapshot.verdict).toBe("violated")
    const decision = (r: typeof explained) => ({
      passed: r.passed,
      verdict: r.snapshot.verdict,
      outcomes: Object.fromEntries(
        Object.entries(r.snapshot.entries).map(([k, e]) => [k, [e.identity, e.location]]),
      ),
    })
    expect(decision(silent)).toEqual(decision(explained))
  })
})
