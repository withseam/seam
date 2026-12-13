import { beforeEach, describe, expect, test, vi } from "vitest"

// In-memory MySQL stand-in: answers `SELECT ... FROM \`t\` WHERE \`c\` = ? AND ...`.
const mocks = vi.hoisted(() => {
  const column = (name: string, dataType = "int", auto = false) => ({
    name,
    dataType,
    hasDefault: auto,
    defaultValue: undefined,
    defaultIsSql: false,
    hasOnUpdate: false,
    isAutoIncrement: auto,
    isGenerated: false,
    notNull: true,
  })
  const live: Record<string, Record<string, unknown>[]> = {}
  return {
    live,
    metas: new Map([
      [
        "docs",
        {
          database: "primary" as const,
          tableName: "docs",
          primaryKey: "id",
          columns: new Map(
            [column("id", "int", true), column("status"), column("payload", "json")].map((c) => [
              c.name,
              c,
            ]),
          ),
        },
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
import { compareCell } from "../compare.js"
import { Observations } from "../observe.js"
import { prepareEntriesForVerification } from "../normalize.js"
import { isManifestMarker } from "../types.js"
import { defineManifest, extendManifest, rule, verifyManifest } from "../index.js"
import type { ManifestEntries } from "../index.js"

describe("markers are identified by brand, never by shape (#24)", () => {
  beforeEach(() => registerTestDatabases())

  test("observed JSON shaped like a marker stays data in the next verification", async () => {
    const base = defineManifest((m) =>
      m.dbTable("doc", "primary", "docs", { id: 1, status: 1, payload: { wrap: "x" } }),
    )
    const states = extendManifest(base, (m) => m.state("next", { doc: { status: 2 } }))
    // Step 1 observed application data that happens to look like a token rule.
    const precondition: ManifestEntries = [
      {
        key: "doc",
        address: "docs",
        columns: { id: 1, status: 1, payload: { wrap: { kind: "generated_token" } } },
      },
    ]
    mocks.live.docs = [{ id: 1, status: 2, payload: { wrap: "completely-different" } }]

    const result = await verifyManifest(states.next, precondition, { depth: "full" })

    expect(result.passed).toBe(false)
  })

  test("literal JSON in a manifest shaped like a marker is compared as data", () => {
    const literal = { kind: "ref", key: "a", column: "b" }

    expect(isManifestMarker(literal)).toBe(false)
    expect(
      compareCell(literal, { kind: "ref", key: "a", column: "b" }, { path: "p", options: {} }),
    ).toEqual([])
    expect(
      compareCell(literal, { kind: "ref", key: "a", column: "c" }, { path: "p", options: {} }),
    ).not.toEqual([])
  })

  test("a top-level observed value shaped like a marker is observed, not skipped", () => {
    const observations = Observations.fromEntries([
      { key: "doc", address: "docs", columns: { payload: { kind: "generated_token" } } },
    ])

    expect(observations.value("doc", "payload")).toEqual({
      found: true,
      value: { kind: "generated_token" },
    })
  })

  test("verification works on a snapshot of rule options, not the definition's markers", () => {
    const token = rule.token({ pattern: "^a+$" })
    const definition = defineManifest((m) =>
      m.dbTable("doc", "primary", "docs", { id: 1, status: token }),
    )

    const [entry] = prepareEntriesForVerification(definition, new Observations())
    const snapshot = entry!.columns.status as typeof token
    ;(token.options as { pattern?: string }).pattern = "^b+$"

    expect(snapshot).not.toBe(token)
    expect(isManifestMarker(snapshot)).toBe(true)
    expect(snapshot.options?.pattern).toBe("^a+$")
  })

  test("an unbranded deferred_ref-shaped value in an expected row is compared as data", async () => {
    mocks.live.docs = [
      { id: 1, status: 1, payload: { kind: "deferred_ref", key: "x", column: "y" } },
    ]
    const manifest = defineManifest((m) =>
      m.dbTable("doc", "primary", "docs", {
        id: 1,
        status: 1,
        payload: { kind: "deferred_ref", key: "x", column: "z" },
      }),
    )

    expect((await verifyManifest(manifest, [], {})).passed).toBe(false)
  })

  test("builder-created markers keep their identity", () => {
    expect(isManifestMarker(rule.token())).toBe(true)
    expect(isManifestMarker(rule.autoIncrement())).toBe(true)
    // The brand is invisible to JSON and deep equality.
    expect(JSON.parse(JSON.stringify(rule.autoIncrement()))).toEqual({ kind: "auto_increment" })
    expect(isManifestMarker(JSON.parse(JSON.stringify(rule.autoIncrement())))).toBe(false)
  })
})

// Type-only conformance cases must never execute as runtime fixtures.
// eslint-disable-next-line no-constant-condition
if (false) {
  defineManifest((m) =>
    m.table("author", "authors", {
      // @ts-expect-error a hand-written marker literal is not a rule in a typed column
      email: { kind: "generated_token", options: { setupValue: "x" } },
    }),
  )
  // Builder-created markers type-check without casts.
  defineManifest((m) => m.table("author", "authors", { email: rule.token({ setupValue: "x" }) }))
  // In a column that accepts arbitrary JSON, the same object is plain data.
  defineManifest((m) =>
    m.table("article", "articles", { payload: { kind: "generated_token", options: {} } }),
  )
}
