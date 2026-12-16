/**
 * The reference oracle checked against hand-computed solution sets
 * (ADR 0011 §1–§2). These cases fix what the definition means; the engine is
 * compared with the oracle elsewhere.
 */

import { describe, expect, test } from "vitest"
import {
  Instant,
  createSandbox,
  defineManifest,
  expr,
  memoryStore,
  resource,
  rule,
} from "../index.js"
import { oracle } from "./support/oracle.js"

const db_ = (name: string) => resource("db", name)
const now = Instant.parse("2026-06-01T10:00:00Z")

function run(
  stores: Parameters<typeof createSandbox>[0]["stores"],
  m: Parameters<typeof oracle>[1],
) {
  const sandbox = createSandbox({ stores })
  return oracle(sandbox, m, { now })
}

/** The backbone as entry → the record's id field, for readable expectations. */
async function decided(
  stores: Parameters<typeof createSandbox>[0]["stores"],
  m: Parameters<typeof oracle>[1],
) {
  const r = await run(stores, m)
  return {
    solutions: r.solutions,
    bound: Object.fromEntries(
      [...r.bound].map(([e, id]) => [e, Object.values(r.locationOf(e, id)!)[0]]),
    ),
    ambiguous: [...r.ambiguous].sort(),
  }
}

describe("the oracle executes the definition", () => {
  test("#82: a later reference decides an earlier entry", async () => {
    const db = memoryStore({
      contracts: { key: ["id"], generated: ["id"] },
      invoices: { key: ["id"], generated: ["id"] },
    })
    db.insert("contracts", { id: 1, status: "active" })
    db.insert("contracts", { id: 2, status: "active" })
    db.insert("invoices", { id: 10, contractId: 1 })
    const m = defineManifest("m", (m) => {
      const contractA = m.entry("contractA", db_("contracts"), {
        id: expr.generated(),
        status: "active",
      })
      m.entry("contractB", db_("contracts"), { id: expr.generated(), status: "active" })
      m.entry("invoice", db_("invoices"), {
        id: expr.generated(),
        contractId: expr.ref(contractA, "id"),
      })
    })
    expect(await decided({ db }, m)).toEqual({
      solutions: 1,
      bound: { contractA: 1, contractB: 2, invoice: 10 },
      ambiguous: [],
    })
  })

  test("twins: several solutions, identities ambiguous", async () => {
    const db = memoryStore({ rows: { key: ["id"], generated: ["id"] } })
    db.insert("rows", { id: 1, status: "new" })
    db.insert("rows", { id: 2, status: "new" })
    const m = defineManifest("m", (m) => {
      m.entry("a", db_("rows"), { id: expr.generated(), status: "new" })
      m.entry("b", db_("rows"), { id: expr.generated(), status: "new" })
    })
    expect(await decided({ db }, m)).toEqual({ solutions: 2, bound: {}, ambiguous: ["a", "b"] })
  })

  test("all-different: two entries never share one resource", async () => {
    const db = memoryStore({ rows: { key: ["id"], generated: ["id"] } })
    db.insert("rows", { id: 1, status: "new" })
    const m = defineManifest("m", (m) => {
      m.entry("a", db_("rows"), { id: expr.generated(), status: "new" })
      m.entry("b", db_("rows"), { id: expr.generated(), status: "new" })
    })
    expect(await decided({ db }, m)).toEqual({ solutions: 0, bound: {}, ambiguous: [] })
  })

  test("each entry has candidates, but no assignment satisfies the references", async () => {
    const db = memoryStore({ p: { key: ["id"] }, c: { key: ["id"] } })
    db.insert("p", { id: 1, code: "x" })
    db.insert("p", { id: 2, code: "y" })
    db.insert("c", { id: 3, code: "z" })
    const m = defineManifest("m", (m) => {
      const parent = m.entry("parent", db_("p"), { id: rule.integer({ min: 1, max: 2 }) })
      m.entry("child", db_("c"), { id: 3, code: expr.ref(parent, "code") })
    })
    expect((await decided({ db }, m)).solutions).toBe(0)
  })

  test("a complete scope decides an identity", async () => {
    const db = memoryStore({ rows: { key: ["id"] } })
    db.insert("rows", { id: 1, group: "g", flag: "on" })
    db.insert("rows", { id: 2, group: "g", flag: "off" })
    const loose = defineManifest("m", (m) =>
      m.entry("a", db_("rows"), { id: rule.integer({ min: 1, max: 9 }), group: "g" }),
    )
    expect(await decided({ db }, loose)).toEqual({ solutions: 2, bound: {}, ambiguous: ["a"] })
    const scoped = loose.extend("scoped", (m) => m.complete(db_("rows"), { flag: "on" }))
    expect(await decided({ db }, scoped)).toEqual({ solutions: 1, bound: { a: 1 }, ambiguous: [] })
  })

  test("an absence constraint with a reference decides an identity", async () => {
    const db = memoryStore({
      users: { key: ["id"], generated: ["id"] },
      sessions: { key: ["id"], generated: ["id"] },
    })
    db.insert("users", { id: 1, name: "n" })
    db.insert("users", { id: 2, name: "n" })
    db.insert("sessions", { id: 5, userId: 1 })
    const m = defineManifest("m", (m) => {
      const u = m.entry("u", db_("users"), { id: expr.generated(), name: "n" })
      m.absent(db_("sessions"), { userId: expr.ref(u, "id") })
    })
    expect(await decided({ db }, m)).toEqual({ solutions: 1, bound: { u: 2 }, ambiguous: [] })
  })

  test("a reference across stores", async () => {
    const db = memoryStore({ users: { key: ["id"], generated: ["id"] } })
    const cache = memoryStore({ profiles: { key: ["key"] } })
    db.insert("users", { id: 1, name: "n" })
    db.insert("users", { id: 2, name: "n" })
    cache.insert("profiles", { key: "p", userId: 2 })
    const m = defineManifest("m", (m) => {
      const u = m.entry("u", db_("users"), { id: expr.generated(), name: "n" })
      m.entry("profile", resource("cache", "profiles"), { key: "p", userId: expr.ref(u, "id") })
    })
    expect(await decided({ db, cache }, m)).toEqual({
      solutions: 1,
      bound: { u: 2, profile: "p" },
      ambiguous: [],
    })
  })

  test("a reference inside a nested structure is a constraint too", async () => {
    const db = memoryStore({ users: { key: ["id"], generated: ["id"] }, docs: { key: ["id"] } })
    db.insert("users", { id: 1, name: "n" })
    db.insert("users", { id: 2, name: "n" })
    db.insert("docs", { id: 9, meta: { owner: [2] } })
    const m = defineManifest("m", (m) => {
      const u = m.entry("u", db_("users"), { id: expr.generated(), name: "n" })
      m.entry("d", db_("docs"), {
        id: 9,
        meta: expr.object({ owner: expr.array([expr.ref(u, "id")]) }),
      })
    })
    expect(await decided({ db }, m)).toEqual({ solutions: 1, bound: { u: 2, d: 9 }, ambiguous: [] })
  })

  test("an own __proto__ key in a structure stays a constraint", async () => {
    const db = memoryStore({ users: { key: ["id"], generated: ["id"] }, docs: { key: ["id"] } })
    db.insert("users", { id: 1, name: "n" })
    const m = defineManifest("m", (m) => {
      const u = m.entry("u", db_("users"), { id: expr.generated(), name: "n" })
      m.entry("d", db_("docs"), {
        id: 9,
        meta: expr.object(Object.fromEntries([["__proto__", expr.ref(u, "name")]])),
      })
    })
    db.insert("docs", { id: 9, meta: {} })
    expect((await decided({ db }, m)).solutions).toBe(0)
    const ok = memoryStore({ users: { key: ["id"], generated: ["id"] }, docs: { key: ["id"] } })
    ok.insert("users", { id: 1, name: "n" })
    ok.insert("docs", { id: 9, meta: JSON.parse('{"__proto__":"n"}') })
    expect((await decided({ db: ok }, m)).solutions).toBe(1)
  })
})
