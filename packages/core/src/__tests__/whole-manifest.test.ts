/**
 * ADR 0011: verification as constraint satisfaction over the whole manifest.
 */

import { describe, expect, test } from "vitest"
import {
  Instant,
  createSeam,
  defineManifest,
  expr,
  fixedClock,
  memoryStore,
  rule,
  seededRandom,
} from "../index.js"
import { SEARCH_BUDGET } from "../decide.js"

const clock = fixedClock(Instant.parse("2026-06-01T10:00:00Z"))

describe("the manifest is verified as a whole (ADR 0011 §1)", () => {
  test("#82: a later reference decides an earlier entry, so setup and verification agree", async () => {
    const db = memoryStore({
      contracts: { key: ["id"], generated: ["id"] },
      invoices: { key: ["id"], generated: ["id"] },
    })
    const seam = createSeam({ stores: { db }, clock, random: seededRandom(1) })
    const m = defineManifest("billing", (m) => {
      m.entry("contractA", "db", "contracts", { id: expr.generated(), status: "active" })
      m.entry("contractB", "db", "contracts", { id: expr.generated(), status: "active" })
      m.entry("invoice", "db", "invoices", {
        id: expr.generated(),
        contractId: expr.ref("contractA", "id"),
      })
    })
    const fixture = await seam.setup(m)
    const result = await seam.verify(m)
    expect(result.failures).toEqual([])
    expect(result.snapshot.entries.contractA!.location).toEqual(fixture.entries.contractA!.location)
    expect(result.snapshot.entries.contractB!.location).toEqual(fixture.entries.contractB!.location)
  })

  test("a pin from before that contradicts a reference leaves no solution", async () => {
    const db = memoryStore({ users: { key: ["id"], generated: ["id"] }, cards: { key: ["id"] } })
    const seam = createSeam({ stores: { db }, clock, random: seededRandom(1) })
    // No declared id: the pin is the only thing that tells the users apart.
    const root = defineManifest("root", (m) =>
      m.entry("u", "db", "users", { name: rule.oneOf(["a"]) }),
    )
    const fixture = await seam.setup(root)
    const other = db.insert("users", { name: "a" })
    // The card references the look-alike, but u is pinned to the first one.
    db.insert("cards", { id: 1, owner: other.id! })
    const child = root.extend("card", (m) =>
      m.entry("card", "db", "cards", { id: 1, owner: expr.ref("u", "id") }),
    )
    const result = await seam.verify(child, { before: fixture })
    expect(result.snapshot.verdict).toBe("violated")
  })
})

describe("references inside structures", () => {
  test("an own __proto__ key around a reference stays a constraint", async () => {
    const db = memoryStore({ users: { key: ["id"], generated: ["id"] }, docs: { key: ["id"] } })
    const seam = createSeam({ stores: { db }, clock, random: seededRandom(1) })
    db.insert("users", { name: "n" })
    db.insert("docs", { id: 9, meta: {} })
    const m = defineManifest("m", (m) => {
      m.entry("u", "db", "users", { id: expr.generated(), name: "n" })
      m.entry("d", "db", "docs", {
        id: 9,
        meta: expr.object(Object.fromEntries([["__proto__", expr.ref("u", "name")]])),
      })
    })
    expect((await seam.verify(m)).passed).toBe(false)
    db.update("docs", { id: 9 }, { meta: JSON.parse('{"__proto__":"n"}') })
    expect((await seam.verify(m)).failures).toEqual([])
  })
})

describe("inconclusive is not violated (ADR 0011 §3)", () => {
  test("running out of budget neither passes nor fails as a violation", async () => {
    const N = 40
    const db = memoryStore({
      parents: { key: ["id"], generated: ["id"] },
      children: { key: ["id"], generated: ["id"] },
    })
    const seam = createSeam({ stores: { db }, clock, random: seededRandom(1) })
    // Many indistinguishable parents, each with a child: N^N branches.
    const m = defineManifest("many", (m) => {
      for (let i = 0; i < N; i++) {
        m.entry(`p${i}`, "db", "parents", { id: expr.generated(), kind: "p" })
        m.entry(`c${i}`, "db", "children", {
          id: expr.generated(),
          parent: expr.ref(`p${i}`, "id"),
        })
      }
    })
    for (let i = 0; i < N; i++) {
      const p = db.insert("parents", { kind: "p" })
      db.insert("children", { parent: p.id! })
    }
    expect(N ** N).toBeGreaterThan(SEARCH_BUDGET)
    const result = await seam.verify(m)
    expect(result.snapshot.verdict).toBe("inconclusive")
    expect(result.passed).toBe(false)
    expect(result.failures.map((f) => f.kind)).toEqual(["inconclusive"])
    expect(result.snapshot.entries).toEqual({})
    await expect(
      seam.verify(
        m.extend("next", () => {}),
        { before: result.snapshot },
      ),
    ).rejects.toThrow(/not satisfied/)
  }, 30_000)
})

