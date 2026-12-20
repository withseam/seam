/**
 * The PostgreSQL dialect (pg). The pool's own type parsers return BIGINT,
 * NUMERIC, JSON and time types as text (no global parser is changed), and
 * every session runs in UTC with exact float output.
 */

import pg from "pg"
import { Instant, type SeamValue } from "@withseam/core"
import { assertIdentifier, networkUrl, type Dialect, type Row } from "./dialect.js"
import { catalogColumn, type CatalogTable } from "./capture.js"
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

interface PgColumnFacts {
  readonly name: string
  readonly udt: string
  /** pg_type.typtype: 'e' for an enum. */
  readonly kind: string | null
  readonly nullable: boolean
  readonly generated: boolean
  /** Fractional-second digits of a time column. */
  readonly precision: number | null
}

function pgColumn(c: PgColumnFacts): SqlColumn {
  // An enum's values are strings.
  const type = c.kind === "e" ? "string" : columnType(c.udt)
  return {
    name: c.name,
    type,
    nullable: c.nullable,
    generated: c.generated,
    approximate: c.udt === "float4",
    ...(type === "instant" || type === "localDateTime"
      ? { precision: fractionalPrecision(c.precision ?? 6, "round") }
      : {}),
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
          columns: own.map((c) =>
            pgColumn({
              name: String(c.c),
              udt: String(c.udt),
              kind: c.kind as string | null,
              nullable: c.n === "YES",
              generated: c.ident === "YES" || c.gen === "ALWAYS" || c.d !== null,
              precision: c.p === null ? null : Number(c.p),
            }),
          ),
        }
      })
    },
    async readOnly(read) {
      const client = await pool.connect()
      try {
        await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")
        return await read(async (sql, params) => (await client.query(sql, params as unknown[])).rows)
      } finally {
        await client.query("ROLLBACK").catch(() => undefined)
        client.release()
      }
    },
    async catalog(query) {
      // Exact name match: casting to regnamespace would fold the case of a quoted name.
      const [space] = (await query(
        "SELECT n.oid::int8::text AS oid, n.nspname AS name FROM pg_namespace n WHERE n.nspname = current_schema()",
        [],
      )) as { oid: string; name: string }[]
      if (!space) {
        throw new Error("[@withseam/sql] PostgreSQL: no schema on the search path exists, so there is nothing to capture")
      }
      // pg_catalog lists tables whatever the account may read; information_schema would hide them.
      // A partition is read through its parent when the parent is in this schema.
      const tables = (await query(
        `SELECT c.oid::int8::text AS oid, c.relname AS name, c.relkind AS kind,
                has_table_privilege(c.oid, 'SELECT') AS readable,
                c.relrowsecurity AND NOT (r.rolsuper OR r.rolbypassrls
                  OR (c.relowner = r.oid AND NOT c.relforcerowsecurity)) AS filtered
           FROM pg_class c, pg_roles r
          WHERE c.relnamespace = $1::int8::oid AND c.relkind IN ('r', 'p') AND r.rolname = current_user
            AND NOT EXISTS (SELECT 1 FROM pg_inherits i JOIN pg_class p ON p.oid = i.inhparent
                             WHERE i.inhrelid = c.oid AND c.relispartition AND p.relnamespace = c.relnamespace)`,
        [space.oid],
      )) as { oid: string; name: string; kind: "r" | "p"; readable: boolean; filtered: boolean }[]
      // Catalog names, not user input: any name is quoted exactly.
      const exact = (name: string) => `"${name.replaceAll('"', '""')}"`
      const qualified = (name: string) => `${exact(space.name)}.${exact(name)}`
      if (tables.length === 0) return { namespace: space.name, tables: [] }
      const oids = tables.map((t) => t.oid)
      const columns = await query(
        `SELECT a.attrelid::int8::text AS oid, a.attname AS name, t.typname AS udt, t.typtype AS kind,
                NOT a.attnotnull AS nullable,
                a.atthasdef OR a.attidentity <> '' OR a.attgenerated <> '' AS generated,
                a.atttypmod AS mod, format_type(a.atttypid, a.atttypmod) AS db
           FROM pg_attribute a JOIN pg_type t ON t.oid = a.atttypid
          WHERE a.attrelid = ANY($1::int8[]::oid[]) AND a.attnum > 0 AND NOT a.attisdropped
          ORDER BY a.attrelid, a.attnum`,
        [oids],
      )
      const constraints = (await query(
        `SELECT con.conrelid::int8::text AS oid, con.contype AS kind,
                ARRAY(SELECT a.attname FROM unnest(con.conkey) WITH ORDINALITY k(n, i)
                        JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.n
                       ORDER BY k.i)::text[] AS cols,
                ARRAY(SELECT a.attname FROM unnest(con.confkey) WITH ORDINALITY k(n, i)
                        JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.n
                       ORDER BY k.i)::text[] AS refs,
                rc.relname AS ref, rn.nspname AS refschema, rn.oid = $2::int8::oid AS local
           FROM pg_constraint con
           LEFT JOIN pg_class rc ON rc.oid = con.confrelid
           LEFT JOIN pg_namespace rn ON rn.oid = rc.relnamespace
          WHERE con.conrelid = ANY($1::int8[]::oid[]) AND con.contype IN ('p', 'u', 'f')
          ORDER BY con.conname`,
        [oids, space.oid],
      )) as {
        oid: string
        kind: "p" | "u" | "f"
        cols: string[]
        refs: string[]
        ref: string | null
        refschema: string | null
        local: boolean | null
      }[]
      const described = tables.map((t): CatalogTable => {
        const own = constraints.filter((c) => c.oid === t.oid)
        return {
          name: t.name,
          // ONLY keeps inheriting tables' rows out; a partitioned table's rows are its partitions'.
          source: t.kind === "r" ? `ONLY ${qualified(t.name)}` : qualified(t.name),
          readable: t.readable ? true : `the account has no SELECT privilege on "${t.name}"`,
          ...(t.filtered ? { incomplete: "row-level security may hide rows from this account" } : {}),
          columns: columns
            .filter((c) => c.oid === t.oid)
            .map((c) => {
              const mod = Number(c.mod)
              return catalogColumn(String(c.name), String(c.db), () =>
                pgColumn({
                  name: String(c.name),
                  udt: String(c.udt),
                  kind: c.kind as string,
                  nullable: c.nullable === true,
                  generated: c.generated === true,
                  precision: mod >= 0 ? mod : null,
                }),
              )
            }),
          primaryKey: own.find((c) => c.kind === "p")?.cols ?? [],
          uniqueKeys: own.filter((c) => c.kind === "u").map((c) => c.cols),
          foreignKeys: own
            .filter((c) => c.kind === "f")
            .map((c) => ({
              columns: c.cols,
              table: c.local ? c.ref! : `${c.refschema}.${c.ref}`,
              references: c.refs,
            })),
        }
      })
      return { namespace: space.name, tables: described }
    },
    close: () => pool.end(),
  }
}
