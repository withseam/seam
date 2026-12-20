/**
 * `seam diff`: the net changes between two captures. Endpoints only: no
 * transient changes, order or cause. Anything that was not read or compared
 * completely makes the result uncertain; it is never reported as "no change".
 */

import { canonical, type Encoded } from "./codec.js"
import type { CaptureFile, Row, StoreCapture, TableCapture } from "./model.js"

/** `unknown`: the referenced row could not be found or compared with certainty. */
export type RelatedState = "unchanged" | "inserted" | "updated" | "deleted" | "unknown"

export interface Related {
  readonly via: readonly string[]
  readonly table: string
  readonly key: Row
  readonly state: RelatedState
  readonly row?: Row
}

export interface Inserted {
  readonly key: Row | null
  readonly row: Row
  readonly related: readonly Related[]
}

export interface Updated {
  readonly key: Row
  readonly changed: readonly { field: string; before: Encoded; after: Encoded }[]
  readonly unchanged: Row
  readonly related: readonly Related[]
}

export interface TableDiff {
  readonly name: string
  /** False when the table could not be compared completely; changes shown are then a lower bound. */
  readonly certain: boolean
  readonly excluded: boolean
  readonly notes: readonly string[]
  readonly inserted: readonly Inserted[]
  readonly updated: readonly Updated[]
  readonly deleted: readonly Inserted[]
  /** Rows present and equal on both sides, or null when not compared. */
  readonly unchanged: number | null
}

export interface StoreDiff {
  readonly name: string
  readonly certain: boolean
  readonly excluded: boolean
  readonly notes: readonly string[]
  readonly from?: { readonly startedAt: string; readonly endedAt: string }
  readonly to?: { readonly startedAt: string; readonly endedAt: string }
  readonly tables: readonly TableDiff[]
}

export interface Diff {
  readonly format: "seam-diff/1"
  readonly from: string
  readonly to: string
  readonly certain: boolean
  readonly stores: readonly StoreDiff[]
}

type Captured = Extract<StoreCapture, { status: "captured" }>

export function diff(from: CaptureFile, to: CaptureFile): Diff {
  const names = [...new Set([...Object.keys(from.stores), ...Object.keys(to.stores)])].sort()
  const stores = names.map((name) =>
    diffStore(name, own(from.stores, name), own(to.stores, name), from, to),
  )
  return {
    format: "seam-diff/1",
    from: from.name,
    to: to.name,
    certain: stores.every((s) => s.certain),
    stores,
  }
}

const own = <T>(record: { readonly [key: string]: T }, key: string): T | undefined =>
  Object.hasOwn(record, key) ? record[key] : undefined

function diffStore(
  name: string,
  a: StoreCapture | undefined,
  b: StoreCapture | undefined,
  from: CaptureFile,
  to: CaptureFile,
): StoreDiff {
  const notes: string[] = []
  const side = (label: string, s: StoreCapture | undefined) => {
    if (!s) notes.push(`not configured when "${label}" was captured`)
    else if (s.status !== "captured") notes.push(`${s.status} in "${label}": ${s.reason}`)
  }
  side(from.name, a)
  side(to.name, b)
  if (a?.status !== "captured" || b?.status !== "captured") {
    const excluded = a?.status === "excluded" && b?.status === "excluded"
    return { name, certain: excluded, excluded, notes, tables: [] }
  }
  const identity = (s: Captured) => `${s.system} ${s.endpoint} ${s.names.join(", ")} (${s.namespace})`
  if (identity(a) !== identity(b)) {
    notes.push(`different targets, rows are not compared: ${identity(a)} and ${identity(b)}`)
  }
  if (from.keyId !== to.keyId) {
    notes.push("captured with different redaction keys (.seam/key), rows are not compared")
  }
  const times = {
    from: { startedAt: a.startedAt, endedAt: a.endedAt },
    to: { startedAt: b.startedAt, endedAt: b.endedAt },
  }
  if (notes.length) return { name, certain: false, excluded: false, notes, ...times, tables: [] }
  const tableNames = [...new Set([...a.tables, ...b.tables].map((t) => t.name))].sort()
  const tables = tableNames.map((t) =>
    diffTable(
      t,
      a.tables.find((x) => x.name === t),
      b.tables.find((x) => x.name === t),
    ),
  )
  return { name, certain: tables.every((t) => t.certain), excluded: false, notes, ...times, tables }
}

const keyOf = (row: Row, fields: readonly string[]): Row =>
  Object.fromEntries(fields.map((f) => [f, own(row, f) ?? null]))

const describe = (t: TableCapture) =>
  `${t.status}${t.reasons.length ? ` (${t.reasons.join("; ")})` : ""}`

