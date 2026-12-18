/**
 * The soundness audit of the core (false positives first). Each test states
 * the property it checks through the public API; `consistent` checks that
 * passed, verdict, failures and entries agree on every probe.
 */

import { describe, expect, test } from "vitest"
import {
  Instant,
  SetupError,
  LocalDateTime,
  createSandbox,
  createSeam,
  defineManifest,
  expr,
  fixedClock,
  memoryStore,
  resource,
  rule,
  seededRandom,
  type EntryHandle,
  type Manifest,
  type Snapshot,
  type StoreAdapter,
  type VerifyResult,
} from "../index.js"
import { Literal } from "../expr.js"

const clock = fixedClock(Instant.parse("2026-06-01T10:00:00Z"))
const gen = { key: ["id"], generated: ["id"] }
/** An untyped handle of the memory store's resource `name`. */
const rows = (name: string) => resource("db", name)

/** Verdict, passed, failures and entries must agree (DESIGN.md §3, ADR 0011 §3–4). */
function consistent(r: VerifyResult, m: Manifest): void {
  expect(r.passed).toBe(r.snapshot.verdict === "satisfied")
  if (r.passed) {
    expect(r.failures).toEqual([])
    expect(Object.keys(r.snapshot.entries).sort()).toEqual([...m.entries.keys()].sort())
  } else {
    expect(r.failures.length).toBeGreaterThan(0)
    expect(r.snapshot.entries).toEqual({})
  }
  expect(Object.isFrozen(r.snapshot)).toBe(true)
  expect(Object.isFrozen(r.snapshot.entries)).toBe(true)
}

async function check(seam: ReturnType<typeof createSeam>, m: Manifest, options = {}) {
  const r = await seam.verify(m, options)
  consistent(r, m)
  return r
}

