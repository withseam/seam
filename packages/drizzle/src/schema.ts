/**
 * Seam resource types from Drizzle tables (ADR 0018): the field types a
 * manifest is checked against come from the application's own schema, never
 * written twice. The mapping follows the SQL type, as `drizzleTables` does at
 * run time, not Drizzle's JavaScript mode: a `bigint({ mode: "number" })`
 * column holds a Seam `bigint`.
 */

import { getTableName, is, Table } from "drizzle-orm"
import type {
  Bytes,
  Decimal,
  Instant,
  LocalDate,
  LocalDateTime,
  ResourceType,
  SeamValue,
} from "@withseam/core"

/**
 * The Seam value type of each supported Drizzle column type, by SQL type.
 * Strings and JSON keep Drizzle's own data type (enum literals, `$type<T>()`).
 */
interface ValueTypes {
  MySqlInt: number
  MySqlMediumInt: number
  MySqlSmallInt: number
  MySqlTinyInt: number
  MySqlYear: number
  MySqlFloat: number
  MySqlDouble: number
  MySqlReal: number
  PgInteger: number
  PgSmallInt: number
  PgSerial: number
  PgSmallSerial: number
  PgReal: number
  PgDoublePrecision: number
  MySqlSerial: bigint
  MySqlBigInt53: bigint
  MySqlBigInt64: bigint
  PgBigInt53: bigint
  PgBigInt64: bigint
  PgBigSerial53: bigint
  PgBigSerial64: bigint
  MySqlDecimal: Decimal
  MySqlDecimalNumber: Decimal
  MySqlDecimalBigInt: Decimal
  PgNumeric: Decimal
  PgNumericNumber: Decimal
  PgNumericBigInt: Decimal
  MySqlBoolean: boolean
  PgBoolean: boolean
  MySqlBinary: Bytes
  MySqlVarBinary: Bytes
  MySqlTimestamp: Instant
  MySqlTimestampString: Instant
  MySqlDateTime: LocalDateTime
  MySqlDateTimeString: LocalDateTime
  // Drizzle's types do not record withTimezone: the store decides at bind time.
  PgTimestamp: Instant | LocalDateTime
  PgTimestampString: Instant | LocalDateTime
  MySqlDate: LocalDate
  MySqlDateString: LocalDate
  PgDate: LocalDate
  PgDateString: LocalDate
  MySqlCustomColumn: SeamValue
  PgCustomColumn: SeamValue
}
type Strings =
  | "MySqlChar"
  | "MySqlVarChar"
  | "MySqlText"
  | "MySqlEnumColumn"
  | "MySqlEnumObjectColumn"
  | "PgChar"
  | "PgVarchar"
  | "PgText"
  | "PgUUID"
  | "PgEnumColumn"
  | "PgEnumObjectColumn"
type Jsons = "MySqlJson" | "PgJson" | "PgJsonb"

/** A column's Seam value type; `never` for types drizzleTables refuses. */
type ValueOf<C extends ColumnConfig> = C["columnType"] extends keyof ValueTypes
  ? ValueTypes[C["columnType"]]
  : C["columnType"] extends Strings
    ? Extract<C["data"], string> extends never
      ? string
      : Extract<C["data"], string>
    : C["columnType"] extends Jsons
      ? C["data"] extends SeamValue
        ? C["data"]
        : SeamValue
      : never

interface ColumnConfig {
  readonly columnType: string
  readonly data: unknown
  readonly notNull: boolean
  readonly hasDefault: boolean
  readonly hasRuntimeDefault: boolean
  readonly isAutoincrement: boolean
  readonly identity: unknown
  readonly generated: unknown
}

type Columns<T extends Table> = { [K in keyof T["_"]["columns"]]: T["_"]["columns"][K]["_"] }

type Fields<T extends Table> = {
  readonly [K in keyof Columns<T> as Columns<T>[K]["name"]]: Columns<T>[K] extends ColumnConfig
    ? ValueOf<Columns<T>[K]> | (Columns<T>[K]["notNull"] extends true ? never : null)
    : never
}

/**
 * Columns the database fills when a write omits them: a database default,
 * auto-increment, identity or a generated column. `$defaultFn` runs in the
 * application, which Seam bypasses, so it does not count.
 */
type Generated<T extends Table> = {
  [K in keyof Columns<T>]: Columns<T>[K] extends ColumnConfig
    ? Columns<T>[K]["hasRuntimeDefault"] extends true
      ? never
      : Columns<T>[K]["hasDefault"] extends true
        ? Columns<T>[K]["name"]
        : Columns<T>[K]["isAutoincrement"] extends true
          ? Columns<T>[K]["name"]
          : undefined extends Columns<T>[K]["identity"]
            ? undefined extends Columns<T>[K]["generated"]
              ? never
              : Columns<T>[K]["name"]
            : Columns<T>[K]["name"]
    : never
}[keyof Columns<T>]

/**
 * The resource types of a schema's tables. Anything else in it (relations)
 * is `undefined`, so a manifest cannot name it. Mapped key by key, so a
 * table's types are worked out only when a manifest uses the table.
 */
export type DrizzleSchema<S> = {
  readonly [K in keyof S as K extends symbol ? never : K]: S[K] extends Table
    ? ResourceType<Fields<S[K]>, Generated<S[K]> & keyof Fields<S[K]>>
    : undefined
}

/**
 * Resource types from Drizzle tables, for `defineStore`. Pass the tables, or
 * the whole schema module: `defineStore("db", drizzleSchema(schema))`.
 */
export function drizzleSchema<const S extends Record<string, unknown>>(
  schema: S,
): DrizzleSchema<S> {
  return Object.freeze(
    Object.fromEntries(
      Object.entries(schema)
        .filter(([, value]) => is(value, Table))
        .map(([key, table]) => [key, Object.freeze({ name: getTableName(table as Table) })]),
    ),
  ) as DrizzleSchema<S>
}
