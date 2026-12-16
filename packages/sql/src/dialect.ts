/**
 * What differs between relational databases: connections, SQL syntax,
 * generated keys, driver values and introspection. Nothing else in Seam
 * knows which database it talks to.
 */

import type { SeamValue, StoreTarget } from "@withseam/core"
import type { SqlColumn, SqlTable } from "./schema.js"

export type Row = Record<string, unknown>

export interface Dialect {
  readonly name: string
  quote(identifier: string): string
  /** The placeholder for the 1-based parameter `index`. */
  placeholder(index: number): string
  query(sql: string, params: readonly unknown[]): Promise<Row[]>
  /** SELECT without a WHERE clause, when the driver needs a lossless projection. */
  select?(table: SqlTable): string
  /** Inserts a row (driver values) and returns the stored row (driver values). */
  insert(table: SqlTable, row: Row): Promise<Row>
  toDriver(value: SeamValue, column: SqlColumn): unknown
  fromDriver(raw: unknown, column: SqlColumn): SeamValue
  /** Reads the tables' columns and primary keys from the database. */
  introspect(tables: readonly string[]): Promise<SqlTable[]>
  /** The server, and the database the server reports it is using (ADR 0017). */
  target(tables?: readonly string[]): Promise<StoreTarget>
  close(): Promise<void>
}

/** The host and port of a connection URL, as configured; "" when it has none. */
export function endpointOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return ""
  }
}

export function assertIdentifier(identifier: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(identifier)) {
    throw new Error(`[@withseam/sql] unsafe identifier: ${JSON.stringify(identifier)}`)
  }
  return identifier
}