// ---------------------------------------------------------------------------
describe("A. identity, references, assignment", () => {
  test("globally inconsistent references: every entry has candidates, no solution", async () => {
    const db = memoryStore({ p: gen, c: gen })
    const seam = createSeam({ stores: { db }, clock, random: seededRandom(1) })
    const p1 = db.insert("p", { k: "x" })
    db.insert("p", { k: "x" })
    // Both children point at p1: a and b need distinct parents, each with a child.
    db.insert("c", { parent: p1.id! })
    db.insert("c", { parent: p1.id! })
    const m = defineManifest("m", (m) => {
      const a = m.entry("a", rows("p"), { id: expr.generated(), k: "x" })
      const b = m.entry("b", rows("p"), { id: expr.generated(), k: "x" })
      m.entry("ca", rows("c"), { id: expr.generated(), parent: expr.ref(a, "id") })
      m.entry("cb", rows("c"), { id: expr.generated(), parent: expr.ref(b, "id") })
    })
    expect((await check(seam, m)).snapshot.verdict).toBe("violated")
  })

  test("overlapping complete scopes: a resource in both is required once", async () => {
    const db = memoryStore({ r: gen })
    const seam = createSeam({ stores: { db }, clock, random: seededRandom(1) })
    db.insert("r", { s: "a", k: "x" })
    db.insert("r", { s: "a", k: "y" })
    const m = defineManifest("m", (m) => {
      m.entry("e1", rows("r"), { id: expr.generated(), s: "a", k: "x" })
      m.entry("e2", rows("r"), { id: expr.generated(), s: "a", k: "y" })
      m.complete(rows("r"), { s: "a" })
      m.complete(rows("r"), { k: "x" })
    })
    expect((await check(seam, m)).passed).toBe(true)
    db.insert("r", { s: "b", k: "x" }) // inside the second scope only
    expect((await check(seam, m)).snapshot.verdict).toBe("violated")
  })

  test("a reference in a complete scope's where depends on the assignment", async () => {
    const db = memoryStore({ u: gen, o: gen })
    const seam = createSeam({ stores: { db }, clock, random: seededRandom(1) })
    const u1 = db.insert("u", { name: "n" })
    db.insert("o", { owner: u1.id!, t: 1 })
    const m = defineManifest("m", (m) => {
      const user = m.entry("user", rows("u"), { id: expr.generated(), name: "n" })
      m.entry("order", rows("o"), { id: expr.generated(), owner: expr.ref(user, "id") })
      m.complete(rows("o"), { owner: expr.ref(user, "id") })
    })
    expect((await check(seam, m)).passed).toBe(true)
    db.insert("o", { owner: u1.id!, t: 2 })
    expect((await check(seam, m)).snapshot.verdict).toBe("violated")
  })

  test("a reference nested in an object/array keeps key sets and lengths", async () => {
    const db = memoryStore({ u: gen, d: { key: ["id"] } })
    const seam = createSeam({ stores: { db }, clock, random: seededRandom(1) })
    const u = db.insert("u", { name: "n" })
    db.insert("d", { id: 1, meta: { owner: u.id!, tags: [u.id!, "x"] } })
    const m = defineManifest("m", (m) => {
      const user = m.entry("user", rows("u"), { id: expr.generated(), name: "n" })
      m.entry("doc", rows("d"), {
        id: 1,
        meta: expr.object({
          owner: expr.ref(user, "id"),
          tags: expr.array([expr.ref(user, "id"), "x"]),
        }),
      })
    })
    expect((await check(seam, m)).passed).toBe(true)
    db.update("d", { id: 1 }, { meta: { owner: u.id!, tags: [u.id!, "x"], extra: 1 } })
    expect((await check(seam, m)).passed).toBe(false)
    db.update("d", { id: 1 }, { meta: { owner: u.id!, tags: [u.id!, "x", "y"] } })
    expect((await check(seam, m)).passed).toBe(false)
    db.update("d", { id: 1 }, { meta: { owner: (u.id as number) + 1, tags: [u.id!, "x"] } })
    expect((await check(seam, m)).passed).toBe(false)
    db.update("d", { id: 1 }, { meta: { tags: [u.id!, "x"] } })
    expect((await check(seam, m)).passed).toBe(false)
  })

  test("composite keys: pins hold both fields", async () => {
    const db = memoryStore({ r: { key: ["a", "b"] } })
    const seam = createSeam({ stores: { db }, clock, random: seededRandom(1) })
    const root = defineManifest("root", (m) =>
      m.entry("x", rows("r"), { a: rule.integer({ min: 1, max: 2 }), b: 1, v: "k" }),
    )
    db.insert("r", { a: 1, b: 1, v: "k" })
    const first = await check(seam, root)
    expect(first.snapshot.entries.x!.location).toEqual({ a: 1, b: 1 })
    db.delete("r", { a: 1, b: 1 })
    db.insert("r", { a: 2, b: 1, v: "k" }) // a look-alike at another composite location
    expect(
      (
        await check(
          seam,
          root.extend("c", () => {}),
          { before: first.snapshot },
        )
      ).passed,
    ).toBe(false)
    expect((await check(seam, root)).passed).toBe(true) // without before, a state check passes
  })

  test("a declared null literal never matches a missing field", async () => {
    const db = memoryStore({ r: { key: ["id"] } })
    const seam = createSeam({ stores: { db }, clock, random: seededRandom(1) })
    db.insert("r", { id: 1 })
    const m = defineManifest("m", (m) => m.entry("x", rows("r"), { id: 1, note: null }))
    expect((await check(seam, m)).passed).toBe(false)
    db.update("r", { id: 1 }, { note: null })
    expect((await check(seam, m)).passed).toBe(true)
  })

  test("a reversed, duplicated discovery gives the same verdict and identities", async () => {
    const db = memoryStore({ p: gen, c: gen })
    for (let i = 0; i < 3; i++) {
      const p = db.insert("p", { k: "x" })
      db.insert("c", { parent: p.id!, n: i })
    }
    const weird: StoreAdapter = {
      target: async () => ({ kind: "memory" as const }),
      resources: db.resources,
      materialize: (r, v) => db.materialize(r, v),
      async discover(r, f) {
        const rows = await db.discover(r, f)
        return [...rows, ...rows].reverse()
      },
    }
    const m = defineManifest("m", (m) => {
      for (let i = 0; i < 3; i++) {
        const p = m.entry(`p${i}`, rows("p"), { id: expr.generated(), k: "x" })
        m.entry(`c${i}`, rows("c"), { id: expr.generated(), n: i, parent: expr.ref(p, "id") })
      }
    })
    const summary = (r: VerifyResult) =>
      JSON.stringify(
        Object.entries(r.snapshot.entries)
          .map(([k, e]) => [k, e.identity, e.location ?? null])
          .sort(),
      )
    const a = await check(createSeam({ stores: { db }, clock }), m)
    const b = await check(createSeam({ stores: { db: weird }, clock }), m)
    expect(a.passed).toBe(true)
    expect(summary(b)).toBe(summary(a))
    expect(Object.values(a.snapshot.entries).every((e) => e.identity === "bound")).toBe(true)
  })
})

