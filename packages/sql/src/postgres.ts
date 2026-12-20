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
      const run = async (sql: string, params: readonly unknown[]): Promise<Row[]> =>
        (await client.query(sql, params as unknown[])).rows as Row[]
      try {
        const space = await captureSchema(run)
        const readable = async () =>
          (await run(
            `SELECT c.oid::int8::text AS oid, format('%I.%I', $2::text, c.relname) AS name FROM pg_class c
              WHERE c.relnamespace = $1::int8::oid AND c.relkind IN ('r', 'p')
                AND has_table_privilege(c.oid, 'SELECT') ORDER BY c.oid`,
            [space.oid, space.name],
          )) as { oid: string; name: string }[]
        const locked = await readable()
        await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")
        // Before the snapshot: a table rewritten by DDL after it would read as empty.
        if (locked.length) {
          await client.query(`LOCK TABLE ${locked.map((t) => t.name).join(", ")} IN ACCESS SHARE MODE`)
        }
        const result = await read(run)
        const seen = await readable()
        if (seen.map((t) => t.oid).join() !== locked.map((t) => t.oid).join()) {
          throw new Error(
            "[@withseam/sql] PostgreSQL: tables were created, dropped or granted while the capture started; run it again",
          )
        }
        return result
      } finally {
        await client.query("ROLLBACK").catch(() => undefined)
        client.release()
      }
    },
    async catalog(query) {
      const space = await captureSchema(query)
      // pg_catalog lists tables whatever the account may read; information_schema would hide them.
      // A partition is read through its ancestor when one is in this schema.
      const tables = (await query(
        `SELECT c.oid::int8::text AS oid, c.relname AS name, c.relkind AS kind,
                has_table_privilege(c.oid, 'SELECT') AS readable,
                c.relrowsecurity AND NOT (r.rolsuper OR r.rolbypassrls
                  OR (c.relowner = r.oid AND NOT c.relforcerowsecurity)) AS filtered
           FROM pg_class c, pg_roles r
          WHERE c.relnamespace = $1::int8::oid AND c.relkind IN ('r', 'p') AND r.rolname = current_user
            AND NOT (c.relispartition AND EXISTS (
              SELECT 1 FROM pg_partition_ancestors(c.oid) a JOIN pg_class p ON p.oid = a.relid
               WHERE a.relid <> c.oid AND p.relnamespace = c.relnamespace))`,
        [space.oid],
      )) as { oid: string; name: string; kind: "r" | "p"; readable: boolean; filtered: boolean }[]
      if (tables.length === 0) return { namespace: space.name, tables: [] }
      // Catalog names, not user input: any name is quoted exactly.
      const exact = (name: string) => `"${name.replaceAll('"', '""')}"`
      const qualified = (name: string) => `${exact(space.name)}.${exact(name)}`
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
      // A partitioned table owns its partitions' constraints: their rows are read through it.
      // A reference to a partition is a reference to its topmost ancestor in this schema.
      const constraints = (await query(
        `WITH owners AS (
           SELECT r.oid AS owner, r.oid AS rel FROM unnest($1::int8[]::oid[]) AS r(oid)
           UNION
           SELECT r.oid, p.relid FROM unnest($1::int8[]::oid[]) AS r(oid), pg_partition_tree(r.oid) p
         )
         SELECT o.owner::int8::text AS oid, o.owner = o.rel AS own, con.contype AS kind,
                ARRAY(SELECT a.attname FROM unnest(con.conkey) WITH ORDINALITY k(n, i)
                        JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.n
                       ORDER BY k.i)::text[] AS cols,
                ARRAY(SELECT a.attname FROM unnest(con.confkey) WITH ORDINALITY k(n, i)
                        JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.n
                       ORDER BY k.i)::text[] AS refs,
                rc.relname AS ref, rn.nspname AS refschema, rn.oid = $2::int8::oid AS local
           FROM owners o
           JOIN pg_constraint con ON con.conrelid = o.rel
           LEFT JOIN LATERAL (
             SELECT c.relname, c.relnamespace
               FROM (SELECT con.confrelid AS relid, 0::int8 AS n
                     UNION ALL
                     SELECT relid, n FROM pg_partition_ancestors(con.confrelid) WITH ORDINALITY x(relid, n)) a
               JOIN pg_class c ON c.oid = a.relid
              WHERE c.relnamespace = (SELECT relnamespace FROM pg_class WHERE oid = con.confrelid)
              ORDER BY a.n DESC LIMIT 1
           ) rc ON true
           LEFT JOIN pg_namespace rn ON rn.oid = rc.relnamespace
          WHERE con.contype IN ('p', 'f')
            -- Copies made for each partition of a referenced table; the original names the table.
            AND NOT EXISTS (SELECT FROM pg_constraint pc WHERE pc.oid = con.conparentid AND pc.conrelid = con.conrelid)
          ORDER BY con.conname`,
        [oids, space.oid],
      )) as {
        oid: string
        own: boolean
        kind: "p" | "f"
        cols: string[]
        refs: string[]
        ref: string | null
        refschema: string | null
        local: boolean | null
      }[]
      // Unique indexes, whether or not a constraint owns them, with those of
      // partitions not attached to one of the root's. Only a plain column list on
      // the table itself is kept as columns; the definition records the rest.
      const unique = (await query(
        `WITH owners AS (
           SELECT r.oid AS owner, r.oid AS rel FROM unnest($1::int8[]::oid[]) AS r(oid)
           UNION
           SELECT r.oid, p.relid FROM unnest($1::int8[]::oid[]) AS r(oid), pg_partition_tree(r.oid) p
         )
         SELECT o.owner::int8::text AS oid,
                pg_get_indexdef(i.indexrelid)
                  || CASE WHEN i.indimmediate THEN '' ELSE ' DEFERRABLE' END
                  || CASE WHEN c.condeferred THEN ' INITIALLY DEFERRED' ELSE '' END AS definition,
                CASE WHEN o.owner = o.rel AND i.indexprs IS NULL AND i.indpred IS NULL
                          AND i.indnatts = i.indnkeyatts AND NOT (0 = ANY(i.indkey::int2[]))
                          AND (to_jsonb(i) ->> 'indnullsnotdistinct') IS DISTINCT FROM 'true'
                     THEN ARRAY(SELECT a.attname FROM unnest(i.indkey::int2[]) WITH ORDINALITY k(n, o)
                                  JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.n
                                 ORDER BY k.o)::text[] END AS cols
           FROM owners o
           JOIN pg_index i ON i.indrelid = o.rel
           LEFT JOIN pg_constraint c
             ON c.conindid = i.indexrelid AND c.conrelid = i.indrelid AND c.contype IN ('p', 'u')
          WHERE i.indisunique AND (o.owner <> o.rel OR NOT i.indisprimary)
            -- An index attached to one higher in the same tree is recorded there.
            AND NOT EXISTS (
              SELECT FROM pg_inherits h JOIN pg_index parent ON parent.indexrelid = h.inhparent
                JOIN owners up ON up.owner = o.owner AND up.rel = parent.indrelid
               WHERE h.inhrelid = i.indexrelid)
          ORDER BY definition`,
        [oids],
      )) as { oid: string; definition: string; cols: string[] | null }[]
      const described = tables.map((t): CatalogTable => {
        const own = constraints.filter((c) => c.oid === t.oid)
        return {
          name: t.name,
          // ONLY keeps inheriting tables' rows out; a partitioned table's rows are its partitions'.
          source: t.kind === "r" ? `ONLY ${qualified(t.name)}` : qualified(t.name),
          rowSize: "octet_length(ROW(t.*)::text)",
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
          primaryKey: own.find((c) => c.kind === "p" && c.own)?.cols ?? [],
          uniqueKeys: unique
            .filter((u) => u.oid === t.oid)
            .map((u) => ({ columns: u.cols, definition: u.definition })),
          foreignKeys: [
            ...new Map(
              own
                .filter((c) => c.kind === "f")
                .map((c) => {
                  const fk = { columns: c.cols, schema: c.local ? null : c.refschema, table: c.ref!, references: c.refs }
                  return [JSON.stringify(fk), fk] as const
                }),
            ).values(),
          ],
        }
      })
      return { namespace: space.name, tables: described }
    },
    close: () => pool.end(),
  }
}

