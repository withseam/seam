import assert from "node:assert/strict"
import { createSeam, defineManifest, memoryStore, resource } from "@withseam/core"

const shipments = resource("db", "shipments")
const open = defineManifest("open", (m) => ({
  shipment: m.entry("shipment", shipments, { id: 1, status: "open" }),
}))
const shipped = open.extend("shipped", (m) => {
  m.update(open.handles.shipment, { status: "shipped" })
})

const db = memoryStore({ shipments: { key: ["id"] } })
const seam = createSeam({ stores: { db } })
const before = await seam.setup(open)

db.update("shipments", { id: 1 }, { status: "shipped" }) // Your application runs here.

const result = await seam.verify(shipped, { before })
assert.ok(result.passed, JSON.stringify(result.failures))
console.log("Shipment verified.")