// ---------------------------------------------------------------------------
describe("B. before, snapshots, frame", () => {
  test("a pinned row deleted and re-inserted identically (new generated key) fails", async () => {
    const db = memoryStore({ o: gen })
    const seam = createSeam({ stores: { db }, clock, random: seededRandom(1) })
    const root = defineManifest("root", (m) =>
      m.entry("o", rows("o"), { id: expr.generated(), s: "new" }),
    )
    const fixture = await seam.setup(root)
    const id = fixture.entries.o!.location!.id!
    db.delete("o", { id })
    db.insert("o", { s: "new" })
    const r = await check(
      seam,
      root.extend("next", () => {}),
      { before: fixture },
    )
    expect(r.passed).toBe(false)
  })

  test("a carried literal changed without a declaration fails; an undeclared field does not count", async () => {
    const db = memoryStore({ o: gen })
    const seam = createSeam({ stores: { db }, clock, random: seededRandom(1) })
    const root = defineManifest("root", (m) =>
      m.entry("o", rows("o"), { id: expr.generated(), code: rule.token({ length: 4 }) }),
    )
    const fixture = await seam.setup(root)
    const id = fixture.entries.o!.location!.id!
    const next = root.extend("next", () => {})
    db.update("o", { id }, { other: "changed" }) // outside the frame
    expect((await check(seam, next, { before: fixture })).passed).toBe(true)
    db.update("o", { id }, { code: "ZZZZ" }) // still a member of the rule
    expect((await check(seam, next, { before: fixture })).passed).toBe(false)
  })

  test("snapshots are frozen and mutating one throws", async () => {
    const db = memoryStore({ o: gen })
    const seam = createSeam({ stores: { db }, clock, random: seededRandom(1) })
    const root = defineManifest("root", (m) =>
      m.entry("o", rows("o"), { id: expr.generated(), s: "a" }),
    )
    const fixture = await seam.setup(root)
    const o = fixture.entries.o!
    expect(Object.isFrozen(o)).toBe(true)
    expect(Object.isFrozen(o.fields)).toBe(true)
    expect(Object.isFrozen(o.fields.s)).toBe(true)
    expect(Object.isFrozen(o.location)).toBe(true)
    expect(() => {
      ;(o.fields as Record<string, unknown>).s = { value: "b", provenance: "observed" }
    }).toThrow()
  })

  test("a published manifest cannot be changed through its maps", async () => {
    const db = memoryStore({ o: gen })
    const seam = createSeam({ stores: { db }, clock, random: seededRandom(1) })
    const m = defineManifest("m", (m) => {
      m.entry("a", rows("o"), { id: expr.generated(), s: "paid" })
    })
    db.insert("o", { s: "new" }) // violates the contract
    expect((await check(seam, m)).passed).toBe(false)
    // A published manifest "never changes" (manifest.ts:121), but its maps are mutable.
    const fields = m.entries.get("a")!.fields as Map<string, { expr: unknown; layer: number }>
    try {
      fields.set("s", { expr: new Literal("new"), layer: 0 })
    } catch {
      // frozen: fine
    }
    // The same manifest object must keep its meaning.
    expect((await check(seam, m)).passed).toBe(false)
  })

  test("a published manifest's entries cannot be dropped", async () => {
    const db = memoryStore({ o: gen })
    const seam = createSeam({ stores: { db }, clock, random: seededRandom(1) })
    const m = defineManifest("m", (m) => {
      m.entry("a", rows("o"), { id: expr.generated(), s: "paid" })
    })
    expect((await check(seam, m)).passed).toBe(false) // no row at all
    try {
      ;(m.entries as Map<string, unknown>).delete("a")
    } catch {
      // frozen: fine
    }
    expect((await check(seam, m)).passed).toBe(false)
  })

  test("a hand-made copy of a snapshot is refused as before", async () => {
    const db = memoryStore({ o: gen })
    const seam = createSeam({ stores: { db }, clock, random: seededRandom(1) })
    const root = defineManifest("root", (m) =>
      m.entry("o", rows("o"), { id: expr.generated(), s: "a" }),
    )
    const fixture = await seam.setup(root)
    const forged: Snapshot = { ...fixture, entries: {} }
    // With no entries, nothing is pinned: a look-alike replacement passes.
    const id = fixture.entries.o!.location!.id!
    db.delete("o", { id })
    db.insert("o", { s: "a" })
    await expect(
      seam.verify(
        root.extend("n", () => {}),
        { before: forged },
      ),
    ).rejects.toThrow(/not a snapshot Seam returned/)
  })
})

