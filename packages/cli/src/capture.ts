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
import type { CaptureFile, Row, StoreCapture, TableCapture } from "./model.js"

const MAX_ROWS = 100_000
const MAX_BYTES = 64 * 1024 * 1024

interface Capturable extends StoreAdapter {
  capture(options: CaptureOptions): Promise<SqlCapture>
}

const capturable = (store: StoreAdapter): store is Capturable =>
  typeof (store as Partial<Capturable>).capture === "function"

/** Column names that hold credentials. Their values are never stored. */
const SECRET_WORDS = new Set(["password", "passwd", "pass", "secret", "token", "salt", "credential", "credentials"])

function secretName(column: string): boolean {
  const words = column
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
  return words.some(
    (w, i) =>
      SECRET_WORDS.has(w) ||
      w === "apikey" ||
      (w === "key" && (words[i - 1] === "api" || words[i - 1] === "private")),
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
  const stores: Record<string, StoreCapture> = {}
  for (const storeName of Object.keys(sandbox.stores).sort()) {
    stores[storeName] = await captureStore(storeName, sandbox.stores[storeName]!, settings, key)
  }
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
  return { format: "seam-capture/1", name, createdAt: createdAt.toISOString(), stores }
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
    read = await adapter.capture({ maxRows: settings.maxRows ?? MAX_ROWS, select: selected })
  } catch (error) {
    return { status: "failed", reason: error instanceof Error ? error.message : String(error) }
  }
  const hmac = (value: Encoded) => ({
    $hmac: createHmac("sha256", key).update(canonical(value)).digest("hex"),
  })
  const tables = read.tables.map((table): TableCapture => {
    const redacted = table.fields
      .map((f) => f.name)
      .filter(
        (field) =>
          secretName(field) ||
          (settings.redact ?? []).some((p) => matches(p, [store, table.name, field])),
      )
    const digest = (settings.digest ?? []).some((p) => matches(p, [store, table.name]))
    const base = {
      name: table.name,
      status: table.status,
      reasons: table.reasons,
      fields: table.fields,
      primaryKey: table.primaryKey,
      uniqueKeys: table.uniqueKeys,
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
    let rows = table.rows.map((record): Row => {
      const row: Record<string, Encoded> = {}
      for (const [field, value] of Object.entries(record)) {
        const encoded = encode(value)
        row[field] = redacted.includes(field) ? hmac(encoded) : encoded
      }
      return row
    })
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
