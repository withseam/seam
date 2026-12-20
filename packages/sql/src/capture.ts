/**
 * Capture (ADR 0032): one read-only, consistent read of every table in the
 * connected namespace, for the capture CLI. Capture is not verification: it
 * reads what exists, says what it could not read, and never decides
 * anything about a contract.
 */

import { Instant, type FieldType, type StoreRecord } from "@withseam/core"
import type { Dialect, Row } from "./dialect.js"
import type { SqlColumn } from "./schema.js"

export type Query = (sql: string, params: readonly unknown[]) => Promise<Row[]>

/** The tables of the connected namespace, as the database catalog describes them. */
export interface Catalog {
  /** The database (MySQL) or schema (PostgreSQL) whose tables are listed. */
  readonly namespace: string
  readonly tables: readonly CatalogTable[]
}

/** A table as the database catalog describes it, whether or not it can be read. */
export interface CatalogTable {
  readonly name: string
  /** The table's rows and only its own, as SQL text for a FROM clause. */
  readonly source: string
  /** SQL for the size in bytes of one row of the table aliased as `t`, counted before it is read. */
  readonly rowSize: string
  /** `true`, or why the account cannot read every row. */
  readonly readable: true | string
  readonly columns: readonly CatalogColumn[]
  readonly primaryKey: readonly string[]
  readonly uniqueKeys: readonly UniqueKey[]
  readonly foreignKeys: readonly ForeignKey[]
  /** Why rows may be missing or inconsistent even though the table is readable. */
  readonly incomplete?: string
}

/** A column with its Seam mapping, or the database type Seam cannot read yet. */
export type CatalogColumn =
  | { readonly name: string; readonly dbType: string; readonly column: SqlColumn }
  | { readonly name: string; readonly dbType: string; readonly unsupported: string }

/** A unique index, whether or not a constraint owns it. */
export interface UniqueKey {
  /** The key columns, or null when the index is more than plain columns (expressions, prefixes, predicates, null handling). */
  readonly columns: readonly string[] | null
  /** The whole index as the database defines it. It can quote stored values. */
  readonly definition: string
}

export interface ForeignKey {
  readonly columns: readonly string[]
  /** The referenced table's namespace, or null for the captured namespace. */
  readonly schema: string | null
  readonly table: string
  readonly references: readonly string[]
}

export interface CaptureOptions {
  /** Tables to read; the others are reported as excluded. Default: every table. */
  readonly select?: (table: string) => boolean
  /** A table with more rows is reported as partial, without rows. */
  readonly maxRows: number
  /** A table whose rows take more bytes, as the database measures them, is reported as partial, without rows. */
  readonly maxBytes: number
}

/**
 * `complete`: every row and every column was read.
 * `partial`: some rows or columns could not be read; what was read is kept.
 * `unreadable`: nothing could be read.
 * `excluded`: not selected.
 */
export type CaptureStatus = "complete" | "partial" | "unreadable" | "excluded"

export interface CapturedField {
  readonly name: string
  /** The Seam type, or null when the database type is not supported (not captured). */
  readonly type: FieldType | null
  readonly dbType: string
  readonly nullable: boolean | null
  readonly generated: boolean | null
}

export interface CapturedTable {
  readonly name: string
  readonly status: CaptureStatus
  readonly reasons: readonly string[]
  readonly fields: readonly CapturedField[]
  readonly primaryKey: readonly string[]
  readonly uniqueKeys: readonly UniqueKey[]
  readonly foreignKeys: readonly ForeignKey[]
  /**
   * Every row of the table, possibly without the columns the reasons name.
   * Absent when the set of rows is not known: unreadable, excluded, over the
   * row limit, or rows that may be hidden or inconsistent.
   */
  readonly rows?: readonly StoreRecord[]
}

export interface SqlCapture {
  readonly system: string
  readonly endpoint: string
  readonly names: readonly string[]
  readonly namespace: string
  readonly consistency: "transaction"
  readonly startedAt: Instant
  readonly endedAt: Instant
  readonly tables: readonly CapturedTable[]
}

export async function captureSql(dialect: Dialect, options: CaptureOptions): Promise<SqlCapture> {
  if (!dialect.readOnly || !dialect.catalog) {
    throw new Error(`[@withseam/sql] the ${dialect.name} dialect does not support capture yet`)
  }
  for (const limit of ["maxRows", "maxBytes"] as const) {
    if (!Number.isSafeInteger(options[limit]) || options[limit] < 0) {
      throw new Error(`[@withseam/sql] ${limit} must be a non-negative integer`)
    }
  }
  const target = await dialect.target()
  if (target.kind !== "external") throw new Error("[@withseam/sql] capture needs an external target")
  const startedAt = Instant.fromDate(new Date())
  const { namespace, tables } = await dialect.readOnly(async (query) => {
    const catalog = await dialect.catalog!(query)
    const described = [...catalog.tables].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    const captured: CapturedTable[] = []
    for (const table of described) captured.push(await captureTable(dialect, query, table, options))
    return { namespace: catalog.namespace, tables: captured }
  })
  return Object.freeze<SqlCapture>({
    system: target.system,
    endpoint: target.endpoint,
    names: target.names,
    namespace,
    consistency: "transaction",
    startedAt,
    endedAt: Instant.fromDate(new Date()),
    tables,
  })
}

