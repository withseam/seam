import { memoryStore } from "../memory-store.js"
import type { ResourceSpec } from "../store.js"
import { KIT_RESOURCES, type ConformanceHarness } from "./conformance.js"

/** The kit's resource types, as a store declares them. */
export const KIT_RESOURCE_SPEC: Omit<ResourceSpec, "capabilities"> = {
  key: ["id"],
  generated: ["id"],
  fields: {
    id: { type: "number", nullable: false },
    label: { type: "string", nullable: false },
    code: { type: "string", nullable: true },
    parent: { type: "number", nullable: true },
  },
}

/** The memory store, as the reference implementation of the kit. */
export function memoryHarness(): ConformanceHarness {
  const db = memoryStore(Object.fromEntries(KIT_RESOURCES.map((name) => [name, KIT_RESOURCE_SPEC])))
  return {
    store: db,
    async reset() {
      for (const resource of KIT_RESOURCES) db.delete(resource, {})
    },
    async insert(resource, values) {
      db.insert(resource, { code: null, parent: null, ...values })
    },
    async update(resource, location, changes) {
      db.update(resource, location, changes)
    },
    async remove(resource, location) {
      db.delete(resource, location)
    },
  }
}
