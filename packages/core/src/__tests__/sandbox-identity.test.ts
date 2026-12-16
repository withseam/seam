/** Review of #81 at ec30be1: sandbox and store identity, keys, large failures. */

import { describe, expect, test } from "vitest"
import {
  Bytes,
  Decimal,
  Instant,
  LocalDate,
  LocalDateTime,
  createSandbox,
  createSeam,
  defineManifest,
  defineStore,
  expr,
  fixedClock,
  memoryStore,
  seededRandom,
  resource,
  resourceType,
  type Sandbox,
  type StoreAdapter,
} from "../index.js"
import { locate } from "../location.js"

const clock = fixedClock(Instant.parse("2026-06-01T10:00:00Z"))
const t = (s: string) => Instant.parse(`2026-06-01T${s}Z`)

describe("a sandbox owns its stores; sandboxes are identified by object", () => {
  test("a snapshot from a different sandbox with the same name is refused", async () => {
    const db = memoryStore({ rows: { key: ["id"], generated: ["id"] } })
    const root = defineManifest("root", (m) =>
      m.entry("a", resource("db", "rows"), { id: expr.generated(), x: 1 }),
    )
    const next = root.extend("next", () => {})
    const fixture = await createSeam({
      sandbox: createSandbox({ name: "test", stores: { db } }),
    }).setup(root)
    const other = createSeam({ sandbox: createSandbox({ name: "test", stores: { db } }) })
    await expect(other.verify(next, { before: fixture })).rejects.toThrow(/another sandbox/)
  })

  test("one adapter registered under two names is refused", () => {
    const db = memoryStore({ rows: { key: ["id"] } })
    expect(() => createSandbox({ stores: { writer: db, reader: db } })).toThrow(
      /both "writer" and "reader"/,
    )
  })

  test("a different store with the same name in another sandbox keeps its own provenance", async () => {
    const mails = () =>
      memoryStore({
        mails: { key: ["id"], generated: ["id", "sentAt"], kind: "event", occurredAt: "sentAt" },
      })
    const storeA = mails()
    const storeB = mails()
    const adapter = (db: ReturnType<typeof mails>): StoreAdapter => ({
      target: async () => ({ kind: "memory" as const }),
      resources: db.resources,
      discover: (r, f) => db.discover(r, f),
      materialize: async (r, v) => db.insert(r, { sentAt: t("10:00:00"), ...v }),
    })
    const sent = defineManifest("sent", (m) =>
      m.entry("mail", resource("db", "mails"), {
        id: expr.generated(),
        sentAt: expr.generated(),
        to: "a@x.test",
      }),
    )
    const x = createSeam({
      sandbox: createSandbox({ name: "x", stores: { db: adapter(storeA) } }),
      clock,
      random: seededRandom(1),
    })
    const y = createSeam({
      sandbox: createSandbox({ name: "y", stores: { db: adapter(storeB) } }),
      clock,
      random: seededRandom(2),
    })
    await x.setup(sent) // id 1 in store A
    storeB.insert("mails", { to: "a@x.test", sentAt: t("10:00:00") }) // the application, id 1 in store B
    const window = { start: t("09:00:00"), end: t("11:00:00") }
    expect((await y.verify(sent, { window })).passed).toBe(true)
    expect((await x.verify(sent, { window })).passed).toBe(false)
  })
})

