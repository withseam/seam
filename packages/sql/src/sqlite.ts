/** SQLite through node:sqlite. Integers and text never pass through lossy driver conversions. */

import { lstatSync, realpathSync, statSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { DatabaseSync, type SQLInputValue } from "node:sqlite"
import { Bytes, type SeamValue } from "@withseam/core"
import { valueEquals } from "@withseam/core/adapter"
import { assertIdentifier, type Dialect, type Row } from "./dialect.js"
import type { SqlColumn, SqlTable } from "./schema.js"

export interface SqliteOptions {
  /** File path, or `:memory:` (the default). */
  readonly path?: string
}

export interface SqliteDialect extends Dialect {
  /** Share this connection with the application when using `:memory:`. */
  readonly database: DatabaseSync
}

interface ColumnInfo {
  readonly name: string
  readonly type: string
  readonly notnull: number
  readonly dflt_value: string | null
  readonly pk: number
  readonly hidden: number
}

const quote = (identifier: string) => `"${assertIdentifier(identifier)}"`
const tableName = (name: string) => `main.${quote(name)}`
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })

function storageType(type: string): SqlColumn["type"] {
  switch (type.toUpperCase()) {
    case "INT":
    case "INTEGER":
      return "bigint"
    case "REAL":
      return "number"
    case "TEXT":
      return "string"
    case "BLOB":
      return "bytes"
    default:
      throw new Error(`[@withseam/sql] SQLite column type "${type}" is not supported`)
  }
}

function ensureSupported(column: SqlColumn): void {
  if (!["bigint", "number", "string", "bytes"].includes(column.type)) {
    throw new Error(`[@withseam/sql] SQLite cannot map ${column.name} as ${column.type}`)
  }
}

function projection(columns: readonly SqlColumn[]): string {
  return columns
    .map((column) => {
      ensureSupported(column)
      const field = quote(column.name)
      if (column.type !== "string") return field
      // Node 22 truncates TEXT at NUL. Read bytes instead, without mistaking
      // a BLOB kept by a non-STRICT TEXT column for text.
      return `CASE typeof(${field}) WHEN 'text' THEN CAST(${field} AS BLOB) WHEN 'null' THEN NULL ELSE 0 END AS ${field}`
    })
    .join(", ")
}

function fromDriver(raw: unknown, column: SqlColumn): SeamValue {
  ensureSupported(column)
  if (raw === null && column.nullable) return null
  const fail = () =>
    new Error(`[@withseam/sql] SQLite ${column.name} cannot be read losslessly as ${column.type}`)
  switch (column.type) {
    case "bigint":
      if (typeof raw === "bigint") return raw
      break
    case "number":
      if (typeof raw === "number" && Number.isFinite(raw)) return raw
      // A hand-written schema may opt into safe JavaScript integers.
      if (typeof raw === "bigint" && Number.isSafeInteger(Number(raw))) return Number(raw)
      break
    case "bytes":
      if (raw instanceof Uint8Array) return new Bytes(raw)
      break
    case "string":
      if (raw instanceof Uint8Array) {
        try {
          return utf8.decode(raw)
        } catch {
          throw fail()
        }
      }
  }
  throw fail()
}

function toDriver(value: SeamValue, column: SqlColumn): SQLInputValue {
  ensureSupported(column)
  if (value === null && column.nullable) return null
  if (column.type === "bigint" && typeof value === "bigint") return value
  if (column.type === "number" && typeof value === "number" && Number.isFinite(value)) return value
  if (column.type === "string" && typeof value === "string" && !/[\uD800-\uDFFF]/u.test(value))
    return value
  if (column.type === "bytes" && value instanceof Bytes) return value.toUint8Array()
  throw new Error(`[@withseam/sql] SQLite ${column.name} cannot be written losslessly as ${column.type}`)
}

