// Review of PR #81 at 64ee5a5. The first test protects event provenance; the
// other two express the policies adopted in ADR 0010 §1 (a new child compares
// with its persistent parent's current value under delta; changing a live
// JSON reference preserves its sampled sibling).
import { test, expect } from "vitest"
import {
  Instant,
  createSandbox,
  createSeam,
  defineManifest,
  expr,
  memoryStore,
  rule,
  type StoreAdapter,
} from "../index.js"

test("an event created by a concurrent setup cannot satisfy an already running verification", async () => {
  const db = memoryStore({
    mail: { key: ["id"], generated: ["id"], kind: "event", occurredAt: "at" },
  })
  const at = Instant.parse("2026-01-01T00:00:00Z")
  const window = { start: at, end: at }
  const m = defineManifest("sent", (m) =>
    m.entry("mail", "db", "mail", { id: expr.generated(), at, subject: "welcome" }),
  )
  // Pause the first read after planning, before it has observed any rows.
  // Allow the in-memory writer to run. A sandbox queue may defer it until
  // after the read. Release on the next turn in either case, without a sleep.
  let release!: () => void
  const readGate = new Promise<void>((resolve) => {
    release = resolve
  })
  let signal!: () => void
  const entered = new Promise<void>((resolve) => {
    signal = resolve
  })
  let gated = true
  const store: StoreAdapter = {
    ...db,
    async discover(type, filters) {
      if (gated) {
        gated = false
        signal()
        await readGate
      }
      return db.discover(type, filters)
    },
  }
  // The sandbox owns the store; both instances share it.
  const sandbox = createSandbox({ name: "shared", stores: { db: store } })
  const writer = createSeam({ sandbox })
  const reader = createSeam({ sandbox })
  const pending = reader.verify(m, { window, explain: false })
  await entered
  const setup = writer.setup(m)
  setImmediate(release)
  const [first, fixture] = await Promise.all([pending, setup])
  expect(fixture.passed).toBe(true)
  expect(db.all("mail")).toHaveLength(1)
  expect((await reader.verify(m, { window, explain: false })).passed).toBe(false)
  expect(first.passed).toBe(false)
})

const tables = () => memoryStore({ p: { key: ["id"] }, c: { key: ["id"] } })
test("policy: a new child must match the current value of its persistent parent under delta", async () => {
  const db = tables(),
    seam = createSeam({ stores: { db } })
  const before = defineManifest("before", (m) => m.entry("p", "db", "p", { id: 1, code: "old" }))
  const after = before.extend("after", (m) =>
    m.entry("c", "db", "c", { id: 2, code: expr.ref("p", "code") }),
  )
  const precondition = await seam.setup(before)
  db.update("p", { id: 1 }, { code: "new" })
  db.insert("c", { id: 2, code: "old" })
  expect((await seam.verify(after, { precondition, depth: "full" })).passed).toBe(false)
  expect((await seam.verify(after, { precondition, depth: "delta" })).passed).toBe(false)
})

test("policy: changing a live JSON reference preserves its sampled sibling", async () => {
  const db = tables(),
    seam = createSeam({ stores: { db }, random: { next: () => 0 } })
  const before = defineManifest("before", (m) => {
    m.entry("p", "db", "p", { id: 1, code: "old" })
    m.entry("c", "db", "c", {
      id: 2,
      obj: expr.object({ code: expr.ref("p", "code"), nonce: rule.oneOf(["a", "b"]) }),
    })
  })
  const after = before.extend("after", (m) => m.update("p", { code: "new" }))
  const precondition = await seam.setup(before)
  expect(precondition.entries.c!.fields.obj!.value).toEqual({ code: "old", nonce: "a" })
  db.update("p", { id: 1 }, { code: "new" })
  for (const nonce of ["a", "b"]) {
    db.update("c", { id: 2 }, { obj: { code: "new", nonce } })
    const full = await seam.verify(after, { precondition, depth: "full" })
    const delta = await seam.verify(after, { precondition, depth: "delta" })
    expect([full.passed, delta.passed]).toEqual([nonce === "a", nonce === "a"])
  }
})
