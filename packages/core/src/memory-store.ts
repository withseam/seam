/**
 * An in-memory store: no I/O quirks, so it isolates the core's semantics.
 * Generated fields are assigned as increasing integers per resource type.
 */

import type { Filter, Record_, ResourceSpec, StoreAdapter } from "./store.js"
import { toSeamValue, valueEquals, type SeamValue } from "./values.js"

export interface MemoryStore extends StoreAdapter {
  /** Direct access for tests that play the application. */
  insert(resource: string, values: Record<string, unknown>): Record_
  update(resource: string, where: Filter, changes: Record<string, unknown>): number
  delete(resource: string, where: Filter): number
  all(resource: string): Record_[]
}

export function memoryStore(resources: Record<string, ResourceSpec>): MemoryStore {
  const tables = new Map<string, Record_[]>(Object.keys(resources).map((name) => [name, []]))
  const counters = new Map<string, number>()

  const table = (resource: string): Record_[] => {
    const rows = tables.get(resource)
    if (!rows) throw new Error(`[seam] memory store: unknown resource type "${resource}"`)
    return rows
  }
  const matches = (row: Record_, filter: Filter): boolean =>
    Object.entries(filter).every(
      ([field, value]) => field in row && valueEquals(row[field]!, value),
    )

  const insert = (resource: string, values: Record<string, unknown>): Record_ => {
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
    const stored = toSeamValue({ ...row, ...values }) as Record_
    const key = Object.fromEntries(spec.key.map((field) => [field, stored[field]!]))
    if (spec.key.some((field) => stored[field] === undefined)) {
      throw new Error(`[seam] memory store: ${resource} needs key fields ${spec.key.join(", ")}`)
    }
    if (rows.some((existing) => matches(existing, key))) {
      throw new Error(`[seam] memory store: duplicate key in ${resource}`)
    }
    rows.push(stored)
    return stored
  }

  return {
    resources,
    insert,
    async materialize(resource, values) {
      return insert(resource, values)
    },
    async discover(resource, filters) {
      return table(resource).filter((row) => filters.some((filter) => matches(row, filter)))
    },
    update(resource, where, changes) {
      const rows = table(resource)
      let count = 0
      rows.forEach((row, index) => {
        if (!matches(row, where)) return
        rows[index] = toSeamValue({ ...row, ...changes }) as Record_
        count++
      })
      return count
    },
    delete(resource, where) {
      const rows = table(resource)
      const kept = rows.filter((row) => !matches(row, where))
      const count = rows.length - kept.length
      rows.splice(0, rows.length, ...kept)
      return count
    },
    all(resource) {
      return [...table(resource)]
    },
  }
}