describe("continuity needs a bound identity (ADR 0011 §2)", () => {
  const twins = defineManifest("twins", (m) => {
    m.entry("a", "db", "orders", { id: expr.generated(), status: "new" })
    m.entry("b", "db", "orders", { id: expr.generated(), status: "new" })
  })
  const world = () => {
    const db = memoryStore({ orders: { key: ["id"], generated: ["id"] } })
    db.insert("orders", { status: "new" })
    db.insert("orders", { status: "new" })
    return { db, seam: createSeam({ stores: { db }, clock, random: seededRandom(1) }) }
  }

  test("updating an entry the before snapshot left ambiguous is refused before any I/O", async () => {
    const { db, seam } = world()
    const before = await seam.verify(twins)
    expect(before.snapshot.entries.a!.identity).toBe("ambiguous")
    // The false pass this prevents: an insert would satisfy the "update".
    db.insert("orders", { status: "paid" })
    const paid = twins.extend("paid", (m) => m.update("a", { status: "paid" }))
    await expect(seam.verify(paid, { before: before.snapshot })).rejects.toThrow(
      /"a" is updated in "paid", but the before snapshot did not bind it/,
    )
  })

  test("removing an entry the before snapshot left ambiguous is refused", async () => {
    const { seam } = world()
    const before = await seam.verify(twins)
    const gone = twins.extend("gone", (m) => m.remove("a"))
    await expect(seam.verify(gone, { before: before.snapshot })).rejects.toThrow(
      /no before snapshot located it/,
    )
  })

  test("a later binding is not retroactive: a new entry may decide an ambiguous one", async () => {
    const { db, seam } = world()
    const before = await seam.verify(twins)
    const first = db.all("orders")[0]!
    db.insert("orders", { status: "paid", parent: first.id! })
    const child = twins.extend("child", (m) =>
      m.entry("c", "db", "orders", {
        id: expr.generated(),
        status: "paid",
        parent: expr.ref("a", "id"),
      }),
    )
    const result = await seam.verify(child, { before: before.snapshot })
    expect(result.failures).toEqual([])
    // Bound in this run, observed by this run: not a claim about the earlier one.
    expect(result.snapshot.entries.a!.identity).toBe("bound")
    expect(result.snapshot.entries.a!.run).toBe(result.snapshot.runId)
  })
})

