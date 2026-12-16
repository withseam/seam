/** Review of #81 at ec30be1: sandbox and store identity, keys, large failures. */

import { describe, expect, test } from "vitest"
import {
  Instant,
  createSandbox,
  createSeam,
  defineManifest,
  expr,
  fixedClock,
  memoryStore,
  seededRandom,
  resource,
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
