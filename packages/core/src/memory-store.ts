/**
 * An in-memory store: no I/O quirks, so it isolates the core's semantics.
 * Generated fields are assigned as increasing integers per resource type.
 */

import type {
  Filter,
  ResourceCapabilities,
  ResourceSpec,
  StoreAdapter,
  StoreRecord,
} from "./store.js"
import { locate } from "./location.js"
import { toSeamValue, valueEquals, type SeamValue } from "./values.js"

export interface MemoryStore extends StoreAdapter {
  /** Direct access for tests that play the application. */
  insert(resource: string, values: Record<string, unknown>): StoreRecord
  update(resource: string, where: Filter, changes: Record<string, unknown>): number
  delete(resource: string, where: Filter): number
  all(resource: string): StoreRecord[]
}

const capabilities: ResourceCapabilities = Object.freeze({ setup: true, discover: "all" })

export function memoryStore(
  schema: Record<string, Omit<ResourceSpec, "capabilities">>,
): MemoryStore {
  const resources = Object.freeze(
    Object.fromEntries(
      Object.entries(schema).map(([name, spec]) => [name, { ...spec, capabilities }]),
    ),
  )
  const tables = new Map<string, StoreRecord[]>(Object.keys(resources).map((name) => [name, []]))
  const counters = new Map<string, number>()
  // Keys present per table, so a duplicate is found without scanning rows.
  const keys = new Map<string, Set<string>>(Object.keys(resources).map((name) => [name, new Set()]))
  const keyOf = (resource: string, row: StoreRecord) =>
    locate("memory", resource, resources[resource]!, row).id

  const table = (resource: string): StoreRecord[] => {
    const rows = tables.get(resource)
    if (!rows) throw new Error(`[seam] memory store: unknown resource type "${resource}"`)
    return rows
  }
  const matches = (row: StoreRecord, filter: Filter): boolean =>
    Object.entries(filter).every(
      ([field, value]) => field in row && valueEquals(row[field]!, value),
    )

  const insert = (resource: string, values: Record<string, unknown>): StoreRecord => {
    const rows = table(resource)
    const spec = resources[resource]!
    const row: Record<string, SeamValue> = {}
    for (const field of spec.generated ?? []) {
      if (values[field] === undefined) {
        const next = (counters.get(`${resource}.${field}`) ?? 0) + 1
        counters.set(`${resource}.${field}`, next)
        row[field] = next
      }
    }
    const stored = toSeamValue({ ...row, ...values }) as StoreRecord
    if (spec.key.some((field) => stored[field] === undefined)) {
      throw new Error(`[seam] memory store: ${resource} needs key fields ${spec.key.join(", ")}`)
    }
    const key = keyOf(resource, stored)
    if (keys.get(resource)!.has(key)) {
      throw new Error(`[seam] memory store: duplicate key in ${resource}`)
    }
    keys.get(resource)!.add(key)
    rows.push(stored)
    return stored
  }

  return {
    resources,
    target: async () => ({ kind: "memory" }),
    insert,
    async materialize(resource, values) {
      return insert(resource, values)
    },
    async discover(resource, filters) {
      return table(resource).filter((row) => filters.some((filter) => matches(row, filter)))
    },
    update(resource, where, changes) {
      const rows = table(resource)
      const spec = resources[resource]!
      const next = rows.map((row) =>
        matches(row, where) ? (toSeamValue({ ...row, ...changes }) as StoreRecord) : row,
      )
      // Keys stay unique, as insert requires; on a conflict nothing changes.
      const nextKeys = next.map((row) => locate("memory", resource, spec, row).id)
      const unique = new Set(nextKeys)
      if (unique.size !== nextKeys.length) {
        throw new Error(`[seam] memory store: the update would duplicate a key in ${resource}`)
      }
      keys.set(resource, unique)
      let count = 0
      next.forEach((row, index) => {
        if (row !== rows[index]) count++
        rows[index] = row
      })
      return count
    },
    delete(resource, where) {
      const rows = table(resource)
      const kept = rows.filter((row) => !matches(row, where))
      const count = rows.length - kept.length
      // Compact in place, without passing one argument per row.
      rows.length = 0
      for (const row of kept) rows.push(row)
      keys.set(resource, new Set(kept.map((row) => keyOf(resource, row))))
      return count
    },
    all(resource) {
      return [...table(resource)]
    },
  }
}
