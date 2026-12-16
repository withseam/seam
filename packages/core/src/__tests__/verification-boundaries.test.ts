/**
 * Boundaries found in the review of #81 (ADR 0010 §1, §4).
 */

import { describe, expect, test } from "vitest"
import {
  Instant,
  createSandbox,
  createSeam,
  defineManifest,
  expr,
  fixedClock,
  memoryStore,
  rule,
  seededRandom,
  resource,
  type StoreAdapter,
} from "../index.js"

const clock = fixedClock(Instant.parse("2026-06-01T10:00:00Z"))
const t = (s: string) => Instant.parse(`2026-06-01T${s}Z`)

describe("a setup on another instance never interleaves with a verification (ADR 0010 §4)", () => {
  test("a mail set up while a verification is reading is not evidence", async () => {
    const db = memoryStore({
      users: { key: ["id"], generated: ["id"] },
      mails: { key: ["id"], generated: ["id", "sentAt"], kind: "event", occurredAt: "sentAt" },
    })
    const order: string[] = []
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const store: StoreAdapter = {
      target: async () => ({ kind: "memory" as const }),
      resources: db.resources,
      async discover(resource, filters) {
        if (resource === "mails") {
          order.push("verify:reads mails")
          await gate
        }
        return db.discover(resource, filters)
      },
      async materialize(resource, values) {
        if (resource === "mails") order.push("setup:sends mail")
        return db.insert(
          resource,
          resource === "mails" ? { sentAt: t("10:00:00"), ...values } : values,
        )
      },
    }
    const sandbox = createSandbox({ name: "shared", stores: { db: store } })
    const a = createSeam({ sandbox, clock, random: seededRandom(1) })
    const b = createSeam({ sandbox, clock, random: seededRandom(2) })
    db.insert("users", { email: "a@example.test" })
    const welcomed = defineManifest("welcomed", (m) => {
      m.entry("user", resource("db", "users"), { id: expr.generated(), email: "a@example.test" })
      m.entry("welcome", resource("db", "mails"), {
        id: expr.generated(),
        sentAt: expr.generated(),
        to: "a@example.test",
      })
    })
    const mailOnly = defineManifest("mailOnly", (m) =>
      m.entry("welcome", resource("db", "mails"), {
        id: expr.generated(),
        sentAt: expr.generated(),
        to: "a@example.test",
      }),
    )
    const verifying = a.verify(welcomed, { window: { start: t("09:00:00"), end: t("11:00:00") } })
    await new Promise((resolve) => setTimeout(resolve, 5))
    const settingUp = b.setup(mailOnly)
    await new Promise((resolve) => setTimeout(resolve, 5))
    release()
    const result = await verifying
    await settingUp
    expect(result.passed).toBe(false) // the application never sent a mail
    expect(order.indexOf("setup:sends mail")).toBeGreaterThan(order.indexOf("verify:reads mails"))
  })
})

describe("references read the current state (ADR 0010 §1)", () => {
  test("a new child referencing a skipped parent compares with the parent's current value", async () => {
    const db = memoryStore({ rows: { key: ["id"] } })
    const seam = createSeam({ stores: { db }, clock, random: seededRandom(1) })
    const root = defineManifest("root", (m) =>
      m.entry("p", resource("db", "rows"), { id: 1, code: rule.matches(/.+/, { sample: "x" }) }),
    )
    const withChild = root.extend("child", (m) =>
      m.entry("c", resource("db", "rows"), {
        id: 2,
        code: expr.ref(m.inherited("p", resource("db", "rows")), "code"),
      }),
    )
    db.insert("rows", { id: 1, code: "old" })
    const before = await seam.verify(root)
    expect(before.passed).toBe(true)
    // The application changes the parent (undeclared) and adds a child with the old value.
    db.update("rows", { id: 1 }, { code: "new" })
    db.insert("rows", { id: 2, code: "old" })
    const result = await seam.verify(withChild, { before: before.snapshot })
    expect(result.passed).toBe(false)
  })
})

describe("only the reference leaves of a structure follow their source (ADR 0010 §1)", () => {
  test("a rule-sampled sibling of a reference keeps its observed value", async () => {
    const db = memoryStore({ rows: { key: ["id"] } })
    const seam = createSeam({ stores: { db }, clock, random: seededRandom(1) })
    const root = defineManifest("root", (m) => {
      const parent = m.entry("parent", resource("db", "rows"), { id: 1, code: "old" })
      m.entry("child", resource("db", "rows"), {
        id: 2,
        obj: expr.object({ code: expr.ref(parent, "code"), nonce: rule.oneOf(["a", "b"]) }),
      })
      return { parent }
    })
    const renamed = root.extend("renamed", (m) => m.update(root.handles.parent, { code: "new" }))
    const fixture = await seam.setup(root)
    const nonce = (db.all("rows").find((r) => r.id === 2)!.obj as { nonce: string }).nonce
    db.update("rows", { id: 1 }, { code: "new" })
    db.update("rows", { id: 2 }, { obj: { code: "new", nonce: nonce === "a" ? "b" : "a" } })
    const result = await seam.verify(renamed, { before: fixture })
    expect(result.failures.map((f) => f.path)).toEqual(["child.obj.nonce"])
    db.update("rows", { id: 2 }, { obj: { code: "new", nonce } })
    expect((await seam.verify(renamed, { before: fixture })).failures).toEqual([])
  })
})
