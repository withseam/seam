import { createSeam, defineManifest, defineStore, expr, memoryStore, resourceType } from "@withseam/core"
import { toSeamValue, valueEquals } from "@withseam/core/adapter"
import * as core from "@withseam/core"
import { memoryHarness } from "@withseam/core/testkit"

const rows = defineStore("db", { rows: resourceType<{ id: number; status: string }, "id">() }).rows
const initial = defineManifest("initial", (m) => ({
  row: m.entry("row", rows, { id: expr.generated(), status: "open" }),
}))
const closed = initial.extend("closed", (m) => m.update(initial.handles.row, { status: "closed" }))

export async function main() {
  if (!valueEquals(toSeamValue({ name: "packed" }), { name: "packed" })) {
    throw new Error("The adapter entry did not normalize values")
  }
  if ("toSeamValue" in core || "formatValue" in core)
    throw new Error("Adapter and internal helpers leaked into the core entry")

  const harness = memoryHarness()
  await harness.reset()
  const db = memoryStore({ rows: { key: ["id"], generated: ["id"] } })
  const seam = createSeam({ stores: { db } })
  const before = await seam.setup(initial)
  if ((await seam.verify(closed, { before })).passed) throw new Error("The update was not checked")
  db.update("rows", {}, { status: "closed" })
  if (!(await seam.verify(closed, { before })).passed) throw new Error("The update was not found")
}