// ---------------------------------------------------------------------------
describe("C. verdict and budget", () => {
  test("an unsatisfiable manifest that exhausts the budget is inconclusive, never passed", async () => {
    const N = 40
    const db = memoryStore({ p: gen, c: gen })
    const seam = createSeam({ stores: { db }, clock, random: seededRandom(1) })
    const m = defineManifest("many", (m) => {
      const parents = new Map<string, EntryHandle<ReturnType<typeof rows>>>()
      for (let i = 0; i < N; i++) {
        const p = m.entry(`p${i}`, rows("p"), { id: expr.generated(), kind: "p" })
        parents.set(`p${i}`, p)
        m.entry(`c${i}`, rows("c"), { id: expr.generated(), parent: expr.ref(p, "id") })
      }
      // Always violated (c9 references p9), but only checked once (p9, id) is fixed: last in order.
      m.absent(rows("c"), { parent: expr.ref(parents.get("p9")!, "id") })
    })
    for (let i = 0; i < N; i++) {
      const p = db.insert("p", { kind: "p" })
      db.insert("c", { parent: p.id! })
    }
    const r = await check(seam, m)
    expect(r.snapshot.verdict).toBe("inconclusive")
    expect(r.failures[0]!.message).toMatch(/before a solution was found/)
  }, 60_000)

  test("a witness found, backbone unfinished: inconclusive, no entries", async () => {
    const N = 40
    const db = memoryStore({ p: gen, c: gen })
    const seam = createSeam({ stores: { db }, clock, random: seededRandom(1) })
    const m = defineManifest("many", (m) => {
      for (let i = 0; i < N; i++) {
        const p = m.entry(`p${i}`, rows("p"), { id: expr.generated(), kind: "p" })
        m.entry(`c${i}`, rows("c"), { id: expr.generated(), parent: expr.ref(p, "id") })
      }
    })
    for (let i = 0; i < N; i++) {
      const p = db.insert("p", { kind: "p" })
      db.insert("c", { parent: p.id! })
    }
    const r = await check(seam, m)
    expect(r.snapshot.verdict).toBe("inconclusive")
    expect(r.failures[0]!.message).toMatch(/a solution exists/)
  }, 60_000)
})

