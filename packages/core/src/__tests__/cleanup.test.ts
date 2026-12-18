import { expect, test } from "vitest"
import {
  Instant,
  SetupError,
  createSandbox,
  createSeam,
  defineManifest,
  defineStore,
  expr,
  memoryStore,
  resourceType,
  type Manifest,
  type Seam,
  type StoreAdapter,
} from "../index.js"

const rows = defineStore("db", {
  rows: resourceType<{ id: number; title?: string; relatedId?: number }>(),
}).rows
const files = defineStore("storage", {
  objects: resourceType<{ id: number; rowId: number }>(),
}).objects

async function failedSetup(seam: Seam, manifest: Manifest) {
  const error: unknown = await seam.setup(manifest).catch((cause: unknown) => cause)
  expect(error).toBeInstanceOf(SetupError)
  return error as SetupError
}

test("cleans a setup in reverse dependency order and retries only unresolved resources", async () => {
  const db = memoryStore({ rows: { key: ["id"] } })
  const storage = memoryStore({ objects: { key: ["id"] } })
  const deleted: string[] = []
  let failDelete = true
  const seam = createSeam({
    stores: {
      db: {
        ...db,
        async cleanup(resource, token) {
          const result = await db.cleanup!(resource, token)
          if (result === "deleted") deleted.push("db")
          return result
        },
      },
      storage: {
        ...storage,
        async cleanup(resource, token) {
          if (failDelete) throw new Error("temporary delete failure")
          const result = await storage.cleanup!(resource, token)
          if (result === "deleted") deleted.push("storage")
          return result
        },
      },
    },
  })
  const fixture = await seam.setup(
    defineManifest("attachment", (m) => {
      const row = m.entry("row", rows, { id: 1 })
      m.entry("independent", rows, { id: 2 })
      m.entry("file", files, { id: 1, rowId: expr.ref(row, "id") })
    }),
  )

  const first = await seam.cleanup(fixture)
  expect(first.complete).toBe(false)
  expect(first.items).toEqual([
    expect.objectContaining({ entry: "file", status: "failed", cause: expect.any(Error) }),
    expect.objectContaining({ entry: "row", status: "blocked", blockedBy: ["file"] }),
    expect.objectContaining({ entry: "independent", status: "deleted" }),
  ])
  expect(db.all("rows")).toEqual([{ id: 1 }])
  expect(storage.all("objects")).toEqual([{ id: 1, rowId: 1 }])

  failDelete = false
  const [second, third] = await Promise.all([seam.cleanup(fixture), seam.cleanup(fixture)])
  expect(second.complete).toBe(true)
  expect(second.items.map((item) => item.status)).toEqual(["deleted", "deleted", "gone"])
  expect(third.items.map((item) => item.status)).toEqual(["gone", "gone", "gone"])
  expect(deleted).toEqual(["db", "storage", "db"])
  expect(db.all("rows")).toEqual([])
  expect(storage.all("objects")).toEqual([])
})

test("protects pre-existing base data and a replacement at the exact same key and values", async () => {
  const db = memoryStore({ rows: { key: ["id"] } })
  const seam = createSeam({ stores: { db } })
  db.insert("rows", { id: 3, title: "pre-existing" })
  const fixture = await seam.setup(
    defineManifest("ownership", (m) => {
      m.entry("modified", rows, { id: 1, title: "fixture" })
      m.entry("replaced", rows, { id: 2, title: "fixture" })
    }),
  )
  db.update("rows", { id: 1 }, { id: 8, title: "app update" })
  db.delete("rows", { id: 2 })
  db.insert("rows", { id: 2, title: "fixture" })
  const result = await seam.cleanup(fixture)
  expect(result.complete).toBe(true)
  expect(result.items.map((item) => item.status)).toEqual(["gone", "deleted"])
  expect(db.all("rows")).toEqual([
    { id: 3, title: "pre-existing" },
    { id: 2, title: "fixture" },
  ])
})

