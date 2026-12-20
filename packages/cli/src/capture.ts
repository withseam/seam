/**
 * `seam capture`: one read of every configured store, written locally.
 * The connection guard (ADR 0017) runs before any read, and every store,
 * table and reason that is not complete is recorded, never dropped.
 */

import { createHmac } from "node:crypto"
import { createSandbox, createSeam, defineManifest, type StoreAdapter } from "@withseam/core"
import type { CaptureOptions, SqlCapture } from "@withseam/sql"
import { canonical, encode, type Encoded } from "./codec.js"
import { matches, type CaptureSettings, type LoadedConfig } from "./config.js"
import { keyId } from "./storage.js"
import type { CaptureFile, Row, StoreCapture, TableCapture } from "./model.js"

const MAX_ROWS = 100_000
const MAX_BYTES = 64 * 1024 * 1024

interface Capturable extends StoreAdapter {
  capture(options: CaptureOptions): Promise<SqlCapture>
}

const capturable = (store: StoreAdapter): store is Capturable =>
  typeof (store as Partial<Capturable>).capture === "function"

/**
 * Column names that suggest credentials. Their values are never stored. The
 * match is deliberately broad: a needless digest costs less than a leak.
 */
const SECRET_PARTS = ["password", "passwd", "passphrase", "pwd", "secret", "token", "salt", "credential", "apikey", "privatekey", "accesskey", "signingkey"]

export function secretName(column: string): boolean {
  const lower = column.toLowerCase()
  const joined = lower.replace(/[^a-z0-9]/g, "")
  return (
    SECRET_PARTS.some((part) => joined.includes(part)) ||
    lower.split(/[^a-z0-9]+/).includes("pass")
  )
}

export async function capture(
  name: string,
  config: LoadedConfig,
  key: Buffer,
  createdAt: Date,
): Promise<CaptureFile> {
  const sandbox = createSandbox(config.sandbox)
  // Verifying an empty manifest runs the sandbox's connection guard and reads nothing else.
  await createSeam({ sandbox }).verify(defineManifest("seam capture", () => ({})))
  const settings = config.capture
  for (const store of settings.stores ?? []) {
    if (!Object.hasOwn(sandbox.stores, store)) {
      throw new Error(`[seam] capture.stores names "${store}", which is not a configured store`)
    }
  }
  const entries: [string, StoreCapture][] = []
  for (const storeName of Object.keys(sandbox.stores).sort()) {
    entries.push([storeName, await captureStore(storeName, sandbox.stores[storeName]!, settings, key)])
  }
  // fromEntries defines every name as data, "__proto__" included.
  const stores: Record<string, StoreCapture> = Object.fromEntries(entries)
  // A misspelled pattern would silently keep values that were meant to be hidden.
  const tables = Object.entries(stores).flatMap(([store, s]) =>
    s.status === "captured" ? s.tables.map((t) => ({ store, t })) : [],
  )
  for (const pattern of settings.redact ?? []) {
    if (!tables.some(({ store, t }) => t.fields.some((f) => matches(pattern, [store, t.name, f.name])))) {
      throw new Error(`[seam] capture.redact ${String(pattern)} matches no column of any captured table; nothing was saved`)
    }
  }
  for (const pattern of settings.digest ?? []) {
    if (!tables.some(({ store, t }) => matches(pattern, [store, t.name]))) {
      throw new Error(`[seam] capture.digest ${String(pattern)} matches no captured table; nothing was saved`)
    }
  }
  return { format: "seam-capture/1", name, createdAt: createdAt.toISOString(), keyId: keyId(key), stores }
}

