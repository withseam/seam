/**
 * The Drizzle schema adapter: Drizzle table definitions to Seam's relational
 * schema. Drizzle supplies the schema only; reads and writes go through a
 * @withseam/sql dialect, so the same tables work with either engine's dialect.
 */

import { getTableColumns, getTableName, is, type Column, type Table } from "drizzle-orm"
import { MySqlTable, getTableConfig as mysqlConfig } from "drizzle-orm/mysql-core"
import {
  PgEnumColumn,
  PgEnumObjectColumn,
  PgTable,
  getTableConfig as pgConfig,
} from "drizzle-orm/pg-core"
import { fractionalPrecision, type SqlColumn, type SqlTable } from "@withseam/sql"

type Engine = "mysql" | "postgres"

/** Maps a column's SQL type, as Drizzle renders it, to a Seam field type. */
function fieldType(sqlType: string, engine: Engine): SqlColumn["type"] {
  // Modifiers that do not change the value's kind: "bigint unsigned", "int zerofill".
  const t = sqlType.toLowerCase().replace(/\s+(unsigned|zerofill)\b/g, "")
  const base = t.replace(/\s*\(.*?\)/g, "").trim()
  if (engine === "mysql" && /^tinyint\(1\)$/.test(t)) return "boolean"
  switch (base) {
    case "tinyint":
    case "smallint":
    case "mediumint":
    case "int":
    case "integer":
    case "serial":
    case "smallserial":
    case "year":
    case "float":
    case "double":
    case "real":
    case "double precision":
      return engine === "mysql" && base === "serial" ? "bigint" : "number"
    case "bigint":
    case "bigserial":
      return "bigint"
    case "decimal":
    case "numeric":
      return "decimal"
    case "boolean":
      return "boolean"
    case "char":
    case "varchar":
    case "text":
    case "tinytext":
    case "mediumtext":
    case "longtext":
    case "uuid":
    case "character varying":
    case "character":
      return "string"
    case "binary":
    case "varbinary":
    case "blob":
    case "bytea":
      return "bytes"
    case "json":
    case "jsonb":
      return "json"
    case "datetime":
    case "timestamp":
    case "timestamp without time zone":
      return engine === "mysql" && base === "timestamp" ? "instant" : "localDateTime"
    case "timestamp with time zone":
      return "instant"
    case "date":
      return "localDate"
    default:
      if (/^enum/.test(base)) return "string"
      throw new Error(`[@withseam/drizzle] column type "${sqlType}" is not supported yet`)
  }
}

function digits(sqlType: string, fallback: number): number {
  const match = /\((\d+)\)/.exec(sqlType)
  return match ? Number(match[1]) : fallback
}

function column(c: Column, engine: Engine): SqlColumn {
  const sqlType = c.getSQLType()
  // A pgEnum column's SQL type is the enum's own name; its values are strings.
  const type =
    is(c, PgEnumColumn) || is(c, PgEnumObjectColumn) ? "string" : fieldType(sqlType, engine)
  const meta = c as Column & {
    autoIncrement?: boolean
    generatedIdentity?: unknown
    generated?: unknown
    default?: unknown
  }
  const autoIncrement = meta.autoIncrement === true || /^(small|big)?serial$/i.test(sqlType.trim())
  return {
    name: c.name,
    type,
    nullable: !c.notNull,
    // Only defaults the database applies: $defaultFn/$onUpdateFn run in the
    // application, which Seam bypasses, so they do not make a column generated.
    generated:
      meta.default !== undefined ||
      autoIncrement ||
      meta.generatedIdentity !== undefined ||
      meta.generated !== undefined,
    ...(engine === "mysql" ? { autoIncrement } : {}),
    approximate: /^(float|real)\b/i.test(sqlType),
    ...(type === "instant" || type === "localDateTime"
      ? {
          // MySQL rounds written fractions but truncates its own clock; the
          // default precision is 0 in MySQL and 6 in PostgreSQL.
          precision:
            engine === "mysql"
              ? fractionalPrecision(digits(sqlType, 0), "either")
              : fractionalPrecision(digits(sqlType, 6), "round"),
        }
      : {}),
  }
}

/** Seam's relational schema for Drizzle MySQL or PostgreSQL tables. */
export function drizzleTables(tables: readonly Table[], dialect?: string): SqlTable[] {
  return tables.map((table) => {
    const engine: Engine = is(table, MySqlTable)
      ? "mysql"
      : is(table, PgTable)
        ? "postgres"
        : (() => {
            throw new Error(
              `[@withseam/drizzle] ${getTableName(table)}: only MySQL and PostgreSQL tables are supported`,
            )
          })()
    if (dialect !== undefined && dialect !== engine) {
      throw new Error(
        `[@withseam/drizzle] ${getTableName(table)}: a ${engine} table cannot use the ${dialect} dialect`,
      )
    }
    const columns = Object.values(getTableColumns(table))
    const config =
      engine === "mysql" ? mysqlConfig(table as MySqlTable) : pgConfig(table as PgTable)
    if (config.schema !== undefined) {
      throw new Error(
        `[@withseam/drizzle] ${getTableName(table)}: tables in an explicit schema ("${config.schema}") are not supported yet`,
      )
    }
    const composite = config.primaryKeys[0]?.columns.map((c) => c.name)
    const primaryKey = composite ?? columns.filter((c) => c.primary).map((c) => c.name)
    return {
      name: getTableName(table),
      columns: columns.map((c) => column(c, engine)),
      primaryKey,
    }
  })
}
