/**
 * `seam diff`: the net changes between two captures. Endpoints only: no
 * transient changes, order or cause. Anything that was not read completely
 * makes the result uncertain; it is never reported as "no change".
 */

import { canonical, type Encoded } from "./codec.js"
import type { CaptureFile, Row, StoreCapture, TableCapture } from "./model.js"

export type RelatedState = "unchanged" | "inserted" | "updated" | "deleted" | "missing" | "unknown"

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
  /** False when either side was not read completely; changes shown are then a lower bound. */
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
  const stores = names.map((name) => diffStore(name, from.stores[name], to.stores[name], from, to))
  return {
    format: "seam-diff/1",
    from: from.name,
    to: to.name,
    certain: stores.every((s) => s.certain),
    stores,
  }
}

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
  if (canonical(a.names) !== canonical(b.names) || a.system !== b.system) {
    notes.push(
      `different targets: ${a.system} ${a.names.join(", ")} and ${b.system} ${b.names.join(", ")}`,
    )
  }
  const tableNames = [...new Set([...a.tables, ...b.tables].map((t) => t.name))].sort()
  const tables = tableNames.map((t) => diffTable(a, b, t))
  return {
    name,
    certain: notes.length === 0 && tables.every((t) => t.certain),
    excluded: false,
    notes,
    from: { startedAt: a.startedAt, endedAt: a.endedAt },
    to: { startedAt: b.startedAt, endedAt: b.endedAt },
    tables,
  }
}

const keyOf = (row: Row, fields: readonly string[]): Row =>
  Object.fromEntries(fields.map((f) => [f, row[f] ?? null]))

function diffTable(a: Captured, b: Captured, name: string): TableDiff {
  const before = a.tables.find((t) => t.name === name)
  const after = b.tables.find((t) => t.name === name)
  const notes: string[] = []
  const empty = { inserted: [], updated: [], deleted: [], unchanged: null }
  if (!before || !after) {
    notes.push(before ? "dropped" : "created")
    const only = (before ?? after)!
    if (only.status === "excluded") return { name, certain: true, excluded: true, notes, ...empty }
    if (!only.rows) {
      notes.push(...only.reasons)
      return { name, certain: false, excluded: false, notes, ...empty }
    }
    const rows = only.rows.map((row) => ({
      key: only.primaryKey.length ? keyOf(row, only.primaryKey) : null,
      row,
      related: [],
    }))
    return {
      name,
      certain: only.status === "complete",
      excluded: false,
      notes: [...notes, ...only.reasons],
      ...empty,
      unchanged: 0,
      ...(before ? { deleted: rows } : { inserted: rows }),
    }
  }
  if (before.status === "excluded" || after.status === "excluded") {
    return { name, certain: true, excluded: true, notes: ["excluded"], ...empty }
  }
  for (const [label, t] of [
    ["before", before],
    ["after", after],
  ] as const) {
    if (t.status !== "complete") notes.push(`${label}: ${t.status}${t.reasons.length ? ` (${t.reasons.join("; ")})` : ""}`)
  }
  const fieldsA = new Map(before.fields.map((f) => [f.name, canonical([f.type, f.dbType])]))
  const fieldsB = new Map(after.fields.map((f) => [f.name, canonical([f.type, f.dbType])]))
  const added = [...fieldsB.keys()].filter((f) => !fieldsA.has(f))
  const removed = [...fieldsA.keys()].filter((f) => !fieldsB.has(f))
  const retyped = [...fieldsA.keys()].filter((f) => fieldsB.has(f) && fieldsA.get(f) !== fieldsB.get(f))
  if (added.length) notes.push(`columns added: ${added.join(", ")}`)
  if (removed.length) notes.push(`columns removed: ${removed.join(", ")}`)
  if (retyped.length) notes.push(`column types changed: ${retyped.join(", ")}`)
  let certain = notes.length === 0
  if (before.digest !== after.digest || canonical(before.redacted) !== canonical(after.redacted)) {
    notes.push("captured with different redaction or digest settings; rows are not compared")
    return { name, certain: false, excluded: false, notes, ...empty }
  }
  if (!before.rows || !after.rows) return { name, certain: false, excluded: false, notes, ...empty }

  const common = before.digest
    ? ["$row"]
    : before.fields.map((f) => f.name).filter((f) => fieldsB.has(f) && !retyped.includes(f))
  const key = canonical(before.primaryKey) === canonical(after.primaryKey) ? before.primaryKey : []
  if (key.length === 0 && before.primaryKey.length) {
    notes.push("primary key changed; rows are compared as a whole")
    certain = false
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
    if (inserted.length || deleted.length) notes.push("no primary key: rows are matched by value")
    return { name, certain, excluded: false, notes, inserted, updated: [], deleted, unchanged }
  }

  const index = (rows: readonly Row[]) =>
    new Map(rows.map((row) => [canonical(keyOf(row, key)), row]))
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
      .filter((f) => canonical(old[f] ?? null) !== canonical(row[f] ?? null))
      .map((field) => ({ field, before: old[field] ?? null, after: row[field] ?? null }))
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
      const a = from.stores[store.name]
      const b = to.stores[store.name]
      if (a?.status !== "captured" || b?.status !== "captured") return store
      const states = new Map<string, Map<string, RelatedState>>()
      for (const t of store.tables) {
        const m = new Map<string, RelatedState>()
        for (const r of t.inserted) if (r.key) m.set(canonical(r.key), "inserted")
        for (const r of t.updated) m.set(canonical(r.key), "updated")
        for (const r of t.deleted) if (r.key) m.set(canonical(r.key), "deleted")
        states.set(t.name, m)
      }
      const relate = (capture: Captured, table: string, row: Row): Related[] => {
        const own = capture.tables.find((t) => t.name === table)
        return (own?.foreignKeys ?? []).flatMap((fk): Related[] => {
          const values = fk.columns.map((c) => row[c] ?? null)
          if (values.some((v) => v === null)) return []
          const target = capture.tables.find((t) => t.name === fk.table)
          const key: Row = Object.fromEntries(fk.references.map((r, i) => [r, values[i]!]))
          if (!target?.rows || target.digest) {
            return [{ via: fk.columns, table: fk.table, key, state: "unknown" }]
          }
          const text = canonical(key)
          const found = target.rows.find((r) => canonical(keyOf(r, fk.references)) === text)
          if (!found) {
            return [
              {
                via: fk.columns,
                table: fk.table,
                key,
                state: target.status === "complete" ? "missing" : "unknown",
              },
            ]
          }
          const pk = canonical(keyOf(found, target.primaryKey))
          const state = states.get(fk.table)?.get(pk) ?? "unchanged"
          return [{ via: fk.columns, table: fk.table, key, state, row: found }]
        })
      }
      return {
        ...store,
        tables: store.tables.map((t) => ({
          ...t,
          inserted: t.inserted.map((r) => ({ ...r, related: relate(b, t.name, r.row) })),
          updated: t.updated.map((r) => {
            const row = b.tables.find((x) => x.name === t.name)?.rows?.find(
              (x) => canonical(keyOf(x, Object.keys(r.key))) === canonical(r.key),
            )
            return { ...r, related: row ? relate(b, t.name, row) : [] }
          }),
          deleted: t.deleted.map((r) => ({ ...r, related: relate(a, t.name, r.row) })),
        })),
      }
    }),
  }
}