async function captureTable(
  dialect: Dialect,
  query: Query,
  table: CatalogTable,
  options: CaptureOptions,
): Promise<CapturedTable> {
  // Approximate types can be rounded on the way out (MySQL FLOAT), so a change could read as no change.
  const exact = (c: CatalogColumn): c is Extract<CatalogColumn, { column: SqlColumn }> =>
    "column" in c && !c.column.approximate
  const fields = table.columns.map(
    (c): CapturedField =>
      exact(c)
        ? {
            name: c.name,
            type: c.column.type,
            dbType: c.dbType,
            nullable: c.column.nullable,
            generated: c.column.generated,
          }
        : { name: c.name, type: null, dbType: c.dbType, nullable: null, generated: null },
  )
  const base = {
    name: table.name,
    fields,
    primaryKey: table.primaryKey,
    uniqueKeys: table.uniqueKeys,
    foreignKeys: table.foreignKeys,
  }
  if (options.select && !options.select(table.name)) {
    return { ...base, status: "excluded", reasons: [] }
  }
  if (table.readable !== true) return { ...base, status: "unreadable", reasons: [table.readable] }

  const columns = table.columns.flatMap((c) => (exact(c) ? [c.column] : []))
  const reasons: string[] = []
  const unsupported = table.columns.filter((c) => !("column" in c))
  if (unsupported.length) {
    reasons.push(
      `columns of unsupported types are not captured: ${unsupported.map((c) => `${c.name} (${c.dbType})`).join(", ")}`,
    )
  }
  const approximate = table.columns.filter((c) => "column" in c && c.column.approximate)
  if (approximate.length) {
    reasons.push(
      `single-precision values can be rounded when read and are not captured: ${approximate.map((c) => c.name).join(", ")}`,
    )
  }
  if (table.incomplete) {
    // Rows that may be missing must not read as deleted rows.
    return { ...base, status: "partial", reasons: [...reasons, `${table.incomplete}; no rows are kept`] }
  }

  const limited = `SELECT * FROM ${table.source} LIMIT ${options.maxRows + 1}`
  let rows: Row[]
  try {
    // Measured in the database first, so a table over a limit is never transferred.
    const [size] = await query(
      `SELECT COUNT(*) AS n, COALESCE(SUM(${table.rowSize}), 0) AS bytes FROM (${limited}) t`,
      [],
    )
    if (Number(size!.n) > options.maxRows) {
      reasons.unshift(`more than ${options.maxRows} rows (the row limit); no rows are kept`)
      return { ...base, status: "partial", reasons }
    }
    if (Number(size!.bytes) > options.maxBytes) {
      reasons.unshift(`more than ${options.maxBytes} bytes (the byte limit); no rows are kept`)
      return { ...base, status: "partial", reasons }
    }
    rows = await query(limited, [])
  } catch (error) {
    // Driver messages can quote stored values, so only the error code is kept.
    return { ...base, status: "unreadable", reasons: [`the read failed (${code(error)})`] }
  }
  if (rows.length > options.maxRows) {
    reasons.unshift(`more than ${options.maxRows} rows (the row limit); no rows are kept`)
    return { ...base, status: "partial", reasons }
  }
  const ambiguous = new Set<string>()
  let records: StoreRecord[]
  try {
    records = rows.map((row) =>
      Object.freeze(
        Object.fromEntries(
          columns.map((c) => {
            if (!Object.hasOwn(row, c.name)) throw new Unreadable(`the result has no column "${c.name}"`)
            const raw = row[c.name]
            let value
            try {
              value = dialect.fromDriver(raw, c)
            } catch {
              // The mapping error can quote the value, which may be a secret.
              throw new Unreadable(`column "${c.name}" holds a value Seam cannot read as ${c.type}`)
            }
            // JSON null and SQL NULL both read as null.
            if (c.type === "json" && c.nullable && value === null && raw !== null && raw !== undefined) {
              ambiguous.add(c.name)
            }
            return [c.name, value]
          }),
        ),
      ),
    )
  } catch (error) {
    return {
      ...base,
      status: "unreadable",
      reasons: [error instanceof Unreadable ? error.message : `the rows could not be read (${code(error)})`],
    }
  }
  if (ambiguous.size) {
    reasons.push(`JSON null cannot be told apart from SQL NULL in ${[...ambiguous].join(", ")}`)
  }
  return { ...base, status: reasons.length ? "partial" : "complete", reasons, rows: records }
}

class Unreadable extends Error {}

const code = (error: unknown): string => {
  const value = (error as { code?: unknown } | null)?.code
  return typeof value === "string" && /^[\w-]{1,40}$/.test(value) ? value : "no error code"
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** A catalog column: the Seam mapping, or the reason the type is not supported. */
export function catalogColumn(name: string, dbType: string, map: () => SqlColumn): CatalogColumn {
  try {
    return { name, dbType, column: map() }
  } catch (error) {
    return { name, dbType, unsupported: message(error) }
  }
}