/**
 * The schema a capture reads: the first schema on the search path, which
 * must exist. Skipping a missing schema, as PostgreSQL does, would capture a
 * different schema than the one configured.
 */
async function captureSchema(
  query: (sql: string, params: readonly unknown[]) => Promise<Row[]>,
): Promise<{ oid: string; name: string }> {
  const [setting] = (await query(
    "SELECT current_setting('search_path') AS path, current_user AS who, current_schema() AS schema",
    [],
  )) as { path: string; who: string; schema: string | null }[]
  const find = async (name: string) =>
    ((await query("SELECT oid::int8::text AS oid, nspname AS name FROM pg_namespace WHERE nspname = $1", [
      name,
    ])) as { oid: string; name: string }[])[0]
  for (const [, quoted, plain] of setting!.path.matchAll(/\s*(?:"((?:[^"]|"")*)"|([^,]*?))\s*(?:,|$)/g)) {
    // PostgreSQL folds only ASCII letters in unquoted names.
    const token = quoted !== undefined ? quoted.replaceAll('""', '"') : plain!.replace(/[A-Z]+/g, (m) => m.toLowerCase())
    if (token === "") continue
    if (token === "$user") {
      const own = await find(setting!.who)
      if (!own) continue
      if (own.name === setting!.schema) return own
      throw new Error(`[@withseam/sql] PostgreSQL: the schema "${own.name}" on the search path cannot be used`)
    }
    const found = await find(token)
    if (!found || found.name !== setting!.schema) {
      throw new Error(
        `[@withseam/sql] PostgreSQL: the schema "${token}" on the search path does not exist or cannot be used`,
      )
    }
    return found
  }
  throw new Error("[@withseam/sql] PostgreSQL: no schema on the search path exists, so there is nothing to capture")
}
