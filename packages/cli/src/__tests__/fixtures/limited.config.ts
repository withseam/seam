import { memoryStore } from "@withseam/core"
import { store } from "./database.js"

export default async () => ({
  stores: {
    db: store(),
    cache: memoryStore({ entries: { key: ["id"], fields: { id: { type: "string", nullable: false } } } }),
  },
})

export const capture = { maxRows: 2, digest: ["audit_log"] }