test("uses private ownership from an original setup source on the same sandbox", async () => {
  const db = memoryStore({ rows: { key: ["id"] } })
  const sandbox = createSandbox({ name: "test", stores: { db } })
  const seam = createSeam({ sandbox })
  const manifest = defineManifest("source", (m) => m.entry("row", rows, { id: 1 }))
  const fixture = await seam.setup(manifest)
  const verified = await seam.verify(manifest)
  await expect(seam.cleanup(verified.snapshot)).rejects.toThrow(/original setup/)
  await expect(seam.cleanup({ ...fixture })).rejects.toThrow(/original setup/)
  await expect(seam.cleanup(new SetupError("forged", [], {}))).rejects.toThrow(/original setup/)
  const other = createSeam({ sandbox: createSandbox({ name: "test", stores: { db } }) })
  await expect(other.cleanup(fixture)).rejects.toThrow(/another sandbox/)
  expect(db.all("rows")).toEqual([{ id: 1 }])
  expect((await createSeam({ sandbox }).cleanup(fixture)).complete).toBe(true)
})

test("retains ownership even when a write throws after creation and before observations", async () => {
  const db = memoryStore({ rows: { key: ["id"] } })
  const adapter: StoreAdapter = {
    ...db,
    async materialize(resource, values, recordOwnership) {
      const row = await db.materialize(resource, values, recordOwnership)
      if (values.id === 3) throw new Error("read after creation failed")
      return row
    },
  }
  const seam = createSeam({ stores: { db: adapter } })
  const error = await failedSetup(
    seam,
    defineManifest("partial", (m) => {
      const parent = m.entry("a", rows, { id: 1 })
      m.entry("b", rows, { id: 2 })
      m.entry("c", rows, { id: 3, relatedId: expr.ref(parent, "id") })
    }),
  )
  expect(Object.keys(error.materialized)).toEqual(["a", "b"])
  expect(error.message).toMatch(/c.*creation confirmed.*conditional cleanup/)
  expect(error.cause).toEqual(new Error("read after creation failed"))
  expect(db.all("rows")).toHaveLength(3)
  expect((await seam.cleanup(error)).items.map((item) => [item.entry, item.status])).toEqual([
    ["c", "deleted"],
    ["b", "deleted"],
    ["a", "deleted"],
  ])
  expect(db.all("rows")).toEqual([])
})

test("reports an uncertain write and keeps its dependency without guessing a deletion target", async () => {
  const db = memoryStore({ rows: { key: ["id"] } })
  const adapter: StoreAdapter = {
    ...db,
    async materialize(resource, values, recordOwnership) {
      if (values.id === 2) {
        db.insert(resource, values)
        throw new Error("write response lost")
      }
      return db.materialize(resource, values, recordOwnership)
    },
  }
  const seam = createSeam({ stores: { db: adapter } })
  const error = await failedSetup(
    seam,
    defineManifest("unconfirmed", (m) => {
      const parent = m.entry("parent", rows, { id: 1 })
      m.entry("child", rows, { id: 2, relatedId: expr.ref(parent, "id") })
    }),
  )
  const result = await seam.cleanup(error)
  expect(result.complete).toBe(false)
  expect(result.items).toEqual([
    expect.objectContaining({ entry: "child", status: "unconfirmed" }),
    expect.objectContaining({ entry: "parent", status: "blocked", blockedBy: ["child"] }),
  ])
  expect(db.all("rows")).toEqual([{ id: 1 }, { id: 2, relatedId: 1 }])
})

test("rejects missing and repeated ownership reports for an otherwise satisfied setup", async () => {
  const db = memoryStore({ rows: { key: ["id"] } })
  const seam = createSeam({
    stores: {
      db: {
        ...db,
        async materialize(resource, values, recordOwnership) {
          const row = db.insert(resource, values)
          if (values.id === 2) {
            recordOwnership?.({})
            recordOwnership?.({})
          }
          return row
        },
        async cleanup() {
          throw new Error("cleanup was called without one ownership token")
        },
      },
    },
  })
  const fixture = await seam.setup(
    defineManifest("no-token", (m) => {
      m.entry("missing", rows, { id: 1 })
      m.entry("repeated", rows, { id: 2 })
    }),
  )
  const result = await seam.cleanup(fixture)
  expect(result.complete).toBe(false)
  expect(result.items.map((item) => item.status)).toEqual(["unconfirmed", "unconfirmed"])
  expect(db.all("rows")).toEqual([{ id: 1 }, { id: 2 }])
})

