/**
 * The MySQL dialect (mysql2). The pool returns BIGINT, DECIMAL and time
 * types as text, and every connection runs in UTC, so values round-trip
 * without loss.
 */

import mysql from "mysql2/promise"
import { Instant, type SeamValue, type TimePrecision } from "@withseam/core"
import { assertIdentifier, networkUrl, type Dialect, type Row } from "./dialect.js"
import { catalogColumn, type CatalogTable, type Query } from "./capture.js"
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

const COLUMNS = `SELECT TABLE_NAME AS t, COLUMN_NAME AS c, DATA_TYPE AS dt, COLUMN_TYPE AS ct, IS_NULLABLE AS n,
         COLUMN_DEFAULT AS d, EXTRA AS x, DATETIME_PRECISION AS p
    FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = DATABASE()`

/** Written fractions round (unless TIME_TRUNCATE_FRACTIONAL), but values from the server clock are truncated: a stored value may be either. */
async function roundingOf(query: Query): Promise<TimePrecision["mode"]> {
  const [mode] = (await query("SELECT @@SESSION.sql_mode AS mode", [])) as [{ mode: string }]
  return mode!.mode.includes("TIME_TRUNCATE_FRACTIONAL") ? "truncate" : "either"
}

function mysqlColumn(c: Row, rounding: TimePrecision["mode"]): SqlColumn {
  const extra = String(c.x ?? "").toLowerCase()
  const type = columnType(String(c.dt), String(c.ct).toLowerCase())
  return {
    name: String(c.c),
    type,
    nullable: c.n === "YES",
    generated: extra.includes("auto_increment") || extra.includes("generated") || c.d !== null,
    autoIncrement: extra.includes("auto_increment"),
    approximate: String(c.dt) === "float",
    ...(type === "instant" || type === "localDateTime"
      ? { precision: fractionalPrecision(Number(c.p ?? 0), rounding) }
      : {}),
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
      const rounding = await roundingOf(query)
      const marks = tables.map(() => "?").join(", ")
      const columns = await query(
        `${COLUMNS} AND TABLE_NAME IN (${marks}) ORDER BY TABLE_NAME, ORDINAL_POSITION`,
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
          columns: own.map((c) => mysqlColumn(c, rounding)),
        }
      })
    },
    async readOnly(read) {
      const connection = await pool.getConnection()
      try {
        // A session row cap would silently shorten catalog reads as well as table reads.
        await connection.query("SET SESSION sql_select_limit = 18446744073709551615")
        await connection.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
        await connection.query("START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY")
        return await read(async (sql, params) => {
          const [rows] = await connection.query(sql, params as unknown[])
          return rows as Row[]
        })
      } finally {
        await connection.query("ROLLBACK").catch(() => undefined)
        connection.release()
      }
    },
    async catalog(query) {
      // information_schema lists only the tables the account has some privilege on.
      // Only a schema-wide SELECT shows that the list is the whole inventory.
      const [grant] = (await query(
        `WITH account AS (
           SELECT CONCAT('''', LEFT(u, LENGTH(u) - LENGTH(SUBSTRING_INDEX(u, '@', -1)) - 1),
                         '''@''', SUBSTRING_INDEX(u, '@', -1), '''') AS who
             FROM (SELECT CURRENT_USER() AS u) AS me)
         SELECT DATABASE() AS db,
                (@@partial_revokes = 0
                  AND EXISTS(SELECT 1 FROM information_schema.USER_PRIVILEGES, account
                              WHERE GRANTEE = account.who AND PRIVILEGE_TYPE = 'SELECT'))
             OR EXISTS(SELECT 1 FROM information_schema.SCHEMA_PRIVILEGES, account
                        WHERE GRANTEE = account.who AND PRIVILEGE_TYPE = 'SELECT'
                          AND IF(@@partial_revokes,
                                 CAST(DATABASE() AS BINARY) = CAST(TABLE_SCHEMA AS BINARY),
                                 CAST(DATABASE() AS BINARY) LIKE CAST(TABLE_SCHEMA AS BINARY))) AS ok`,
        [],
      )) as [{ db: string | null; ok: number | string }]
      if (grant!.db === null) throw new Error("[@withseam/sql] MySQL: no database is selected")
      if (Number(grant!.ok) !== 1) {
        throw new Error(
          `[@withseam/sql] MySQL: cannot show that every table of "${grant!.db}" is visible. ` +
            `Capture needs SELECT on \`${grant!.db}\`.* (or globally, without partial revokes) granted directly to the account; ` +
            "privileges granted through roles are not recognised",
        )
      }
      const rounding = await roundingOf(query)
      const tables = (await query(
        `SELECT TABLE_NAME AS name, ENGINE AS engine FROM information_schema.TABLES
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE'`,
        [],
      )) as { name: string; engine: string | null }[]
      const columns = await query(`${COLUMNS} ORDER BY TABLE_NAME, ORDINAL_POSITION`, [])
      const keys = (await query(
        `SELECT k.TABLE_NAME AS t, k.CONSTRAINT_NAME AS n, tc.CONSTRAINT_TYPE AS kind, k.COLUMN_NAME AS c,
                k.REFERENCED_TABLE_SCHEMA AS rs, k.REFERENCED_TABLE_NAME AS rt,
                k.REFERENCED_COLUMN_NAME AS rc, k.REFERENCED_TABLE_SCHEMA = DATABASE() AS local
           FROM information_schema.KEY_COLUMN_USAGE k
           JOIN information_schema.TABLE_CONSTRAINTS tc
             ON tc.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND tc.TABLE_NAME = k.TABLE_NAME
            AND tc.CONSTRAINT_NAME = k.CONSTRAINT_NAME
          WHERE k.TABLE_SCHEMA = DATABASE()
            AND tc.CONSTRAINT_TYPE IN ('PRIMARY KEY', 'FOREIGN KEY')
            -- A unique key and a foreign key may share a name.
            AND (tc.CONSTRAINT_TYPE = 'FOREIGN KEY') = (k.REFERENCED_TABLE_NAME IS NOT NULL)
          ORDER BY k.TABLE_NAME, k.CONSTRAINT_NAME, k.ORDINAL_POSITION`,
        [],
      )) as { t: string; n: string; kind: string; c: string; rs: string; rt: string; rc: string; local: number }[]
      const unique = (await query(
        `SELECT TABLE_NAME AS t, INDEX_NAME AS n, COLUMN_NAME AS c, SUB_PART AS sub, EXPRESSION AS e,
                COLLATION AS o
           FROM information_schema.STATISTICS
          WHERE TABLE_SCHEMA = DATABASE() AND NON_UNIQUE = 0 AND INDEX_NAME <> 'PRIMARY'
          ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX`,
        [],
      )) as { t: string; n: string; c: string | null; sub: number | null; e: string | null; o: string | null }[]
      const exact = (name: string) => `\`${name.replaceAll("`", "``")}\``
      const described = tables.map((t): CatalogTable => {
        const own = keys.filter((k) => k.t === t.name)
        const groups = (kind: string) => {
          const byName = new Map<string, typeof own>()
          for (const k of own.filter((k) => k.kind === kind)) {
            byName.set(k.n, [...(byName.get(k.n) ?? []), k])
          }
          return [...byName.values()]
        }
        const transactional = t.engine === null || t.engine.toLowerCase() === "innodb"
        return {
          name: t.name,
          source: `${exact(grant!.db!)}.${exact(t.name)}`,
          rowSize: [
            "0",
            ...columns.filter((c) => c.t === t.name).map((c) => `COALESCE(LENGTH(t.${exact(String(c.c))}), 0)`),
          ].join(" + "),
          readable: true,
          ...(transactional
            ? {}
            : { incomplete: `the ${t.engine} engine is not read in the consistent snapshot` }),
          columns: columns
            .filter((c) => c.t === t.name)
            .map((c) => catalogColumn(String(c.c), String(c.ct), () => mysqlColumn(c, rounding))),
          primaryKey: (groups("PRIMARY KEY")[0] ?? []).map((k) => k.c),
          uniqueKeys: [
            ...unique
              .filter((u) => u.t === t.name)
              .reduce((m, u) => m.set(u.n, [...(m.get(u.n) ?? []), u]), new Map<string, typeof unique>())
              .entries(),
          ].map(([index, parts]) => ({
            columns: parts.every((p) => p.c !== null && p.sub === null && p.e === null)
              ? parts.map((p) => p.c!)
              : null,
            definition: JSON.stringify({
              index,
              parts: parts.map((p) => [p.c, p.sub === null ? null : Number(p.sub), p.e, p.o]),
            }),
          })),
          foreignKeys: groups("FOREIGN KEY").map((g) => ({
            columns: g.map((k) => k.c),
            schema: Number(g[0]!.local) === 1 ? null : g[0]!.rs,
            table: g[0]!.rt,
            references: g.map((k) => k.rc),
          })),
        }
      })
      return { namespace: grant!.db!, tables: described }
    },
    close: () => pool.end(),
  }
}
