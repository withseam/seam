/**
 * What differs between relational databases: connections, SQL syntax,
 * generated keys, driver values and introspection. Nothing else in Seam
 * knows which database it talks to.
 */

import type { SeamValue, StoreTarget } from "@withseam/core"
import type { CatalogTable, Query } from "./capture.js"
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
  /**
   * Capture (ADR 0032): runs `read` on one connection inside a read-only,
   * repeatable-read transaction that is rolled back afterwards.
   */
  readOnly?<T>(read: (query: Query) => Promise<T>): Promise<T>
  /**
   * Capture: every base table in the connected namespace, readable or not.
   * Throws when the account cannot be shown to see the whole inventory.
   */
  catalog?(query: Query): Promise<readonly CatalogTable[]>
}

/** A TCP connection whose authority also identifies its target to the guard. */
export function networkUrl(url: string, protocols: readonly string[]): URL {
  if (typeof url === "string" && URL.canParse(url)) {
    const parsed = new URL(url)
    if (
      protocols.includes(parsed.protocol) &&
      parsed.hostname &&
      !parsed.hostname.includes("%") &&
      parsed.port !== "0"
    ) {
      return parsed
    }
  }
  throw new Error(
    `[@withseam/sql] use a ${protocols.join(" or ")} URL with a network host and a valid port`,
  )
}

export function assertIdentifier(identifier: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(identifier)) {
    throw new Error(`[@withseam/sql] unsafe identifier: ${JSON.stringify(identifier)}`)
  }
  return identifier
}