/** Every schema fact a capture records, so that any change to it is noticed. */
function schemaNotes(a: TableCapture, b: TableCapture): string[] {
  const notes: string[] = []
  const fields = (t: TableCapture) =>
    new Map(t.fields.map((f) => [f.name, canonical([f.type, f.dbType, f.nullable, f.generated])]))
  const fa = fields(a)
  const fb = fields(b)
  const added = [...fb.keys()].filter((f) => !fa.has(f))
  const removed = [...fa.keys()].filter((f) => !fb.has(f))
  const altered = [...fa.keys()].filter((f) => fb.has(f) && fa.get(f) !== fb.get(f))
  if (added.length) notes.push(`columns added: ${added.join(", ")}`)
  if (removed.length) notes.push(`columns removed: ${removed.join(", ")}`)
  if (altered.length) notes.push(`columns changed: ${altered.join(", ")}`)
  if (canonical(a.primaryKey) !== canonical(b.primaryKey)) notes.push("primary key changed")
  const set = (lists: readonly Encoded[]) => canonical(lists.map((l) => canonical(l)).sort())
  if (set(a.uniqueKeys) !== set(b.uniqueKeys)) notes.push("unique keys changed")
  if (set(a.foreignKeys as unknown as Encoded[]) !== set(b.foreignKeys as unknown as Encoded[])) {
    notes.push("foreign keys changed")
  }
  return notes
}

function diffTable(name: string, before: TableCapture | undefined, after: TableCapture | undefined): TableDiff {
  const empty = { inserted: [], updated: [], deleted: [], unchanged: null }
  if (!before || !after) {
    const only = (before ?? after)!
    const notes = [before ? "dropped" : "created"]
    if (only.status === "excluded") return { name, certain: true, excluded: true, notes, ...empty }
    if (only.status !== "complete") notes.push(describe(only))
    if (!only.rows) return { name, certain: false, excluded: false, notes, ...empty }
    const rows = only.rows.map((row) => ({
      key: only.primaryKey.length ? keyOf(row, only.primaryKey) : null,
      row,
      related: [],
    }))
    return {
      name,
      certain: only.status === "complete",
      excluded: false,
      notes,
      ...empty,
      unchanged: 0,
      ...(before ? { deleted: rows } : { inserted: rows }),
    }
  }
  if (before.status === "excluded" && after.status === "excluded") {
    return { name, certain: true, excluded: true, notes: [], ...empty }
  }
  const notes: string[] = []
  if (before.status !== "complete") notes.push(`before: ${describe(before)}`)
  if (after.status !== "complete") notes.push(`after: ${describe(after)}`)
  notes.push(...schemaNotes(before, after))
  if (before.digest !== after.digest || canonical(before.redacted) !== canonical(after.redacted)) {
    notes.push("captured with different redaction or digest settings; rows are not compared")
    return { name, certain: false, excluded: false, notes, ...empty }
  }
  if (!before.rows || !after.rows) return { name, certain: false, excluded: false, notes, ...empty }
  let certain = notes.length === 0

  const typesB = new Map(after.fields.map((f) => [f.name, canonical([f.type, f.dbType])]))
  const common = before.digest
    ? ["$row"]
    : before.fields
        .filter((f) => f.type !== null && typesB.get(f.name) === canonical([f.type, f.dbType]))
        .map((f) => f.name)
  let key = canonical(before.primaryKey) === canonical(after.primaryKey) ? before.primaryKey : []
  const usable = (rows: readonly Row[]) => {
    const seen = new Set<string>()
    for (const row of rows) {
      const k = keyOf(row, key)
      if (Object.values(k).some((v) => v === null)) return false
      const text = canonical(k)
      if (seen.has(text)) return false
      seen.add(text)
    }
    return true
  }
  if (key.length && !(usable(before.rows) && usable(after.rows))) {
    notes.push("primary key values are missing or repeated; rows are matched by value")
    certain = false
    key = []
  }

  if (key.length === 0) {
    const count = (rows: readonly Row[]) => {
      const counts = new Map<string, { row: Row; n: number }>()
      for (const row of rows) {
        const text = canonical(keyOf(row, common))
        const entry = counts.get(text) ?? { row, n: 0 }
        entry.n++
        counts.set(text, entry)
      }
      return counts
    }
    const ca = count(before.rows)
    const cb = count(after.rows)
    const inserted: Inserted[] = []
    const deleted: Inserted[] = []
    let unchanged = 0
    for (const [text, { row, n }] of cb) {
      const m = ca.get(text)?.n ?? 0
      unchanged += Math.min(n, m)
      for (let i = m; i < n; i++) inserted.push({ key: null, row, related: [] })
    }
    for (const [text, { row, n }] of ca) {
      const m = cb.get(text)?.n ?? 0
      for (let i = m; i < n; i++) deleted.push({ key: null, row, related: [] })
    }
    if (before.primaryKey.length === 0 && (inserted.length || deleted.length)) {
      notes.push("no primary key: rows are matched by value")
    }
    return { name, certain, excluded: false, notes, inserted, updated: [], deleted, unchanged }
  }

  const index = (rows: readonly Row[]) => new Map(rows.map((row) => [canonical(keyOf(row, key)), row]))
  const ia = index(before.rows)
  const ib = index(after.rows)
  const inserted: Inserted[] = []
  const updated: Updated[] = []
  const deleted: Inserted[] = []
  let unchanged = 0
  for (const [k, row] of ib) {
    const old = ia.get(k)
    if (!old) {
      inserted.push({ key: keyOf(row, key), row, related: [] })
      continue
    }
    const changed = common
      .filter((f) => canonical(own(old, f) ?? null) !== canonical(own(row, f) ?? null))
      .map((field) => ({ field, before: own(old, field) ?? null, after: own(row, field) ?? null }))
    if (changed.length === 0) {
      unchanged++
      continue
    }
    const same = common.filter((f) => !changed.some((c) => c.field === f))
    updated.push({ key: keyOf(row, key), changed, unchanged: keyOf(row, same), related: [] })
  }
  for (const [k, row] of ia) if (!ib.has(k)) deleted.push({ key: keyOf(row, key), row, related: [] })
  return { name, certain, excluded: false, notes, inserted, updated, deleted, unchanged }
}

