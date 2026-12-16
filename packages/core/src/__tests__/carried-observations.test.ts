/** ADR 0013: inherited observations carry until a change is declared. */

import { describe, expect, test } from "vitest"
import {
  Instant,
  createSeam,
  defineManifest,
  expr,
  memoryStore,
  rule,
  resource,
  type Clock,
} from "../index.js"

const t = (s: string) => Instant.parse(`2026-06-01T${s}Z`)

describe("inherited observations carry until a change is declared (ADR 0013)", () => {
  test("a time-dependent value keeps its observed value in a later window", async () => {
    let now = t("10:00:00")
    const clock: Clock = { now: () => now }
    const db = memoryStore({ orders: { key: ["id"] } })
    const seam = createSeam({ stores: { db }, clock })
    const placed = defineManifest("placed", (m) => ({
      order: m.entry("order", resource("db", "orders"), {
        id: 1,
        status: "new",
        created_at: rule.instantInWindow(),
      }),
    }))
    const paid = placed.extend("paid", (m) => m.update(placed.handles.order, { status: "paid" }))
    const fixture = await seam.setup(placed) // created_at = 10:00:00
    db.update("orders", { id: 1 }, { status: "paid" })
    now = t("11:00:00")
    const later = { start: t("10:59:00"), end: t("11:01:00") }
    // The correct, earlier created_at passes although it is outside this window.
    expect((await seam.verify(paid, { before: fixture, window: later })).failures).toEqual([])
    // A created_at rewritten inside this window fails: it is not the observed value.
    db.update("orders", { id: 1 }, { created_at: t("11:00:00") })
    expect(
      (await seam.verify(paid, { before: fixture, window: later })).failures.map((f) => f.path),
    ).toEqual(["order.created_at"])
  })

  test("a generated value changes only where a layer declares it again", async () => {
    const db = memoryStore({ orders: { key: ["id"], generated: ["updated_at"] } })
    const seam = createSeam({ stores: { db } })
    const placed = defineManifest("placed", (m) => ({
      order: m.entry("order", resource("db", "orders"), {
        id: 1,
        status: "new",
        updated_at: expr.generated(),
      }),
    }))
    const paidQuietly = placed.extend("paidQuietly", (m) =>
      m.update(placed.handles.order, { status: "paid" }),
    )
    const paidTouched = placed.extend("paidTouched", (m) =>
      m.update(placed.handles.order, { status: "paid", updated_at: expr.generated() }),
    )
    const fixture = await seam.setup(placed)
    db.update("orders", { id: 1 }, { status: "paid", updated_at: 999 }) // the store bumps updated_at
    expect(
      (await seam.verify(paidQuietly, { before: fixture })).failures.map((f) => f.path),
    ).toEqual(["order.updated_at"])
    expect((await seam.verify(paidTouched, { before: fixture })).failures).toEqual([])
  })
})