describe("keys", () => {
  test("scalar values keep their exact identity in a composite key", async () => {
    const location = {
      ordinal: 1n,
      active: true,
      token: new Bytes([0, 255]),
      amount: new Decimal("1.50"),
      // Outside Date's range, but valid as an exact epoch-nanosecond value.
      at: Instant.fromEpochNanoseconds(10n ** 24n),
      date: new LocalDate("2026-06-01"),
      time: new LocalDateTime("2026-06-01T10:00:00.50"),
    }
    const schema = defineStore("db", { rows: resourceType<typeof location & { status: string }>() })
    const db = memoryStore({ rows: { key: Object.keys(location) } })
    const seam = createSeam({ stores: { db } })
    const root = defineManifest("root", (m) => ({
      row: m.entry("row", schema.rows, { ...location, status: "new" }),
    }))
    const before = await seam.setup(root)
    expect(before.entries.row?.location).toEqual(location)

    const equivalent = {
      ...location,
      token: new Bytes([0, 255]),
      amount: new Decimal("01.5"),
      at: Instant.fromEpochNanoseconds(location.at.epochNanoseconds),
      date: new LocalDate("2026-06-01"),
      time: new LocalDateTime("2026-06-01 10:00:00.5"),
    }
    expect(() => db.insert("rows", { ...equivalent, status: "other" })).toThrow(/duplicate key/)
    db.insert("rows", {
      ...equivalent,
      at: Instant.fromEpochNanoseconds(location.at.epochNanoseconds + 1n),
      status: "updated",
    })
    expect(db.update("rows", equivalent, { status: "updated" })).toBe(1)

    const next = root.extend("next", (m) => m.update(root.handles.row, { status: "updated" }))
    const result = await seam.verify(next, { before })
    expect(result.snapshot.verdict).toBe("satisfied")
    expect(result.snapshot.entries.row?.location).toEqual(location)
    expect(db.delete("rows", equivalent)).toBe(1)
    expect((await seam.verify(next, { before, explain: false })).snapshot.verdict).toBe("violated")
  })

  test("an unexpected key outside Date's range is reported without losing its instant", async () => {
    const schema = defineStore("db", { rows: resourceType<{ at: Instant }>() })
    const db = memoryStore({ rows: { key: ["at"] } })
    const at = Instant.fromEpochNanoseconds(10n ** 24n + 1n)
    db.insert("rows", { at })
    const seam = createSeam({ stores: { db } })
    const absent = defineManifest("absent", (m) => m.absent(schema.rows, {}))

    const result = await seam.verify(absent, { explain: false })
    expect(result.snapshot.verdict).toBe("violated")
    expect(result.failures).toEqual([
      expect.objectContaining({
        kind: "unexpected",
        message: expect.stringContaining(`${at.epochNanoseconds}ns since Unix epoch`),
      }),
    ])
  })

  test("a resource type without key fields is refused before any write", async () => {
    const rows: Record<string, unknown>[] = []
    const store: StoreAdapter = {
      target: async () => ({ kind: "memory" as const }),
      resources: { rows: { key: [], capabilities: { setup: true, discover: "all" } } },
      discover: async () => [],
      materialize: async (_r, v) => {
        rows.push(v)
        return v
      },
    }
    const seam = createSeam({ stores: { db: store } })
    await expect(
      seam.setup(defineManifest("s", (m) => m.entry("a", resource("db", "rows"), { x: 1 }))),
    ).rejects.toThrow(/no key fields/)
    expect(rows).toEqual([])
  })

  test("a key field named __proto__ stays in the location", () => {
    const record = JSON.parse('{"__proto__": 7, "x": 1}') as Record<string, never>
    const { location } = locate("s", "r", { key: ["__proto__"] }, record)
    expect(Object.hasOwn(location, "__proto__")).toBe(true)
    expect(Object.getOwnPropertyDescriptor(location, "__proto__")?.value).toBe(7)
  })
})

test("a very large number of failures is returned, not thrown", async () => {
  const db = memoryStore({ rows: { key: ["id"], generated: ["id"] } })
  for (let i = 0; i < 150_000; i++) db.insert("rows", { status: "deleted" })
  const result = await createSeam({ stores: { db } }).verify(
    defineManifest("s", (m) => m.absent(resource("db", "rows"), { status: "deleted" })),
    { explain: false },
  )
  expect(result.passed).toBe(false)
  expect(result.failures).toHaveLength(150_000)
}, 60_000)

// Type-level: a sandbox can only come from createSandbox.
// eslint-disable-next-line no-constant-condition
if (false) {
  // @ts-expect-error a hand-written object is not a Sandbox
  const forged: Sandbox = { name: "test" }
  void forged
}
