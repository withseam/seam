/**
 * The relational schema the SQL adapter works from. A schema adapter
 * (database introspection, Drizzle, or a hand-written table list) produces
 * it; any schema adapter combines with any dialect.
 */

import type { FieldType, ResourceSpec, TimePrecision } from "@withseam/core"

export interface SqlColumn {
  readonly name: string
  readonly type: FieldType
  readonly nullable: boolean
  /** The database assigns a value when the column is omitted (default, identity, auto-increment). */
  readonly generated: boolean
  /** Assigned by a counter the dialect can report after an insert (MySQL `insertId`). */
  readonly autoIncrement?: boolean
  /** Single-precision floats: SQL equality differs from JavaScript's, so it is never pushed down. */
  readonly approximate?: boolean
  /** For time columns: the precision and rounding the database applies. */
  readonly precision?: TimePrecision
}

export interface SqlTable {
  readonly name: string
  readonly columns: readonly SqlColumn[]
  readonly primaryKey: readonly string[]
}

export function resourceSpec(table: SqlTable): ResourceSpec {
  if (table.primaryKey.length === 0) {
    throw new Error(
      `[@withseam/sql] table "${table.name}" has no primary key; Seam needs one to locate rows`,
    )
  }
  for (const name of table.primaryKey) {
    if (table.columns.find((c) => c.name === name)?.approximate) {
      throw new Error(
        `[@withseam/sql] ${table.name}.${name}: an approximate (single-precision) key cannot be read back reliably`,
      )
    }
  }
  const precision = Object.fromEntries(
    table.columns.filter((c) => c.precision).map((c) => [c.name, c.precision!]),
  )
  return {
    capabilities: { setup: true, discover: "all" },
    key: [...table.primaryKey],
    generated: table.columns.filter((c) => c.generated).map((c) => c.name),
    // Only positive schema evidence. An omitted metadata flag is not a false flag.
    requiredOnSetup: table.columns
      .filter((c) => c.nullable === false && c.generated === false && !c.autoIncrement)
      .map((c) => c.name),
    precision,
    fields: Object.fromEntries(
      table.columns.map((c) => [c.name, { type: c.type, nullable: c.nullable }]),
    ),
  }
}

/** Precision of a fractional-seconds column with `digits` digits (0–9). */
export function fractionalPrecision(digits: number, mode: TimePrecision["mode"]): TimePrecision {
  return { nanos: 10n ** BigInt(9 - digits), mode }
}