/** Adds the rows each changed row refers to through its foreign keys. */
export function withRelated(result: Diff, from: CaptureFile, to: CaptureFile): Diff {
  return {
    ...result,
    stores: result.stores.map((store) => {
      const a = own(from.stores, store.name)
      const b = own(to.stores, store.name)
      if (a?.status !== "captured" || b?.status !== "captured") return store
      const compared = new Map(store.tables.map((t) => [t.name, t]))
      const states = new Map<string, Map<string, RelatedState>>()
      for (const t of store.tables) {
        const m = new Map<string, RelatedState>()
        for (const r of t.inserted) if (r.key) m.set(canonical(r.key), "inserted")
        for (const r of t.updated) m.set(canonical(r.key), "updated")
        for (const r of t.deleted) if (r.key) m.set(canonical(r.key), "deleted")
        states.set(t.name, m)
      }
      const relate = (capture: Captured, table: string, row: Row): Related[] => {
        const source = capture.tables.find((t) => t.name === table)
        return (source?.foreignKeys ?? []).flatMap((fk): Related[] => {
          const values = fk.columns.map((c) => own(row, c) ?? null)
          if (values.some((v) => v === null)) return []
          const key: Row = Object.fromEntries(fk.references.map((r, i) => [r, values[i]!]))
          const table = fk.schema === null ? fk.table : `${fk.schema}.${fk.table}`
          const unknown: Related = { via: fk.columns, table, key, state: "unknown" }
          // A table outside the captured namespace was not captured, whatever a local table is called.
          if (fk.schema !== null) return [unknown]
          const target = capture.tables.find((t) => t.name === fk.table)
          const diffed = compared.get(fk.table)
          const redactedAlike = fk.columns.every(
            (c, i) => source!.redacted.includes(c) === target?.redacted.includes(fk.references[i]!),
          )
          if (!target?.rows || target.digest || !redactedAlike || !diffed?.certain) return [unknown]
          // Byte equality only: a database may match references case- or accent-insensitively.
          const text = canonical(key)
          const found = target.rows.filter((r) => canonical(keyOf(r, fk.references)) === text)
          if (found.length !== 1 || target.primaryKey.length === 0) return [unknown]
          const pk = canonical(keyOf(found[0]!, target.primaryKey))
          const state = states.get(fk.table)?.get(pk) ?? "unchanged"
          return [{ ...unknown, state, row: found[0]! }]
        })
      }
      return {
        ...store,
        tables: store.tables.map((t) => ({
          ...t,
          inserted: t.inserted.map((r) => ({ ...r, related: relate(b, t.name, r.row) })),
          updated: t.updated.map((r) => {
            const row = b.tables
              .find((x) => x.name === t.name)
              ?.rows?.find((x) => canonical(keyOf(x, Object.keys(r.key))) === canonical(r.key))
            return { ...r, related: row ? relate(b, t.name, row) : [] }
          }),
          deleted: t.deleted.map((r) => ({ ...r, related: relate(a, t.name, r.row) })),
        })),
      }
    }),
  }
}