async function captureStore(
  store: string,
  adapter: StoreAdapter,
  settings: CaptureSettings,
  key: Buffer,
): Promise<StoreCapture> {
  if (settings.stores && !settings.stores.includes(store)) {
    return { status: "excluded", reason: "not listed in capture.stores" }
  }
  if (!capturable(adapter)) {
    return { status: "unsupported", reason: "this store type cannot be captured yet" }
  }
  const selected = (table: string) =>
    (!settings.include || settings.include.some((p) => matches(p, [store, table]))) &&
    !(settings.exclude ?? []).some((p) => matches(p, [store, table]))
  let read: SqlCapture
  try {
    read = await adapter.capture({
      maxRows: settings.maxRows ?? MAX_ROWS,
      maxBytes: settings.maxBytes ?? MAX_BYTES,
      select: selected,
    })
  } catch (error) {
    return { status: "failed", reason: error instanceof Error ? error.message : String(error) }
  }
  const hmac = (value: Encoded) => ({
    $hmac: createHmac("sha256", key).update(canonical(value)).digest("hex"),
  })
  const redactions = new Map(
    read.tables.map((table) => [
      table.name,
      new Set(
        table.fields
          .map((f) => f.name)
          .filter(
            (field) =>
              secretName(field) || (settings.redact ?? []).some((p) => matches(p, [store, table.name, field])),
          ),
      ),
    ]),
  )
  // A column that refers to a redacted column holds the same value, so it is redacted too.
  // Outside the captured namespace only the referenced column's name is known.
  for (let changed = true; changed; ) {
    changed = false
    for (const table of read.tables) {
      const own = redactions.get(table.name)!
      for (const fk of table.foreignKeys) {
        const target = fk.schema === null ? redactions.get(fk.table) : undefined
        fk.columns.forEach((column, i) => {
          const reference = fk.references[i]!
          // A table that was not captured is judged by the referenced column's name.
          const secret = target ? target.has(reference) : secretName(reference)
          if (secret && !own.has(column)) {
            own.add(column)
            changed = true
          }
        })
      }
    }
  }
  const tables = read.tables.map((table): TableCapture => {
    const redacted = table.fields.map((f) => f.name).filter((f) => redactions.get(table.name)!.has(f))
    const digest = (settings.digest ?? []).some((p) => matches(p, [store, table.name]))
    const base = {
      name: table.name,
      status: table.status,
      reasons: table.reasons,
      fields: table.fields,
      primaryKey: table.primaryKey,
      uniqueKeys: table.uniqueKeys.map((u) => ({
        columns: u.columns,
        definition: createHmac("sha256", key).update(u.definition).digest("hex"),
      })),
      foreignKeys: table.foreignKeys,
      redacted,
      digest,
    }
    if (!table.rows) return base
    if (digest && table.fields.some((f) => f.name === "$row")) {
      return {
        ...base,
        status: "partial",
        reasons: ['a column named "$row" cannot be kept beside the row digest; no rows are kept', ...table.reasons],
      }
    }
    let rows = table.rows.map(
      (record): Row =>
        Object.fromEntries(
          Object.entries(record).map(([field, value]) => {
            const encoded = encode(value)
            // NULL stays NULL: it reveals nothing, and two NULLs are not the same value.
            return [field, redacted.includes(field) && encoded !== null ? hmac(encoded) : encoded]
          }),
        ),
    )
    if (digest) {
      rows = rows.map((row) => ({
        ...Object.fromEntries(table.primaryKey.map((k) => [k, row[k]!])),
        $row: hmac(row),
      }))
    }
    // Sorted by canonical text, so identical data always gives an identical file.
    const texts = rows.map((row) => [canonical(row), row] as const)
    texts.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    rows = texts.map(([, row]) => row)
    const bytes = texts.reduce((sum, [text]) => sum + Buffer.byteLength(text), 0)
    const maxBytes = settings.maxBytes ?? MAX_BYTES
    if (bytes > maxBytes) {
      return {
        ...base,
        status: "partial",
        reasons: [`more than ${maxBytes} bytes (the byte limit); no rows are kept`, ...table.reasons],
      }
    }
    return { ...base, rows }
  })
  return {
    status: "captured",
    system: read.system,
    endpoint: read.endpoint,
    names: read.names,
    namespace: read.namespace,
    consistency: read.consistency,
    startedAt: read.startedAt.toString(),
    endedAt: read.endedAt.toString(),
    tables,
  }
}

/** Whether everything that was not excluded on purpose was read completely. */
export function complete(file: CaptureFile): boolean {
  return Object.values(file.stores).every(
    (s) =>
      s.status === "excluded" ||
      (s.status === "captured" &&
        s.tables.every((t) => t.status === "complete" || t.status === "excluded")),
  )
}
