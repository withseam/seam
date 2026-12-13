import { beforeEach, describe, expect, test, vi } from "vitest"

// In-memory MySQL stand-in that also answers INSERTs, so setupManifest runs.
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
  const live: Record<string, Record<string, unknown>[]> = { blobs: [] }
  let nextId = 1
  return {
    live,
    reset: () => {
      live.blobs = []
      nextId = 1
    },
    metas: new Map([
      [
        "blobs",
        {
          database: "primary" as const,
          tableName: "blobs",
          primaryKey: "id",
          columns: new Map(
            [
              column("id", "int", true),
              column("status"),
              column("digest", "varbinary"),
              column("seen_at", "datetime"),
            ].map((c) => [c.name, c]),
          ),
        },
      ],
    ]),
    execute: vi.fn(async (sql: string, params: unknown[]) => {
      const insert = sql.match(/^INSERT INTO `([a-z_]+)` \(([^)]*)\)/)
      if (insert) {
        const columns = [...insert[2].matchAll(/`([a-z_]+)`/g)].map((m) => m[1])
        const row: Record<string, unknown> = { id: nextId++ }
        // Like mysql2: bytes are stored and read back as a Buffer.
        columns.forEach((col, i) => {
          const value = params[i]
          row[col] = value instanceof Uint8Array ? Buffer.from(value) : value
        })
        live[insert[1]]!.push(row)
        return [{ insertId: row.id, affectedRows: 1 }, []]
      }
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
import { prepareSamples, resolveManifestForInsert } from "../normalize.js"
import { defineManifest, extendManifest, rule, setupManifest, verifyManifest } from "../index.js"

const DIGEST = Buffer.from([0xde, 0xad, 0xbe, 0xef, 0xff])

const draft = defineManifest("draft", (m) =>
  m.dbTable("blob", "primary", "blobs", {
    id: rule.autoIncrement(),
    status: 1,
    // Untyped (runtime-validated) entries do not admit Buffer in their static
    // cell type; schema-typed .table() entries do (Uint8Array).
    digest: DIGEST as never,
  }),
)
const states = extendManifest(draft, (m) =>
  m.state("approved", { blob: { status: 2 } }).state("archived", { blob: { status: 3 } }),
)

describe("binary values across setup → verify → observations → verify (#25)", () => {
  beforeEach(() => {
    registerTestDatabases()
    mocks.reset()
  })

  test("an unchanged binary column verifies in every later state", async () => {
    const precondition = await setupManifest(draft)
    // Setup inserts the declared bytes, not a key-by-key copy of the Buffer.
    const stored = mocks.live.blobs![0]!.digest
    expect(Buffer.isBuffer(stored) && stored.equals(DIGEST)).toBe(true)

    mocks.live.blobs![0]!.status = 2
    const step1 = await verifyManifest(states.approved, precondition, { depth: "full" })
    expect(step1.details).toBeUndefined()

    mocks.live.blobs![0]!.status = 3
    const step2 = await verifyManifest(states.archived, step1.observations, { depth: "full" })
    expect(step2.details).toBeUndefined()
    expect(step2.passed).toBe(true)
  })

  test("a changed binary column fails in the later state", async () => {
    const precondition = await setupManifest(draft)

    mocks.live.blobs![0]!.status = 2
    const step1 = await verifyManifest(states.approved, precondition, { depth: "full" })
    expect(step1.passed).toBe(true)

    mocks.live.blobs![0]!.status = 3
    mocks.live.blobs![0]!.digest = Buffer.from([0xde, 0xad, 0xbe, 0xef, 0xfe])
    const step2 = await verifyManifest(states.archived, step1.observations, { depth: "full" })
    expect(step2.passed).toBe(false)
    if (!step2.passed) expect(step2.failures[0]?.path).toBe("blobs[blob].digest")
  })

  test("setup inserts Date values as Dates, not as {}", async () => {
    const at = new Date(2026, 0, 2, 3, 4, 5)
    const manifest = defineManifest((m) =>
      m.dbTable("blob", "primary", "blobs", {
        id: rule.autoIncrement(),
        status: 1,
        digest: DIGEST as never,
        seen_at: at as never,
      }),
    )

    await setupManifest(manifest)

    const stored = mocks.live.blobs![0]!.seen_at
    expect(stored instanceof Date && stored.getTime() === at.getTime()).toBe(true)
  })

  test("a captured observation snapshot verified as a manifest keeps its binary values", async () => {
    const precondition = await setupManifest(draft)
    mocks.live.blobs![0]!.status = 2
    const step1 = await verifyManifest(states.approved, precondition, { depth: "full" })
    expect(step1.passed).toBe(true)

    // Verifying the observations themselves (cloned internally) must not turn
    // the BinaryValue into a plain object.
    const replay = await verifyManifest({ entries: step1.observations }, step1.observations, {
      depth: "full",
    })
    expect(replay.details).toBeUndefined()
    expect(replay.passed).toBe(true)
  })

  test("setup results do not alias the definition's mutable values", async () => {
    const digest = Buffer.from([0xde, 0xad, 0xbe, 0xef, 0xff])
    const manifest = defineManifest((m) =>
      m.dbTable("blob", "primary", "blobs", {
        id: rule.autoIncrement(),
        status: 1,
        digest: digest as never,
      }),
    )

    const realized = await setupManifest(manifest)
    ;(realized[0]!.columns.digest as unknown as Buffer)[0] = 0x00

    expect(digest[0]).toBe(0xde)
    expect((manifest.entries[0]!.columns.digest as unknown as Buffer)[0]).toBe(0xde)
  })

  test("bytes inside rule.objectFromEntries are copied as well", async () => {
    const digest = Buffer.from([0xde, 0xad])
    const manifest = defineManifest((m) =>
      m.dbTable("blob", "primary", "blobs", {
        id: rule.autoIncrement(),
        status: 1,
        digest: rule.objectFromEntries([["d", digest as never]]),
      }),
    )
    const [entry] = resolveManifestForInsert(manifest, prepareSamples(manifest))
    // The marker is still unfolded here (setup folds it at insert time).
    const marker = entry!.columns.digest as unknown as { entries: [string, Buffer][] }
    const copied = marker.entries[0]![1]

    expect(copied).not.toBe(digest)
    expect(Buffer.isBuffer(copied) && copied.equals(digest)).toBe(true)
  })
})