export function sqliteDialect(options: SqliteOptions = {}): SqliteDialect {
  const path = options.path ?? ":memory:"
  if (path === "") throw new Error("[@withseam/sql] give SQLite a file path or use :memory:")
  const file = path === ":memory:" ? path : sqliteFile(path)
  const inMemory = {}
  let opened: DatabaseSync | undefined
  let closed = false
  const open = () => {
    if (closed) throw new Error("[@withseam/sql] SQLite connection is closed")
    if (!opened) {
      // An empty verification may have cached the guard without opening the file.
      if (file !== ":memory:" && sqliteFile(file) !== file)
        throw new Error("[@withseam/sql] SQLite target path changed before opening")
      opened = new DatabaseSync(file, { enableForeignKeyConstraints: true })
    }
    return opened
  }
  const exactRows = (sql: string, params: readonly unknown[]): Row[] => {
    const statement = open().prepare(sql)
    statement.setReadBigInts(true)
    return statement.all(...(params as SQLInputValue[]))
  }
  const requireUtf8 = () => {
    if (open().prepare("PRAGMA main.encoding").get()?.encoding !== "UTF-8") {
      throw new Error("[@withseam/sql] SQLite requires a UTF-8 database")
    }
  }
  const select = (table: SqlTable) => {
    requireUtf8()
    return `SELECT ${projection(table.columns)} FROM ${tableName(table.name)}`
  }

  return {
    name: "sqlite",
    get database() {
      return open()
    },
    quote,
    placeholder: () => "?",
    query: async (sql, params) => exactRows(sql, params),
    select,
    toDriver,
    fromDriver,
    async insert(table, row) {
      const database = open()
      const read = select(table)
      const keys = table.primaryKey.map((name) =>
        table.columns.find((field) => field.name === name)!,
      )
      const names = Object.keys(row)
      const values = names.length
        ? `(${names.map(quote).join(", ")}) VALUES (${names.map(() => "?").join(", ")})`
        : "DEFAULT VALUES"
      const write = `INSERT OR ABORT INTO ${tableName(table.name)} ${values} RETURNING ${projection(keys)}`

      // RETURNING sees the row before AFTER triggers. Read the final row at its
      // returned key while holding the write transaction, and roll back if it moved.
      database.exec("SAVEPOINT seam_sqlite_insert")
      try {
        const [inserted] = exactRows(write, Object.values(row))
        if (!inserted) throw new Error(`[@withseam/sql] SQLite did not insert a row into ${table.name}`)
        const where = keys.map((column) => `${quote(column.name)} = ?`).join(" AND ")
        const key = keys.map((column) => fromDriver(inserted[column.name], column))
        const matches = exactRows(
          `${read} WHERE ${where}`,
          keys.map((column, index) => toDriver(key[index]!, column)),
        )
        const [stored] = matches
        if (
          !stored ||
          matches.length !== 1 ||
          keys.some(
            (column, index) => !valueEquals(fromDriver(stored[column.name], column), key[index]!),
          )
        ) {
          throw new Error(
            `[@withseam/sql] the row written to ${table.name} cannot be read back by its key`,
          )
        }
        for (const column of table.columns) fromDriver(stored[column.name], column)
        database.exec("RELEASE seam_sqlite_insert")
        return stored
      } catch (error) {
        try {
          database.exec("ROLLBACK TO seam_sqlite_insert; RELEASE seam_sqlite_insert")
        } catch (rollbackError) {
          throw new AggregateError(
            [error, rollbackError],
            `[@withseam/sql] SQLite could not roll back ${table.name}`,
          )
        }
        throw error
      }
    },
    async introspect(tables) {
      requireUtf8()
      const database = open()
      const tableInfo = database.prepare(
        "SELECT type, wr FROM pragma_table_list WHERE schema = 'main' AND name = ?",
      )
      const columns = database.prepare("SELECT * FROM pragma_table_xinfo(?, 'main') ORDER BY cid")
      const keyIndex = database.prepare(
        "SELECT 1 FROM pragma_index_list(?, 'main') WHERE origin = 'pk'",
      )
      return tables.map((name) => {
        assertIdentifier(name)
        const table = tableInfo.get(name)
        if (table?.type !== "table")
          throw new Error(`[@withseam/sql] SQLite ${name} is not a main database table`)
        const own = columns.all(name) as unknown as ColumnInfo[]
        const keys = own.filter((column) => column.pk > 0).sort((a, b) => a.pk - b.pk)
        const rowid =
          table.wr === 0 &&
          keys.length === 1 &&
          keys[0]!.type.toUpperCase() === "INTEGER" &&
          !keyIndex.get(name)
            ? keys[0]!.name
            : undefined
        if (keys.some((column) => !column.notnull && column.name !== rowid)) {
          throw new Error(
            `[@withseam/sql] SQLite ${name} has a nullable primary key; declare NOT NULL on each key column`,
          )
        }
        return {
          name,
          primaryKey: keys.map((column) => column.name),
          columns: own.map((column) => ({
            name: assertIdentifier(column.name),
            type: storageType(column.type),
            nullable: !column.notnull && column.name !== rowid,
            generated:
              column.name === rowid ||
              column.dflt_value !== null ||
              column.hidden === 2 ||
              column.hidden === 3,
          })),
        }
      })
    },
    async target(tables = []) {
      if (path === ":memory:") {
        return {
          kind: "memory",
          storage: tables.map((table) => ({ domain: inMemory, partition: table.toLowerCase() })),
        }
      }
      // A guard must be able to refuse a new file before SQLite opens it.
      const actual = opened
        ? opened.prepare("SELECT file FROM pragma_database_list WHERE name = 'main'").get()?.file
        : sqliteFile(file)
      if (typeof actual !== "string" || !actual) {
        throw new Error("[@withseam/sql] SQLite could not identify the database file")
      }
      const stat = statSync(actual, { bigint: true, throwIfNoEntry: false })
      // The resolved path covers files that setup will create. Device and inode
      // also identify existing files opened through different hard links.
      const domains = [JSON.stringify(["sqlite", actual])]
      if (stat) domains.push(JSON.stringify(["sqlite", stat.dev.toString(), stat.ino.toString()]))
      return {
        kind: "external",
        system: "sqlite",
        endpoint: actual,
        names: [basename(actual)],
        storage: domains.flatMap((domain) =>
          tables.map((table) => ({ domain, partition: table.toLowerCase() })),
        ),
      }
    },
    async close() {
      if (!closed) opened?.close()
      closed = true
    },
  }
}

function sqliteFile(path: string): string {
  const absolute = resolve(path)
  // Requiring realpath for existing links also rejects a dangling link.
  if (lstatSync(absolute, { throwIfNoEntry: false })) return realpathSync(absolute)
  return join(realpathSync(dirname(absolute)), basename(absolute))
}