// ---------------------------------------------------------------------------
describe("D. setup and verification", () => {
  test("a store rounding instants on write fails setup instead of reporting success", async () => {
    const db = memoryStore({ r: { key: ["id"] } })
    const rounding: StoreAdapter = {
      target: async () => ({ kind: "memory" as const }),
      resources: db.resources,
      discover: (r, f) => db.discover(r, f),
      async materialize(r, values) {
        const v = { ...values }
        if (v.at instanceof Instant) v.at = (v.at as Instant).floor(1_000_000_000n)
        return db.insert(r, v)
      },
    }
    const seam = createSeam({ stores: { db: rounding }, clock, random: seededRandom(1) })
    const m = defineManifest("m", (m) =>
      m.entry("x", rows("r"), { id: 1, at: Instant.parse("2026-06-01T10:00:00.5Z") }),
    )
    await expect(seam.setup(m)).rejects.toThrow(/does not satisfy its own contract/)
  })

  test("an adapter that returns what was written but stores something else fails setup", async () => {
    const db = memoryStore({ r: { key: ["id"] } })
    const liar: StoreAdapter = {
      target: async () => ({ kind: "memory" as const }),
      resources: db.resources,
      discover: (r, f) => db.discover(r, f),
      async materialize(r, values) {
        db.insert(r, { ...values, n: 0 })
        return values
      },
    }
    const seam = createSeam({ stores: { db: liar }, clock, random: seededRandom(1) })
    const m = defineManifest("m", (m) => m.entry("x", rows("r"), { id: 1, n: 5 }))
    await expect(seam.setup(m)).rejects.toThrow(/does not satisfy its own contract/)
  })

  test("a later write in setup that changes an earlier row fails setup", async () => {
    const db = memoryStore({ r: { key: ["id"] }, s: { key: ["id"] } })
    const trigger: StoreAdapter = {
      target: async () => ({ kind: "memory" as const }),
      resources: db.resources,
      discover: (r, f) => db.discover(r, f),
      async materialize(r, values) {
        const out = db.insert(r, values)
        if (r === "s") db.update("r", { id: 1 }, { n: 99 })
        return out
      },
    }
    const seam = createSeam({ stores: { db: trigger }, clock, random: seededRandom(1) })
    const m = defineManifest("m", (m) => {
      const x = m.entry("x", rows("r"), { id: 1, n: rule.integer({ min: 0, max: 100 }) })
      m.entry("y", rows("s"), { id: 2, from: expr.ref(x, "n") })
    })
    await expect(seam.setup(m)).rejects.toThrow(/does not satisfy its own contract/)
  })
})

// ---------------------------------------------------------------------------
describe("E. events", () => {
  const mailsSpec = { key: ["id"], generated: ["id"], kind: "event" as const, occurredAt: "at" }
  const m = defineManifest("m", (m) =>
    m.entry("mail", rows("mails"), { id: expr.generated(), to: "a" }),
  )
  const t = (s: string) => Instant.parse(`2026-06-01T${s}Z`)
  const window = { start: t("10:00:00"), end: t("10:00:01") }

  test("the window is inclusive at both bounds, exclusive one nanosecond outside", async () => {
    for (const [at, inside] of [
      [window.start, true],
      [window.end, true],
      [Instant.fromEpochNanoseconds(window.start.epochNanoseconds - 1n), false],
      [Instant.fromEpochNanoseconds(window.end.epochNanoseconds + 1n), false],
    ] as const) {
      const db = memoryStore({ mails: mailsSpec })
      db.insert("mails", { to: "a", at })
      const seam = createSeam({ stores: { db }, clock })
      expect((await check(seam, m, { window })).passed, String(at)).toBe(inside)
    }
  })

  test("two identical mails satisfy one entry, ambiguous; a complete scope rejects the duplicate", async () => {
    const db = memoryStore({ mails: mailsSpec })
    db.insert("mails", { to: "a", at: t("10:00:00.5") })
    db.insert("mails", { to: "a", at: t("10:00:00.6") })
    const seam = createSeam({ stores: { db }, clock })
    const r = await check(seam, m, { window })
    expect(r.passed).toBe(true)
    expect(r.snapshot.entries.mail!.identity).toBe("ambiguous")
    const scoped = m.extend("scoped", (s) => s.complete(rows("mails"), { to: "a" }))
    expect((await check(seam, scoped, { window })).passed).toBe(false)
  })
})

// ---------------------------------------------------------------------------
describe("F. diagnosis", () => {
  test("an explanation query that throws never changes the verdict", async () => {
    const db = memoryStore({ r: gen })
    db.insert("r", { s: "a", n: 1 })
    let calls = 0
    const flaky: StoreAdapter = {
      target: async () => ({ kind: "memory" as const }),
      resources: db.resources,
      materialize: (r, v) => db.materialize(r, v),
      async discover(r, f) {
        if (++calls >= 2) throw new Error("boom")
        return db.discover(r, f)
      },
    }
    const m = defineManifest("m", (m) =>
      m.entry("x", rows("r"), { id: expr.generated(), s: "a", n: 2 }),
    )
    const r = await check(createSeam({ stores: { db: flaky }, clock }), m)
    expect(r.snapshot.verdict).toBe("violated")
    expect(calls).toBeGreaterThanOrEqual(2)
    calls = -100
    const silent = await check(createSeam({ stores: { db: flaky }, clock }), m, { explain: false })
    expect(silent.snapshot.verdict).toBe("violated")
  })
})