test("keeps a write receipt when a later expression or the final fixture read fails", async () => {
  const db = memoryStore({ rows: { key: ["id"] } })
  const seam = createSeam({ stores: { db } })
  const invalidReference = defineManifest("unavailable", (m) => {
    const parent = m.entry("parent", rows, { id: 1 })
    m.entry("child", rows, { id: 2, title: expr.ref(parent, "title") })
  })
  const expressionError = await failedSetup(seam, invalidReference)
  expect(expressionError.message).toContain('evaluating "child"')
  expect(expressionError.message).toMatch(/child.*not attempted/)
  expect(expressionError.cause).toMatchObject({
    message: expect.stringMatching(/not available after/),
  })
  expect(Object.keys(expressionError.materialized)).toEqual(["parent"])
  expect((await seam.cleanup(expressionError)).complete).toBe(true)

  const failing = createSeam({
    stores: {
      db: {
        ...db,
        async discover() {
          throw new Error("cannot read fixture")
        },
      },
    },
  })
  const checkError = await failedSetup(
    failing,
    defineManifest("readback", (m) => m.entry("row", rows, { id: 3 })),
  )
  expect(checkError.message).toContain("final readback")
  expect(checkError.cause).toEqual(new Error("cannot read fixture"))
  expect(Object.keys(checkError.materialized)).toEqual(["row"])
  expect((await failing.cleanup(checkError)).complete).toBe(true)
  expect(db.all("rows")).toEqual([])
})

test.each(["evaluation", "write", "readback"] as const)(
  "retains a cleanup receipt when the %s error cannot be formatted",
  async (stage) => {
    const cause: unknown =
      stage === "evaluation"
        ? Object.create(null)
        : Object.defineProperty(new Error(), "message", {
            get() {
              throw new Error("cannot get message")
            },
          })
    const db = memoryStore({ rows: { key: ["id"] } })
    const seam = createSeam({
      stores: {
        db: {
          ...db,
          async materialize(resource, values, recordOwnership) {
            const row = await db.materialize(resource, values, recordOwnership)
            if (stage === "write" && values.id === 2) throw cause
            return row
          },
          async discover(resource, filters) {
            if (stage === "readback") throw cause
            return db.discover(resource, filters)
          },
        },
      },
    })
    const secondId =
      stage === "evaluation"
        ? expr.rule({
            id: "failed-sample",
            valueType: "number",
            sample() {
              throw cause
            },
            member: () => ({ ok: true }),
          })
        : 2
    const manifest = defineManifest("unprintable-error", (m) => {
      m.entry("first", rows, { id: 1 })
      m.entry("second", rows, { id: secondId })
    })

    const error = await failedSetup(seam, manifest)
    expect(error.cause === cause).toBe(true)
    expect(error.message).toContain("seam.cleanup(error)")
    expect(error.message).not.toContain("cannot get message")
    expect(db.all("rows")).toHaveLength(stage === "evaluation" ? 1 : 2)
    expect((await seam.cleanup(error)).complete).toBe(true)
    expect(db.all("rows")).toEqual([])
  },
)

test("retains resources when the adapter has no conditional cleanup method", async () => {
  const db = memoryStore({ rows: { key: ["id"] } })
  const adapter: StoreAdapter = {
    resources: db.resources,
    target: db.target,
    materialize: db.materialize,
    discover: db.discover,
  }
  const seam = createSeam({ stores: { db: adapter } })
  const fixture = await seam.setup(
    defineManifest("unsupported", (m) => m.entry("a", rows, { id: 1 })),
  )
  const result = await seam.cleanup(fixture)
  expect(result.complete).toBe(false)
  expect(result.items).toEqual([expect.objectContaining({ entry: "a", status: "unsupported" })])
  expect(db.all("rows")).toEqual([{ id: 1 }])
})

