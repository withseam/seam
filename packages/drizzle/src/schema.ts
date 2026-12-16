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
} from "seam-core"

type Number_ =
  | "MySqlInt"
  | "MySqlMediumInt"
  | "MySqlSmallInt"
  | "MySqlTinyInt"
  | "MySqlYear"
  | "MySqlFloat"
  | "MySqlDouble"
  | "MySqlReal"
  | "PgInteger"
  | "PgSmallInt"
  | "PgSerial"
  | "PgSmallSerial"
  | "PgReal"
  | "PgDoublePrecision"
type BigInt_ =
  | "MySqlSerial"
  | "MySqlBigInt53"
  | "MySqlBigInt64"
  | "PgBigInt53"
  | "PgBigInt64"
  | "PgBigSerial53"
  | "PgBigSerial64"
type Decimal_ =
  | "MySqlDecimal"
  | "MySqlDecimalNumber"
  | "MySqlDecimalBigInt"
  | "PgNumeric"
  | "PgNumericNumber"
  | "PgNumericBigInt"
type String_ =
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
type Json_ = "MySqlJson" | "PgJson" | "PgJsonb"

/** The Seam value type of a column, by its Drizzle column type. */
type ValueOf<C extends ColumnConfig> = C["columnType"] extends Number_
  ? number
  : C["columnType"] extends BigInt_
    ? bigint
    : C["columnType"] extends Decimal_
      ? Decimal
      : C["columnType"] extends "MySqlBoolean" | "PgBoolean"
        ? boolean
        : C["columnType"] extends String_
          ? C["data"] extends string
            ? C["data"]
            : string
          : C["columnType"] extends "MySqlBinary" | "MySqlVarBinary"
            ? Bytes
            : C["columnType"] extends Json_
              ? C["data"] extends SeamValue
                ? C["data"]
                : SeamValue
              : C["columnType"] extends "MySqlTimestamp" | "MySqlTimestampString"
                ? Instant
                : C["columnType"] extends "MySqlDateTime" | "MySqlDateTimeString"
                  ? LocalDateTime
                  : // Drizzle's types do not record withTimezone: the store decides at bind time.
                    C["columnType"] extends "PgTimestamp" | "PgTimestampString"
                    ? Instant | LocalDateTime
                    : C["columnType"] extends
                          | "MySqlDate"
                          | "MySqlDateString"
                          | "PgDate"
                          | "PgDateString"
                      ? LocalDate
                      : C["columnType"] extends "MySqlCustomColumn" | "PgCustomColumn"
                        ? SeamValue
                        : never // unsupported: drizzleTables refuses the table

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

/** The resource types of a schema's tables; anything else in it (relations) is left out. */
export type DrizzleSchema<S> = {
  readonly [K in keyof S as S[K] extends Table ? K : never]: S[K] extends Table
    ? ResourceType<Fields<S[K]>, Generated<S[K]> & keyof Fields<S[K]>>
    : never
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
