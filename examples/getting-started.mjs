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

// Stand-in for the application action.
const status = process.argv.includes("--wrong") ? "cancelled" : "shipped"
db.update("shipments", { id: 1 }, { status })

await seam.assert(shipped, { before })
console.log("Shipment verified.")
