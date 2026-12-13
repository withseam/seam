import { beforeEach, describe, expect, test, vi } from "vitest"

// In-memory MySQL stand-in: answers `SELECT ... FROM \`t\` WHERE \`c\` = ? AND ...`.
const mocks = vi.hoisted(() => {
  const column = (
    name: string,
    extra: {
      auto?: boolean
      dataType?: string
      defaultIsSql?: boolean
      hasOnUpdate?: boolean
      isGenerated?: boolean
    } = {},
  ) => ({
    name,
    dataType: extra.dataType ?? "int",
    hasDefault: extra.auto === true || extra.defaultIsSql === true,
    defaultValue: undefined,
    defaultIsSql: extra.defaultIsSql ?? false,
    hasOnUpdate: extra.hasOnUpdate ?? false,
    isAutoIncrement: extra.auto ?? false,
    isGenerated: extra.isGenerated ?? false,
    notNull: true,
  })
  const table = (tableName: string, primaryKey: string, columns: ReturnType<typeof column>[]) => ({
    database: "primary" as const,
    tableName,
    primaryKey,
    columns: new Map(columns.map((value) => [value.name, value])),
  })
  const live: Record<string, Record<string, unknown>[]> = {}
  return {
    live,
    metas: new Map([
      [
        "events",
        table("events", "id", [
          column("id", { auto: true }),
          column("created_at", { dataType: "datetime", defaultIsSql: true }),
          column("updated_at", { dataType: "datetime", hasOnUpdate: true }),
          column("label_upper", { dataType: "varchar", isGenerated: true }),
        ]),
      ],
      ["parents", table("parents", "id", [column("id", { auto: true })])],
      [
        "children",
        table("children", "id", [
          column("id", { auto: true }),
          column("parent_id"),
          column("created_at", { dataType: "datetime", defaultIsSql: true }),
        ]),
      ],
      [
        "tickets",
        // A non-PK auto-increment column: the PK is a natural key.
        table("tickets", "code", [
          column("code", { dataType: "varchar" }),
          column("seq", { auto: true }),
        ]),
      ],
    ]),
    execute: vi.fn(async (sql: string, params: unknown[]) => {
      const tableName = sql.match(/FROM `([a-z_]+)`/)![1]
      const where = [...sql.matchAll(/`([a-z_]+)` = \?/g)].map((m) => m[1])
      const rows = (live[tableName] ?? []).filter((row) =>
        where.every((col, i) => String(row[col]) === String(params[i])),
      )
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
import { defineManifest, rule, verifyManifest } from "../index.js"

const STORED = "2020-01-01 00:00:00"

describe("declared expectations on auto-managed columns (#7)", () => {
  beforeEach(() => {
    registerTestDatabases()
    mocks.live.events = [{ id: 1, created_at: STORED, updated_at: STORED, label_upper: "HELLO" }]
  })

  test.each([
    ["SQL-default", { created_at: "2026-12-14 09:00:00" }],
    ["onUpdate", { updated_at: "2026-12-14 09:00:00" }],
    ["generated", { label_upper: "WORLD" }],
  ])("a declared literal on a %s column is compared", async (_, declared) => {
    const manifest = defineManifest((m) =>
      m.dbTable("event", "primary", "events", { id: 1, ...declared }),
    )

    const result = await verifyManifest(manifest, [], {})

    expect(result.passed).toBe(false)
    if (!result.passed) expect(result.failures[0]?.path).toMatch(/^events\[event\]\./)
  })

  test("a matching declared value on an auto-managed column passes", async () => {
    const manifest = defineManifest((m) =>
      m.dbTable("event", "primary", "events", {
        id: 1,
        created_at: STORED,
        updated_at: STORED,
        label_upper: "HELLO",
      }),
    )

    expect((await verifyManifest(manifest, [], {})).passed).toBe(true)
  })

  test("a declared rule.timestamp() on a SQL-default column is evaluated", async () => {
    const manifest = defineManifest((m) =>
      m.dbTable("event", "primary", "events", { id: 1, created_at: rule.timestamp() }),
    )

    const result = await verifyManifest(manifest, [], {
      testWindow: { startedAt: new Date("2030-01-01"), endedAt: new Date("2030-01-02") },
    })

    expect(result.passed).toBe(false)
    if (!result.passed) expect(result.details).toContain("events[event].created_at")
  })

  test("undeclared auto-managed columns are still skipped", async () => {
    const manifest = defineManifest((m) => m.dbTable("event", "primary", "events", { id: 1 }))

    expect((await verifyManifest(manifest, [], {})).passed).toBe(true)
  })

  test("a declared expectation also applies on the relation-scope path", async () => {
    mocks.live.parents = [{ id: 7 }]
    mocks.live.children = [{ id: 100, parent_id: 7, created_at: STORED }]
    const manifest = defineManifest((m) =>
      m
        .dbTable("parent", "primary", "parents", { id: 7 })
        .dbTable("child", "primary", "children", ({ ref }) => ({
          id: rule.autoIncrement(),
          parent_id: ref("parent", "id"),
          created_at: "2026-12-14 09:00:00",
        })),
    )

    expect((await verifyManifest(manifest, [], {})).passed).toBe(false)
  })

  test("a literal null on a non-PK auto-increment column is compared", async () => {
    mocks.live.tickets = [{ code: "T-1", seq: 42 }]
    const manifest = defineManifest((m) =>
      m.dbTable("ticket", "primary", "tickets", { code: "T-1", seq: null }),
    )

    expect((await verifyManifest(manifest, [], {})).passed).toBe(false)
  })

  test("rule.autoIncrement() on a non-PK auto-increment column stays store-assigned", async () => {
    mocks.live.tickets = [{ code: "T-1", seq: 42 }]
    const manifest = defineManifest((m) =>
      m.dbTable("ticket", "primary", "tickets", { code: "T-1", seq: rule.autoIncrement() }),
    )

    expect((await verifyManifest(manifest, [], {})).passed).toBe(true)
  })
})
