import { createClient, RESP_TYPES } from "@redis/client"
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest"
import {
  Bytes,
  Instant,
  createSeam,
  defineManifest,
  defineStore,
  expr,
  resourceType,
} from "@withseam/core"
import { valueEquals } from "@withseam/core/adapter"
import { resourceConformanceSuite } from "@withseam/core/testkit"
import { sqlStore } from "@withseam/sql"
import { postgresDialect } from "@withseam/sql/postgres"
import { redisSchema, redisStore } from "../index.js"

const url = process.env.SEAM_TEST_REDIS_URL
const postgresUrl = process.env.SEAM_TEST_POSTGRES_URL
if (!url && process.env.SEAM_REQUIRE_INTEGRATION === "1") {
  throw new Error(
    "[test] Redis/Valkey is required (SEAM_REQUIRE_INTEGRATION=1) but SEAM_TEST_REDIS_URL is missing",
  )
}
if (!postgresUrl && process.env.SEAM_REQUIRE_INTEGRATION === "1") {
  throw new Error("[test] Redis cross-store integration requires SEAM_TEST_POSTGRES_URL")
}

const strings = defineStore("cache", redisSchema).strings
const bytes = new Bytes([0, 255, 128, 65])

describe.skipIf(!url)("Redis/Valkey string keys", () => {
  const endpoint = url ?? "redis://127.0.0.1:1"
  const namespace = `seam-test-${crypto.randomUUID()}`
  const otherNamespace = `seam-test-other-${crypto.randomUUID()}`
  const adapter = redisStore({ url: endpoint, namespace })
  const other = redisStore({ url: endpoint, namespace: otherNamespace })
  const app = createClient({ url: endpoint, socket: { reconnectStrategy: false } })
    .withTypeMapping({ [RESP_TYPES.BLOB_STRING]: Buffer, [RESP_TYPES.NUMBER]: String })
    .on("error", () => {})
  const seam = createSeam({ stores: { cache: adapter } })
  const used = new Set<string>()
  const physical = (key: string, prefix = namespace) => {
    const name = `${prefix}:${key}`
    used.add(name)
    return name
  }

  beforeAll(async () => {
    await app.connect()
  })
  afterAll(async () => {
    adapter.close()
    other.close()
    if (app.isOpen) {
      try {
        if (used.size) await app.del([...used])
      } finally {
        app.destroy()
      }
    }
  })

  describe("resource contract", () => {
    const key = "conformance"
    beforeEach(async () => {
      await app.del(physical(key))
    })
    resourceConformanceSuite(
      "Redis/Valkey",
      {
        store: () => adapter,
        resource: "strings",
        where: { key },
        fixture: { key, value: bytes, expiresAt: null },
        changed: { value: new Bytes([1]) },
        async insert(values) {
          if (typeof values.key !== "string" || !(values.value instanceof Bytes)) {
            throw new Error("Invalid Redis conformance row")
          }
          await app.set(physical(values.key), Buffer.from(values.value.toUint8Array()))
        },
      },
      { describe, test },
    )
  })

  test("keeps binary data and a millisecond TTL beyond JavaScript's safe integers", async () => {
    const key = "exact"
    const name = physical(key)
    const milliseconds = 9_007_199_254_740_993n
    const expiresAt = Instant.fromEpochNanoseconds(milliseconds * 1_000_000n)
    const manifest = defineManifest("exact", (m) =>
      m.entry("key", strings, { key, value: bytes, expiresAt }),
    )
    const before = await seam.setup(manifest)
    expect(before.entries.key?.fields.expiresAt?.value).toEqual(expiresAt)
    expect(await app.get(name)).toEqual(Buffer.from(bytes.toUint8Array()))
    expect(await app.pExpireTime(name)).toBe(milliseconds.toString())
    expect((await seam.verify(manifest)).passed).toBe(true)
  })

  test("detects changes to bytes, persistence and expiry or deletion", async () => {
    const key = "timeline"
    const name = physical(key)
    const deadline = Date.now() + 60_000
    const expiresAt = Instant.fromEpochMilliseconds(deadline)
    const manifest = defineManifest("persistent", (m) => ({
      session: m.entry("session", strings, { key, value: bytes, expiresAt: null }),
    }))
    const withExpiry = manifest.extend("expiring", (m) =>
      m.update(manifest.handles.session, { expiresAt }),
    )
    const before = await seam.setup(manifest)
    expect(await app.pExpireTime(name)).toBe("-1")
    expect((await seam.verify(withExpiry, { before })).passed).toBe(false)
    await app.pExpireAt(name, deadline)
    expect((await seam.verify(withExpiry, { before })).passed).toBe(true)
    await app.set(name, Buffer.from([0, 255, 0, 65]), { expiration: "KEEPTTL" })
    expect((await seam.verify(withExpiry, { before })).passed).toBe(false)
    await app.pExpire(name, 0)
    const absent = defineManifest("expired", (m) => m.absent(strings, { key }))
    expect((await seam.verify(absent)).passed).toBe(true)
    expect((await seam.verify(manifest)).passed).toBe(false)
  })

  test("completeness and absence cover only the explicitly named key", async () => {
    const key = "isolated"
    await app.set(physical(key, otherNamespace), Buffer.from([1]))
    await app.set(physical("unrelated"), Buffer.from([2]))
    physical(key)
    const absent = defineManifest("absent", (m) => m.absent(strings, { key }))
    expect((await seam.verify(absent)).passed).toBe(true)
    expect((await createSeam({ stores: { cache: other } }).verify(absent)).passed).toBe(false)
    const complete = defineManifest("complete", (m) => {
      m.entry("key", strings, { key, value: bytes })
      m.complete(strings, { key })
    })
    await seam.setup(complete)
    expect((await seam.verify(complete)).passed).toBe(true)
    expect((await seam.verify(absent)).passed).toBe(false)
    const unscoped = defineManifest("unscoped", (m) => m.absent(strings, {}))
    await expect(seam.verify(unscoped)).rejects.toThrow(/concrete value for key/)
  })

  test("setup preserves existing keys and unsupported reads do not become absence", async () => {
    const key = "existing"
    const name = physical(key)
    await app.set(name, Buffer.from([9]))
    const fixture = defineManifest("fixture", (m) => m.entry("key", strings, { key, value: bytes }))
    await expect(seam.setup(fixture)).rejects.toMatchObject({
      name: "SetupError",
      cause: { message: expect.stringMatching(/already exists/) },
    })
    expect(await app.get(name)).toEqual(Buffer.from([9]))
    await app.del(name)
    await app.hSet(name, "format", "hash")
    const absent = defineManifest("absent", (m) => m.absent(strings, { key }))
    await expect(seam.verify(absent)).rejects.toThrow(/WRONGTYPE/)
    const closed = redisStore({ url: endpoint, namespace })
    closed.close()
    await expect(createSeam({ stores: { cache: closed } }).verify(absent)).rejects.toThrow(
      /store is closed/,
    )
  })

  test("concurrent requests keep each connection transaction together", async () => {
    const records = Array.from({ length: 12 }, (_, i) => {
      const key = `concurrent-${i}`
      physical(key)
      return { key, value: new Bytes([i]), expiresAt: null }
    })
    const concurrent = redisStore({ url: endpoint, namespace })
    try {
      const written = await Promise.all(
        records.map((record) => concurrent.materialize("strings", record)),
      )
      const read = await Promise.all(
        records.map(({ key }) => concurrent.discover("strings", [{ key }])),
      )
      for (const [i, expected] of records.entries()) {
        expect(valueEquals(written[i]!, expected)).toBe(true)
        expect(read[i]).toHaveLength(1)
        expect(valueEquals(read[i]![0]!, expected)).toBe(true)
      }
    } finally {
      concurrent.close()
    }
  })

  test.skipIf(!postgresUrl)(
    "checks references in both directions between PostgreSQL and a named cache key",
    async () => {
      const table = `redis_cross_${crypto.randomUUID().slice(0, 8)}`
      const rows = defineStore("db", {
        rows: resourceType<{ id: number; payload: Bytes; cache_key: string | null }>(table),
      }).rows
      const key = "linked"
      const name = physical(key)
      const cross = defineManifest("linked", (m) => {
        const source = m.entry("source", rows, { id: 1, payload: bytes })
        const cached = m.entry("cached", strings, { key, value: expr.ref(source, "payload") })
        m.entry("index", rows, { id: 2, payload: bytes, cache_key: expr.ref(cached, "key") })
      })
      const dialect = postgresDialect({ connectionString: postgresUrl! })
      try {
        const guard = createSeam({ stores: { db: sqlStore({ dialect, tables: [] }) } })
        await guard.verify(defineManifest("empty", () => {}))
        await dialect.query(
          `CREATE TABLE ${table} (id INTEGER PRIMARY KEY, payload BYTEA NOT NULL, cache_key TEXT)`,
          [],
        )
        try {
          const tables = await dialect.introspect([table])
          const crossStore = createSeam({
            stores: { cache: adapter, db: sqlStore({ dialect, tables }) },
          })
          await crossStore.setup(cross)
          expect((await crossStore.verify(cross)).passed).toBe(true)
          await app.set(name, Buffer.from([2]))
          expect((await crossStore.verify(cross)).passed).toBe(false)
          await app.set(name, Buffer.from(bytes.toUint8Array()))
          await dialect.query(`UPDATE ${table} SET cache_key = $1 WHERE id = 2`, ["wrong"])
          expect((await crossStore.verify(cross)).passed).toBe(false)
        } finally {
          await dialect.query(`DROP TABLE ${table}`, [])
        }
      } finally {
        await dialect.close()
      }
    },
  )
})
