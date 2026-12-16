/**
 * The MySQL dialect (mysql2). The pool returns BIGINT, DECIMAL and time
 * types as text, and every connection runs in UTC, so values round-trip
 * without loss.
 */

import mysql from "mysql2/promise"
import { Instant, type SeamValue } from "@withseam/core"
import { assertIdentifier, networkUrl, type Dialect, type Row } from "./dialect.js"
import { fractionalPrecision, type SqlColumn, type SqlTable } from "./schema.js"
import { fromDriverValue, toDriverValue } from "./values.js"

export interface MysqlOptions {
  readonly uri: string
  readonly connectionLimit?: number
}

const formats = {
  // TIMESTAMP text in a UTC session: "YYYY-MM-DD HH:MM:SS[.ffffff]".
  instant: (text: string) => Instant.parse(`${text.replace(" ", "T")}Z`),
}

function columnType(dataType: string, columnType: string): SqlColumn["type"] {
  switch (dataType) {
    case "tinyint":
      return columnType === "tinyint(1)" ? "boolean" : "number"
    case "smallint":
    case "mediumint":
    case "int":
    case "year":
    case "float":
    case "double":
      return "number"
    case "bigint":
      return "bigint"
    case "decimal":
      return "decimal"
    case "char":
    case "varchar":
    case "tinytext":
    case "text":
    case "mediumtext":
    case "longtext":
    case "enum":
    case "set":
      return "string"
    case "binary":
    case "varbinary":
    case "tinyblob":
    case "blob":
    case "mediumblob":
    case "longblob":
      return "bytes"
    case "json":
      return "json"
    case "datetime":
      return "localDateTime"
    case "timestamp":
      return "instant"
    case "date":
      return "localDate"
    default:
      throw new Error(`[@withseam/sql] MySQL type "${columnType}" is not supported yet`)
  }
}