// ---------------------------------------------------------------------------
describe("E2. events whose occurredAt is not an instant", () => {
  const t = (s: string) => Instant.parse(`2026-06-01T${s}Z`)
  const window = { start: t("10:00:00"), end: t("10:00:01") }

  test("an event type whose occurredAt is not an instant is refused when binding", async () => {
    // A MySQL DATETIME column maps to LocalDateTime (DESIGN.md §6). Binding accepts it.
    const db = memoryStore({
      mails: {
        key: ["id"],
        generated: ["id"],
        kind: "event",
        occurredAt: "at",
        fields: {
          id: { type: "number", nullable: false },
          to: { type: "string", nullable: false },
          at: { type: "localDateTime", nullable: false },
        },
      },
    })
    // The application sends a forbidden mail during the run.
    db.insert("mails", { to: "victim", at: new LocalDateTime("2026-06-01T10:00:00.5") })
    const m = defineManifest("m", (s) => s.absent(rows("mails"), { to: "victim" }))
    // No evidence that the mail lies outside the window: refused, never passed.
    await expect(createSeam({ stores: { db }, clock }).verify(m, { window })).rejects.toThrow(
      /occurredAt "at" must be an instant/,
    )
  })

  test("an event record without an occurredAt instant is refused, never dropped", async () => {
    const db = memoryStore({
      mails: { key: ["id"], generated: ["id"], kind: "event", occurredAt: "at" },
    })
    db.insert("mails", { to: "victim" }) // the store returned no timestamp
    const m = defineManifest("m", (s) => s.absent(rows("mails"), { to: "victim" }))
    await expect(createSeam({ stores: { db }, clock }).verify(m, { window })).rejects.toThrow(
      /returned an event without an instant in "at"/,
    )
  })
})

describe("events are history", () => {
  test("updating an inherited event in a newer layer is refused", async () => {
    const t = (x: string) => Instant.parse(`2026-06-01T${x}Z`)
    const db = memoryStore({
      mails: { key: ["id"], generated: ["id"], kind: "event", occurredAt: "at" },
    })
    const seam = createSeam({ stores: { db }, clock, random: seededRandom(1) })
    const sent = defineManifest("sent", (m) => ({
      mail: m.entry("mail", rows("mails"), {
        id: expr.generated(),
        at: rule.instantInWindow(),
        to: "a",
      }),
    }))
    db.insert("mails", { to: "a", at: t("10:00:00") })
    const first = await seam.verify(sent, { window: { start: t("09:59:00"), end: t("10:01:00") } })
    expect(first.passed).toBe(true)
    const changed = sent.extend("changed", (m) => m.update(sent.handles.mail, { to: "b" }))
    await expect(
      seam.verify(changed, {
        before: first.snapshot,
        window: { start: t("10:02:00"), end: t("10:03:00") },
      }),
    ).rejects.toThrow(/"mail" is an event: an event that happened cannot be changed/)
  })
})

