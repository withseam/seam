/**
 * What differs between relational databases: connections, SQL syntax,
 * generated keys, driver values and introspection. Nothing else in Seam
 * knows which database it talks to.
 */

import type { SeamValue } from "seam-core"
import type { SqlColumn, SqlTable } from "./schema.js"

export type Row = Record<string, unknown>

export interface Dialect {
  readonly name: string
  quote(identifier: string): string
  /** The placeholder for the 1-based parameter `index`. */
  placeholder(index: number): string
  query(sql: string, params: readonly unknown[]): Promise<Row[]>
  /** Inserts a row (driver values) and returns the stored row (driver values). */
  insert(table: SqlTable, row: Row): Promise<Row>
  toDriver(value: SeamValue, column: SqlColumn): unknown
  fromDriver(raw: unknown, column: SqlColumn): SeamValue
  /** Reads the tables' columns and primary keys from the database. */
  introspect(tables: readonly string[]): Promise<SqlTable[]>
  close(): Promise<void>
}

export function assertIdentifier(identifier: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(identifier)) {
    throw new Error(`[seam-sql] unsafe identifier: ${JSON.stringify(identifier)}`)
  }
  return identifier
}
