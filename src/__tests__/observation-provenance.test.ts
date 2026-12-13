import { beforeEach, describe, expect, test, vi } from "vitest"

// In-memory MySQL stand-in: answers `SELECT ... FROM \`t\` WHERE \`c\` = ? AND ...`,
// including `IS NULL` predicates.
const mocks = vi.hoisted(() => {
  const column = (name: string, auto = false) => ({
    name,
    dataType: "int",
    hasDefault: auto,
    defaultValue: undefined,
    defaultIsSql: false,
    hasOnUpdate: false,
    isAutoIncrement: auto,
    isGenerated: false,
    notNull: !(name === "child_id"),
  })
  const table = (tableName: string, columns: ReturnType<typeof column>[]) => ({
    database: "primary" as const,
    tableName,
    primaryKey: "id",
    columns: new Map(columns.map((value) => [value.name, value])),
  })
  const live: Record<string, Record<string, unknown>[]> = {}
  return {
    live,
    metas: new Map([
      ["r_parent", table("r_parent", [column("id", true)])],
      ["r_child", table("r_child", [column("id", true), column("parent_id"), column("status")])],
      [
        "r_grandchild",
        table("r_grandchild", [column("id", true), column("child_id"), column("note")]),
      ],
    ]),
    execute: vi.fn(async (sql: string, params: unknown[]) => {
      const tableName = sql.match(/FROM `([a-z_]+)`/)![1]
      const predicates = [...sql.matchAll(/`([a-z_]+)` (= \?|IS NULL)/g)]
      let p = 0
      const checks = predicates.map(([, col, op]) =>
        op === "IS NULL"
          ? (row: Record<string, unknown>) => row[col!] === null
          : (
              (value) => (row: Record<string, unknown>) =>
                String(row[col!]) === String(value)
            )(params[p++]),
      )
      const rows = (live[tableName] ?? []).filter((row) => checks.every((check) => check(row)))
      return [rows, []]
    }),
  }
})

vi.mock("../database.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../database.js")>()),
  getDbClient: () => ({ name: "primary", pool: { execute: mocks.execute } }),
}))
vi.mock("../table-meta.js", () => ({
  getTableMetaSync: (t: string) => mocks.metas.get(t),
  getTableMeta: async (t: string) => mocks.metas.get(t),
  clearTableMetaCache: () => {},
}))

import { registerTestDatabases } from "./fixtures/database.js"
import { defineManifest, extendManifest, rule, verifyManifest } from "../index.js"

describe("observations are facts (#32 Phase 1)", () => {
  beforeEach(() => registerTestDatabases())

  test("an ambiguous identity is not observed, so a later ref() cannot bind an orphan row (#22)", async () => {
    const draft = defineManifest((m) =>
      m
        .dbTable("parent", "primary", "r_parent", { id: 7 })
        .dbTable("childA", "primary", "r_child", ({ ref }) => ({
          id: rule.autoIncrement(),
          parent_id: ref("parent", "id"),
          status: 1,
        }))
        .dbTable("childB", "primary", "r_child", ({ ref }) => ({
          id: rule.autoIncrement(),
          parent_id: ref("parent", "id"),
          status: 1,
        })),
    )
    const states = extendManifest(draft, (m) =>
      m.state("noted").dbTable("grandchild", "primary", "r_grandchild", ({ ref }) => ({
        id: rule.autoIncrement(),
        child_id: ref("childA", "id"),
        note: "hello",
      })),
    )
    mocks.live.r_parent = [{ id: 7 }]
    // Two indistinguishable children: their identities stay ambiguous.
    mocks.live.r_child = [
      { id: 100, parent_id: 7, status: 1 },
      { id: 101, parent_id: 7, status: 1 },
    ]

    const step1 = await verifyManifest(draft, [], {})
    expect(step1.passed).toBe(true)
    const childA = step1.observations.find((entry) => entry.key === "childA")
    expect(childA?.columns).not.toHaveProperty("id")

    // An orphan grandchild (child_id NULL) must not satisfy ref("childA", "id").
    mocks.live.r_grandchild = [{ id: 900, child_id: null, note: "hello" }]
    const step2 = await verifyManifest(states.noted, step1.observations, { depth: "delta" })
    expect(step2.passed).toBe(false)
    // The ambiguous child is unknown in the next run (#32 tracks carrying the
    // ambiguity itself across runs).
    if (!step2.passed) expect(step2.failures.map((f) => f.kind)).toContain("unresolved")
  })

  test("a failed entry is not an observation (#23)", async () => {
    const draft = defineManifest((m) =>
      m
        .dbTable("parent", "primary", "r_parent", { id: 7 })
        .dbTable("child", "primary", "r_child", { id: 55, parent_id: 7, status: 3 }),
    )
    mocks.live.r_parent = [{ id: 7 }]
    mocks.live.r_child = [] // row missing

    const result = await verifyManifest(draft, [], {})

    expect(result.passed).toBe(false)
    const keys = result.observations.map((entry) => entry.key)
    expect(keys).not.toContain("child")
    // Entries that passed are still observed.
    expect(keys).toContain("parent")
  })

  test("a later step cannot resolve through an entry that failed earlier", async () => {
    const draft = defineManifest((m) =>
      m
        .dbTable("parent", "primary", "r_parent", { id: 7 })
        .dbTable("child", "primary", "r_child", ({ ref }) => ({
          id: rule.autoIncrement(),
          parent_id: ref("parent", "id"),
          status: 1,
        })),
    )
    const states = extendManifest(draft, (m) =>
      m.state("noted").dbTable("grandchild", "primary", "r_grandchild", ({ ref }) => ({
        id: rule.autoIncrement(),
        child_id: ref("child", "id"),
        note: "hello",
      })),
    )
    mocks.live.r_parent = [{ id: 7 }]
    mocks.live.r_child = [{ id: 100, parent_id: 7, status: 2 }] // status mismatch
    const step1 = await verifyManifest(draft, [], {})
    expect(step1.passed).toBe(false)

    mocks.live.r_grandchild = [{ id: 900, child_id: 100, note: "hello" }]
    const step2 = await verifyManifest(states.noted, step1.observations, { depth: "delta" })

    expect(step2.passed).toBe(false)
    if (!step2.passed) expect(step2.failures.map((f) => f.kind)).toContain("unresolved")
  })

  test("a failed entry stays absent through an unrelated delta step", async () => {
    const draft = defineManifest((m) =>
      m
        .dbTable("parent", "primary", "r_parent", { id: 7 })
        .dbTable("child", "primary", "r_child", { id: 55, parent_id: 7, status: 3 }),
    )
    const states = extendManifest(draft, (m) =>
      m.state("noted").dbTable("grandchild", "primary", "r_grandchild", ({ ref }) => ({
        id: rule.autoIncrement(),
        child_id: ref("parent", "id"),
        note: "unrelated",
      })),
    )
    mocks.live.r_parent = [{ id: 7 }]
    mocks.live.r_child = [] // child is missing: step 1 fails for it
    const step1 = await verifyManifest(draft, [], {})
    expect(step1.observations.map((entry) => entry.key)).not.toContain("child")

    mocks.live.r_grandchild = [{ id: 900, child_id: 7, note: "unrelated" }]
    const step2 = await verifyManifest(states.noted, step1.observations, { depth: "delta" })

    expect(step2.passed).toBe(true)
    expect(step2.observations.map((entry) => entry.key)).not.toContain("child")
  })
})
