/**
 * The PostgreSQL dialect (pg). The pool's own type parsers return BIGINT,
 * NUMERIC, JSON and time types as text (no global parser is changed), and
 * every session runs in UTC with exact float output.
 */

import pg from "pg"
import { Instant, type SeamValue } from "@withseam/core"
import { assertIdentifier, networkUrl, type Dialect, type Row } from "./dialect.js"
import { fractionalPrecision, type SqlColumn, type SqlTable } from "./schema.js"
import { fromDriverValue, toDriverValue } from "./values.js"

export interface PostgresOptions {
  readonly connectionString: string
  readonly max?: number
}

// int8, numeric, timestamp, timestamptz, date, json, jsonb: keep the text.
const AS_TEXT = new Set([20, 1700, 1114, 1184, 1082, 114, 3802])

const formats = {
  // timestamptz text in a UTC session: "YYYY-MM-DD HH:MM:SS[.ffffff]+00".
  instant(text: string) {
    const iso = text.replace(" ", "T").replace(/([+-]\d{2})$/, "$1:00")
    return Instant.parse(iso)
  },
}

function columnType(udt: string): SqlColumn["type"] {
  switch (udt) {
    case "int2":
    case "int4":
    case "float4":
    case "float8":
      return "number"
    case "int8":
      return "bigint"
    case "numeric":
      return "decimal"
    case "text":
    case "varchar":
    case "bpchar":
    case "uuid":
    case "citext":
      return "string"
    case "bool":
      return "boolean"
    case "bytea":
      return "bytes"
    case "json":
    case "jsonb":
      return "json"
    case "timestamp":
      return "localDateTime"
    case "timestamptz":
      return "instant"
    case "date":
      return "localDate"
    default:
      throw new Error(`[@withseam/sql] PostgreSQL type "${udt}" is not supported yet`)
  }
}

export function postgresDialect(options: PostgresOptions): Dialect {
  const url = networkUrl(options.connectionString, ["postgres:", "postgresql:"])
  // pg gives URL query options priority over the authority; the connection
  // guard and the physical storage claim must describe the actual endpoint.
  if (["host", "hostaddr", "port"].some((name) => url.searchParams.has(name))) {
    throw new Error(
      "[@withseam/sql] PostgreSQL: put the host and port in the URL authority and remove endpoint overrides",
    )
  }
  const endpoint = url.host
  // Make the default part of the driver URL so PGPORT cannot change it later.
  url.port ||= "5432"
  const pool = new pg.Pool({
    connectionString: url.href,
    max: options.max ?? 4,
    // Startup options in the driver URL may override connection options.
    // The pool awaits this hook before giving the client to a query.
    async onConnect(client) {
      await client.query("SET TIME ZONE 'UTC'; SET extra_float_digits = 3")
    },
    types: {
      getTypeParser: ((oid: number, format?: "text" | "binary") =>
        AS_TEXT.has(oid)
          ? (text: string) => text
          : pg.types.getTypeParser(oid, format)) as typeof pg.types.getTypeParser,
    },
  })
  const quote = (identifier: string) => `"${assertIdentifier(identifier)}"`
  const query = async (sql: string, params: readonly unknown[]): Promise<Row[]> =>
    (await pool.query(sql, params as unknown[])).rows as Row[]

  return {
    name: "postgres",
    async target(tables = []) {
      const [{ name }] = (await query("SELECT current_database() AS name", [])) as [
        { name: string },
      ]
      const domain = JSON.stringify(["postgresql", url.host.toLowerCase(), name])
      const resolved = tables.length
        ? ((await query(
            "SELECT name, to_regclass(format('%I', name))::oid AS oid, current_schema() AS schema FROM unnest($1::text[]) AS names(name)",
            [tables],
          )) as { name: string; oid: number | null; schema: string | null }[])
        : []
      return {
        kind: "external",
        system: "postgresql",
        endpoint,
        names: [name],
        storage: resolved.map(({ name, oid, schema }) => ({
          domain,
          partition: oid === null ? JSON.stringify([schema, name]) : String(oid),
        })),
      }
    },
    quote,
    placeholder: (index) => `$${index}`,
    query,
    async insert(table, row) {
      const columns = Object.keys(row)
      const sql =
        columns.length === 0
          ? `INSERT INTO ${quote(table.name)} DEFAULT VALUES RETURNING *`
          : `INSERT INTO ${quote(table.name)} (${columns.map(quote).join(", ")}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING *`
      return (await query(sql, Object.values(row)))[0]!
    },
    toDriver(value: SeamValue, column) {
      if (column.type === "instant" && value instanceof Instant) return value.toString()
      return toDriverValue(value, column)
    },
    fromDriver: (raw, column) => fromDriverValue(raw, column, formats),
    async introspect(tables) {
      if (tables.length === 0) return []
      const columns = await query(
        `SELECT table_name AS t, column_name AS c, udt_name AS udt, is_nullable AS n, column_default AS d,
                is_identity AS ident, is_generated AS gen, datetime_precision AS p,
                -- The type's kind, found by schema and name: 'e' for an enum.
                (SELECT ty.typtype FROM pg_type ty JOIN pg_namespace ns ON ns.oid = ty.typnamespace
                  WHERE ns.nspname = udt_schema AND ty.typname = udt_name) AS kind
           FROM information_schema.columns
          WHERE table_schema = current_schema() AND table_name = ANY($1)
          ORDER BY table_name, ordinal_position`,
        [tables],
      )
      const keys = await query(
        `SELECT tc.table_name AS t, kcu.column_name AS c
           FROM information_schema.table_constraints tc
           JOIN information_schema.key_column_usage kcu
             ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
            AND tc.table_name = kcu.table_name
          WHERE tc.constraint_type = 'PRIMARY KEY' AND tc.table_schema = current_schema()
            AND tc.table_name = ANY($1)
          ORDER BY kcu.ordinal_position`,
        [tables],
      )
      return tables.map((name): SqlTable => {
        const own = columns.filter((c) => c.t === name)
        if (own.length === 0)
          throw new Error(`[@withseam/sql] PostgreSQL table "${name}" does not exist`)
        return {
          name,
          primaryKey: keys.filter((k) => k.t === name).map((k) => String(k.c)),
          columns: own.map((c): SqlColumn => {
            // An enum's values are strings.
            const type = c.kind === "e" ? "string" : columnType(String(c.udt))
            return {
              name: String(c.c),
              type,
              nullable: c.n === "YES",
              generated: c.ident === "YES" || c.gen === "ALWAYS" || c.d !== null,
              approximate: String(c.udt) === "float4",
              ...(type === "instant" || type === "localDateTime"
                ? { precision: fractionalPrecision(Number(c.p ?? 6), "round") }
                : {}),
            }
          }),
        }
      })
    },
    close: () => pool.end(),
  }
}