export function mysqlDialect(options: MysqlOptions): Dialect {
  const url = networkUrl(options.uri, ["mysql:"])
  if (["socketPath", "stream"].some((name) => url.searchParams.has(name))) {
    throw new Error("[@withseam/sql] MySQL: network endpoint overrides are unsupported")
  }
  const endpoint = url.host
  url.port ||= "3306"
  const pool = mysql.createPool({
    uri: url.href,
    connectionLimit: options.connectionLimit ?? 4,
    dateStrings: true,
    supportBigNumbers: true,
    bigNumberStrings: true,
    decimalNumbers: false,
    // JSON as text: @withseam/sql checks its numbers before they become doubles.
    typeCast: (field, next) => (field.type === "JSON" ? field.string("utf8") : next()),
  })
  pool.pool.on("connection", (connection) => {
    connection.query("SET time_zone = '+00:00'")
  })
  const quote = (identifier: string) => `\`${assertIdentifier(identifier)}\``
  const query = async (sql: string, params: readonly unknown[]): Promise<Row[]> => {
    const [rows] = await pool.query(sql, params as unknown[])
    return rows as Row[]
  }

  return {
    name: "mysql",
    async target(tables = []) {
      const [{ name, caseMode }] = (await query(
        "SELECT DATABASE() AS name, @@lower_case_table_names AS caseMode",
        [],
      )) as [{ name: string | null; caseMode: number }]
      const domain = JSON.stringify(["mysql", url.host.toLowerCase(), name])
      return {
        kind: "external",
        system: "mysql",
        endpoint,
        names: name === null ? [] : [name],
        storage: tables.map((table) => ({
          domain,
          partition: Number(caseMode) === 0 ? table : table.toLowerCase(),
        })),
      }
    },
    quote,
    placeholder: () => "?",
    query,
    async insert(table, row) {
      const columns = Object.keys(row)
      const sql =
        columns.length === 0
          ? `INSERT INTO ${quote(table.name)} () VALUES ()`
          : `INSERT INTO ${quote(table.name)} (${columns.map(quote).join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`
      // mysql2 cannot read a result column named __proto__, so the row could
      // not be read back: refuse the table before anything is written.
      if (table.columns.some((c) => c.name === "__proto__")) {
        throw new Error(`[@withseam/sql] ${table.name}: mysql2 cannot read a column named __proto__`)
      }
      // MySQL reports only the auto-increment counter; any other omitted key
      // could not be read back, so it is refused before anything is written.
      const omitted = table.primaryKey.filter((name) => !Object.hasOwn(row, name))
      for (const name of omitted) {
        const column = table.columns.find((c) => c.name === name)!
        if (!column.autoIncrement || table.primaryKey.length !== 1) {
          throw new Error(
            `[@withseam/sql] MySQL cannot report the generated key ${table.name}.${name}; declare it in the entry`,
          )
        }
      }
      const [result] = await pool.query(sql, Object.values(row))
      const key: Row = Object.fromEntries(
        table.primaryKey.map((name) => [
          name,
          Object.hasOwn(row, name)
            ? row[name]
            : String((result as { insertId: number | string }).insertId),
        ]),
      )
      const where = Object.keys(key)
        .map((name) => `${quote(name)} = ?`)
        .join(" AND ")
      const [rows] = await pool.query(
        `SELECT * FROM ${quote(table.name)} WHERE ${where}`,
        Object.values(key),
      )
      const stored = (rows as Row[])[0]
      if (!stored)
        throw new Error(
          `[@withseam/sql] the row written to ${table.name} cannot be read back by its key`,
        )
      return stored
    },
    toDriver(value: SeamValue, column) {
      if (column.type === "instant" && value instanceof Instant) {
        return value.toString().replace("T", " ").replace("Z", "")
      }
      return toDriverValue(value, column)
    },
    fromDriver: (raw, column) => fromDriverValue(raw, column, formats),
    async introspect(tables) {
      if (tables.length === 0) return []
      const [[mode]] = (await pool.query("SELECT @@SESSION.sql_mode AS mode")) as unknown as [
        [{ mode: string }],
      ]
      // Written fractions round (unless TIME_TRUNCATE_FRACTIONAL), but values
      // from the server clock are truncated: a stored value may be either.
      const rounding = mode!.mode.includes("TIME_TRUNCATE_FRACTIONAL") ? "truncate" : "either"
      const marks = tables.map(() => "?").join(", ")
      const columns = await query(
        `SELECT TABLE_NAME AS t, COLUMN_NAME AS c, DATA_TYPE AS dt, COLUMN_TYPE AS ct, IS_NULLABLE AS n,
                COLUMN_DEFAULT AS d, EXTRA AS x, DATETIME_PRECISION AS p
           FROM information_schema.COLUMNS
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (${marks})
          ORDER BY TABLE_NAME, ORDINAL_POSITION`,
        tables,
      )
      const keys = await query(
        `SELECT TABLE_NAME AS t, COLUMN_NAME AS c FROM information_schema.KEY_COLUMN_USAGE
          WHERE TABLE_SCHEMA = DATABASE() AND CONSTRAINT_NAME = 'PRIMARY' AND TABLE_NAME IN (${marks})
          ORDER BY TABLE_NAME, ORDINAL_POSITION`,
        tables,
      )
      return tables.map((name): SqlTable => {
        const own = columns.filter((c) => c.t === name)
        if (own.length === 0) throw new Error(`[@withseam/sql] MySQL table "${name}" does not exist`)
        return {
          name,
          primaryKey: keys.filter((k) => k.t === name).map((k) => String(k.c)),
          columns: own.map((c): SqlColumn => {
            const extra = String(c.x ?? "").toLowerCase()
            const type = columnType(String(c.dt), String(c.ct).toLowerCase())
            return {
              name: String(c.c),
              type,
              nullable: c.n === "YES",
              generated:
                extra.includes("auto_increment") || extra.includes("generated") || c.d !== null,
              autoIncrement: extra.includes("auto_increment"),
              approximate: String(c.dt) === "float",
              ...(type === "instant" || type === "localDateTime"
                ? { precision: fractionalPrecision(Number(c.p ?? 0), rounding) }
                : {}),
            }
          }),
        }
      })
    },
    close: () => pool.end(),
  }
}