test("does not ask for ownership or call a method without a cleanup declaration", async () => {
  const db = memoryStore({ rows: { key: ["id"] } })
  const seam = createSeam({
    stores: {
      db: {
        ...db,
        resources: { rows: { key: ["id"], capabilities: { setup: true, discover: "all" } } },
        async materialize(resource, values, recordOwnership) {
          expect(recordOwnership).toBeUndefined()
          return db.materialize(resource, values)
        },
        async cleanup() {
          throw new Error("undeclared cleanup was called")
        },
      },
    },
  })
  const fixture = await seam.setup(
    defineManifest("unsupported", (m) => m.entry("a", rows, { id: 1 })),
  )
  expect((await seam.cleanup(fixture)).items).toEqual([
    expect.objectContaining({ entry: "a", status: "unsupported" }),
  ])
  expect(db.all("rows")).toEqual([{ id: 1 }])
})

test("event fixtures retain their history and are reported as unsupported", async () => {
  const events = defineStore("db", {
    events: resourceType<{ id: number; sentAt: Instant }>(),
  }).events
  const db = memoryStore({
    events: {
      key: ["id"],
      kind: "event",
      occurredAt: "sentAt",
      fields: {
        id: { type: "number", nullable: false },
        sentAt: { type: "instant", nullable: false },
      },
    },
  })
  const seam = createSeam({ stores: { db } })
  const sentAt = Instant.parse("2026-06-01T10:00:00Z")
  const fixture = await seam.setup(
    defineManifest("event", (m) => m.entry("message", events, { id: 1, sentAt })),
  )
  expect(db.resources.events?.capabilities.cleanup).toBeUndefined()
  expect((await seam.cleanup(fixture)).items).toEqual([
    expect.objectContaining({ entry: "message", status: "unsupported" }),
  ])
  expect(db.all("events")).toEqual([{ id: 1, sentAt }])
})

test("reports uncertain writes, unattempted entries and independent cleanup without leaking values", async () => {
  const db = memoryStore({ rows: { key: ["id"] } })
  const storage = memoryStore({ objects: { key: ["id"] } })
  const cause = new Error("sensitive driver text")
  const seam = createSeam({
    stores: {
      db,
      storage: {
        ...storage,
        async materialize(resource, values) {
          storage.insert(resource, values)
          throw cause
        },
      },
    },
  })
  const manifest = defineManifest("partial", (m) => {
    const parent = m.entry("parent", rows, { id: 1, title: "private title" })
    m.entry("independent", rows, { id: 2 })
    m.entry("file", files, { id: 1, rowId: expr.ref(parent, "id") })
    m.entry("later", files, { id: 2, rowId: expr.ref(parent, "id") })
  })
  const error = await failedSetup(seam, manifest)
  expect(error.cause).toBe(cause)
  expect(error.message).not.toMatch(/sensitive driver text|private title/)
  expect(error.message).toContain('writing "file"')
  expect(error.message).toMatch(/parent.*materialized.*conditional cleanup/)
  expect(error.message).toMatch(/file.*outcome unknown/)
  expect(error.message).toMatch(/later.*not attempted/)
  expect(error.message).toContain("cleanup")
  for (const status of ["deleted", "gone"]) {
    const result = await seam.cleanup(error)
    expect(result.complete).toBe(false)
    expect(result.items.map((i) => [i.entry, i.status])).toEqual([
      ["file", "unconfirmed"],
      ["parent", "blocked"],
      ["independent", status],
    ])
  }
  expect(db.all("rows")).toEqual([{ id: 1, title: "private title" }])
  expect(storage.all("objects")).toEqual([{ id: 1, rowId: 1 }])
  const replacement = createSeam({
    stores: {
      db: memoryStore({ rows: { key: ["id"] } }),
      storage: memoryStore({ objects: { key: ["id"] } }),
    },
  })
  expect((await replacement.setup(manifest)).verdict).toBe("satisfied")
})