describe("review of #98", () => {
  const twoTables = () =>
    memoryStore({ p: { key: ["id"] }, c: { key: ["id"] }, gone: { key: ["id"] } })

  test("a null referenced value is a value: it matches null, and a missing field does not", async () => {
    const db = twoTables()
    const seam = createSeam({ stores: { db }, clock, random: seededRandom(1) })
    db.insert("p", { id: 1, code: null })
    db.insert("c", { id: 2, code: null })
    const m = defineManifest("m", (m) => {
      m.entry("parent", "db", "p", { id: 1, code: null })
      m.entry("child", "db", "c", { id: 2, code: expr.ref("parent", "code") })
    })
    expect((await seam.verify(m)).failures).toEqual([])
    db.update("c", { id: 2 }, { code: "x" })
    expect((await seam.verify(m)).passed).toBe(false)
    // An absence with a null reference finds the matching row.
    db.update("c", { id: 2 }, { code: null })
    const none = defineManifest("none", (m) => {
      m.entry("parent", "db", "p", { id: 1, code: null })
      m.absent("db", "c", { code: expr.ref("parent", "code") })
    })
    expect((await seam.verify(none)).passed).toBe(false)
    // A referenced field the row does not have never matches.
    const missing = defineManifest("missing", (m) => {
      m.entry("parent", "db", "p", { id: 1 })
      m.entry("child", "db", "c", { id: 2, code: expr.ref("parent", "other") })
    })
    expect((await seam.verify(missing)).passed).toBe(false)
  })

  test("discovery order never changes the verdict or the identities", async () => {
    const run = async (reverse: boolean) => {
      const db = twoTables()
      const rows = Array.from({ length: 8 }, (_, i) => i + 1)
      for (const i of reverse ? [...rows].reverse() : rows) {
        db.insert("p", { id: i, kind: "x" })
        db.insert("c", { id: 100 + i, parent: i })
      }
      const m = defineManifest("m", (m) => {
        for (let i = 0; i < 8; i++) {
          m.entry(`p${i}`, "db", "p", { id: rule.integer({ min: 1, max: 8 }), kind: "x" })
          m.entry(`c${i}`, "db", "c", {
            id: rule.integer({ min: 101, max: 108 }),
            parent: expr.ref(`p${i}`, "id"),
          })
        }
      })
      const r = await createSeam({ stores: { db }, clock, random: seededRandom(1) }).verify(m)
      return JSON.stringify([
        r.snapshot.verdict,
        Object.entries(r.snapshot.entries)
          .map(([k, e]) => [k, e.identity, e.location ?? null])
          .sort(),
      ])
    }
    expect(await run(true)).toBe(await run(false))
  })

  test("a removal that did not happen is violated, even when the rest would exhaust the budget", async () => {
    const db = memoryStore({
      p: { key: ["id"], generated: ["id"] },
      c: { key: ["id"], generated: ["id"] },
      gone: { key: ["id"] },
    })
    const seam = createSeam({ stores: { db }, clock, random: seededRandom(1) })
    const root = defineManifest("root", (m) => m.entry("g", "db", "gone", { id: 1 }))
    const fixture = await seam.setup(root)
    const child = root.extend("child", (m) => {
      m.remove("g")
      for (let i = 0; i < 60; i++) {
        m.entry(`p${i}`, "db", "p", { id: expr.generated(), kind: "p" })
        m.entry(`c${i}`, "db", "c", { id: expr.generated(), parent: expr.ref(`p${i}`, "id") })
      }
    })
    for (let i = 0; i < 60; i++) {
      const p = db.insert("p", { kind: "p" })
      db.insert("c", { parent: p.id! })
    }
    const result = await seam.verify(child, { before: fixture })
    expect(result.snapshot.verdict).toBe("violated")
    expect(result.failures.map((f) => f.kind)).toEqual(["unexpected"])
  })

  test("extreme instants are compared, never formatted", async () => {
    const db = twoTables()
    const seam = createSeam({ stores: { db }, clock, random: seededRandom(1) })
    const at = Instant.fromEpochNanoseconds(8640000000001000000000n)
    db.insert("p", { id: 1, at })
    db.insert("c", { id: 2, at })
    db.insert("c", { id: 3, at })
    const m = defineManifest("m", (m) => {
      m.entry("parent", "db", "p", { id: 1 })
      m.entry("a", "db", "c", {
        id: rule.integer({ min: 2, max: 3 }),
        at: expr.ref("parent", "at"),
      })
    })
    const result = await seam.verify(m)
    expect(result.snapshot.verdict).toBe("satisfied")
    expect(result.snapshot.entries.a!.identity).toBe("ambiguous")
  })

  test("an ambiguous entry's fields read as undefined, even for inherited names", async () => {
    const db = twoTables()
    db.insert("p", { id: 1, kind: "x" })
    db.insert("p", { id: 2, kind: "x" })
    const m = defineManifest("m", (m) =>
      m.entry("a", "db", "p", { id: rule.integer({ min: 1, max: 2 }), kind: "x" }),
    )
    const result = await createSeam({ stores: { db }, clock, random: seededRandom(1) }).verify(m)
    const a = result.snapshot.entries.a!
    expect(a.identity).toBe("ambiguous")
    expect(a.fields["constructor"]).toBeUndefined()
    expect(a.fields["toString"]).toBeUndefined()
  })
})
