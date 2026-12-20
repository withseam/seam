/**
 * The relational store adapter: one implementation for every dialect and
 * every schema source. It writes and reads rows and maps values; the core
 * evaluates everything else.
 */

import type { Filter, StoreRecord, StoreAdapter } from "@withseam/core"
import { captureSql, type CaptureOptions, type SqlCapture } from "./capture.js"
import type { Dialect, Row } from "./dialect.js"
import { resourceSpec, type SqlColumn, type SqlTable } from "./schema.js"

export interface SqlStoreOptions {
  readonly dialect: Dialect
  readonly tables: readonly SqlTable[]
}

export interface SqlStore extends StoreAdapter {
  readonly dialect: Dialect
  /** Capture (ADR 0033): every table of the connected namespace, not only `tables`. */
  capture(options: CaptureOptions): Promise<SqlCapture>
}

/** Whether SQL equality on the column is Seam equality; otherwise the core checks it alone. */
const pushable = (column: SqlColumn) => column.type !== "json" && !column.approximate

export function sqlStore({ dialect, tables }: SqlStoreOptions): SqlStore {
  const byName = new Map(tables.map((table) => [table.name, table]))
  const tableOf = (name: string) => {
    const table = byName.get(name)
    if (!table) throw new Error(`[@withseam/sql] unknown table "${name}"`)
    return table
  }
  const columnOf = (table: SqlTable, name: string) => {
    const column = table.columns.find((c) => c.name === name)
    if (!column) throw new Error(`[@withseam/sql] ${table.name} has no column "${name}"`)
    return column
  }
  const read = (table: SqlTable, row: Row): StoreRecord =>
    Object.freeze(
      Object.fromEntries(
        table.columns.map((c) => {
          // A declared column the result does not contain is a schema mismatch, never NULL.
          if (!Object.hasOwn(row, c.name)) {
            throw new Error(`[@withseam/sql] ${table.name}: the result has no column "${c.name}"`)
          }
          return [c.name, dialect.fromDriver(row[c.name], c)]
        }),
      ),
    )

  return {
    dialect,
    capture: (options) => captureSql(dialect, options),
    async target() {
      const names = [...byName.keys()]
      const target = await dialect.target(names)
      // A custom in-memory dialect can at least identify wrappers of its own object.
      if (target.kind === "memory" && target.storage === undefined) {
        return { ...target, storage: names.map((partition) => ({ domain: dialect, partition })) }
      }
      return target
    },
    resources: Object.fromEntries(tables.map((table) => [table.name, resourceSpec(table)])),
    async materialize(resource, values) {
      const table = tableOf(resource)
      // Own properties only: a column named __proto__ stays a column.
      const row: Row = Object.fromEntries(
        Object.entries(values).map(([name, value]) => [
          name,
          dialect.toDriver(value, columnOf(table, name)),
        ]),
      )
      return read(table, await dialect.insert(table, row))
    },
    async discover(resource, filters: readonly Filter[]) {
      const table = tableOf(resource)
      const params: unknown[] = []
      const clauses: string[] = []
      let scan = filters.length === 0
      for (const filter of filters) {
        const terms: string[] = []
        for (const [name, value] of Object.entries(filter)) {
          const column = columnOf(table, name)
          // Dropping a term returns more rows, never fewer: always safe.
          if (!pushable(column)) continue
          if (value === null) {
            terms.push(`${dialect.quote(name)} IS NULL`)
            continue
          }
          params.push(dialect.toDriver(value, column))
          terms.push(`${dialect.quote(name)} = ${dialect.placeholder(params.length)}`)
        }
        if (terms.length === 0) scan = true
        clauses.push(terms.join(" AND "))
      }
      const where = scan ? "" : ` WHERE ${clauses.map((c) => `(${c})`).join(" OR ")}`
      const select = dialect.select?.(table) ?? `SELECT * FROM ${dialect.quote(table.name)}`
      const rows = await dialect.query(`${select}${where}`, scan ? [] : params)
      return rows.map((row) => read(table, row))
    },
  }
}