describe("review of #100", () => {
  const t = (x: string) => Instant.parse(`2026-06-01T${x}Z`)

  test("setup refuses an event without an occurredAt instant, as verification does", async () => {
    const missing = memoryStore({
      mails: { key: ["id"], generated: ["id"], kind: "event", occurredAt: "at" },
    })
    await expect(
      createSeam({ stores: { db: missing }, clock }).setup(
        defineManifest("m", (m) =>
          m.entry("mail", rows("mails"), { id: expr.generated(), to: "a" }),
        ),
      ),
    ).rejects.toMatchObject({
      name: "SetupError",
      cause: { message: expect.stringMatching(/returned an event without an instant in "at"/) },
    })
    const local = memoryStore({
      mails: { key: ["id"], generated: ["id"], kind: "event", occurredAt: "at" },
    })
    await expect(
      createSeam({ stores: { db: local }, clock }).setup(
        defineManifest("m", (m) =>
          m.entry("mail", rows("mails"), {
            id: expr.generated(),
            to: "a",
            at: new LocalDateTime("2026-06-01T10:00:00"),
          }),
        ),
      ),
    ).rejects.toMatchObject({
      name: "SetupError",
      cause: { message: expect.stringMatching(/returned an event without an instant in "at"/) },
    })
  })

  test("an occurredAt the declared fields do not include is refused, even with no rows", async () => {
    const db = memoryStore({
      mails: {
        key: ["id"],
        generated: ["id"],
        kind: "event",
        occurredAt: "sentAt",
        fields: {
          id: { type: "number", nullable: false },
          to: { type: "string", nullable: false },
        },
      },
    })
    const m = defineManifest("m", (s) => s.absent(rows("mails"), { to: "a" }))
    await expect(
      createSeam({ stores: { db }, clock }).verify(m, {
        window: { start: t("10:00:00"), end: t("10:00:01") },
      }),
    ).rejects.toThrow(/occurredAt "sentAt" must be an instant field, not undeclared/)
  })

  test("Map.prototype mutators cannot reach a published manifest's maps", async () => {
    const db = memoryStore({ o: gen })
    const seam = createSeam({ stores: { db }, clock, random: seededRandom(1) })
    const m = defineManifest("m", (s) => {
      s.entry("a", rows("o"), { id: expr.generated(), s: "paid" })
      s.complete(rows("o"), { s: "paid" })
    })
    for (const target of [
      m.entries,
      m.entries.get("a")!.fields,
      m.removals,
      m.constraints[0]!.where,
    ]) {
      expect(() => Map.prototype.delete.call(target as never, "a")).toThrow(TypeError)
      expect(() => Map.prototype.clear.call(target as never)).toThrow(TypeError)
      expect(() => Map.prototype.set.call(target as never, "x", 1)).toThrow(TypeError)
    }
    // The manifest still requires the entry: an empty store fails.
    expect((await seam.verify(m)).passed).toBe(false)
  })
})

describe("a setup that fails midway", () => {
  test("keeps the receipt of what it wrote, with the store's error as the cause", async () => {
    const db = memoryStore({ o: gen })
    let writes = 0
    const failing: StoreAdapter = {
      ...db,
      async materialize(resource, values) {
        if (++writes === 3) throw new Error("connection lost")
        return db.materialize(resource, values)
      },
    }
    const seam = createSeam({ stores: { db: failing }, clock, random: seededRandom(1) })
    const m = defineManifest("m", (s) => {
      for (const k of ["a", "b", "c"]) s.entry(k, rows("o"), { id: expr.generated(), k })
    })
    const error = await seam.setup(m).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(SetupError)
    const setupError = error as SetupError
    expect((setupError.cause as Error).message).toBe("connection lost")
    expect(Object.keys(setupError.materialized).sort()).toEqual(["a", "b"])
    expect(setupError.materialized.a!.location).toEqual({ id: 1 })
  })
})

describe("a setup whose own check cannot decide", () => {
  test("keeps the receipt, with the store's refusal as the cause", async () => {
    const db = memoryStore({ users: { key: ["id"], generated: ["id"], secrets: ["password"] } })
    const refusing: StoreAdapter = {
      ...db,
      async checkSecret() {
        throw new Error("the password of a disabled user cannot be checked")
      },
    }
    const m = defineManifest("m", (s) =>
      s.entry("u", rows("users"), { id: expr.generated(), name: "n", password: "pw" }),
    )
    const error = await createSeam({ stores: { db: refusing }, clock })
      .setup(m)
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(SetupError)
    expect(((error as SetupError).cause as Error).message).toMatch(/cannot be checked/)
    expect(Object.keys((error as SetupError).materialized)).toEqual(["u"])
  })
})

describe("secrets never become observations", () => {
  test("even when the store returns a secret field, no snapshot holds it", async () => {
    // The memory store returns everything it stores, the secret included.
    const db = memoryStore({ users: { key: ["id"], generated: ["id"], secrets: ["password"] } })
    const store: StoreAdapter = { ...db, checkSecret: async () => true }
    const seam = createSeam({ stores: { db: store }, clock })
    const m = defineManifest("m", (s) =>
      s.entry("u", rows("users"), { id: expr.generated(), name: "n", password: "hunter2" }),
    )
    const fixture = await seam.setup(m)
    const verified = await seam.verify(m)
    for (const snapshot of [fixture, verified.snapshot]) {
      expect(snapshot.entries.u!.fields).not.toHaveProperty("password")
      expect(JSON.stringify(snapshot.entries)).not.toContain("hunter2")
    }
  })
})
