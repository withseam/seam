/** Text output for people. The JSON output carries the same facts. */

import { display } from "./codec.js"
import type { CaptureFile, Row } from "./model.js"
import type { Diff, Related } from "./diff.js"

const row = (r: Row) =>
  Object.entries(r)
    .map(([k, v]) => `${k}=${display(v)}`)
    .join(" ")

const related = (r: Related) =>
  `      → ${r.table} ${row(r.key)} (${r.state})${r.row ? `: ${row(r.row)}` : ""}`

export function captureText(file: CaptureFile, path: string): string {
  const lines = [`Captured "${file.name}" to ${path}`]
  for (const [name, store] of Object.entries(file.stores)) {
    if (store.status !== "captured") {
      lines.push(`  ${name}: ${store.status} (${store.reason})`)
      continue
    }
    lines.push(
      `  ${name}: ${store.system} ${store.names.join(", ")} at ${store.endpoint}, ${store.startedAt} – ${store.endedAt}`,
    )
    const counts = new Map<string, number>()
    for (const t of store.tables) counts.set(t.status, (counts.get(t.status) ?? 0) + 1)
    lines.push(`    tables: ${[...counts].map(([s, n]) => `${n} ${s}`).join(", ") || "none"}`)
    for (const t of store.tables) {
      if (t.status === "complete" || t.status === "excluded") continue
      lines.push(`    ${t.name}: ${t.status}${t.reasons.length ? ` (${t.reasons.join("; ")})` : ""}`)
    }
  }
  return lines.join("\n")
}

export function diffText(d: Diff): string {
  const lines = [`Changes from "${d.from}" to "${d.to}"`]
  for (const store of d.stores) {
    const head = store.from && store.to ? ` (${store.from.startedAt} → ${store.to.startedAt})` : ""
    lines.push(`${store.name}${head}`)
    for (const note of store.notes) lines.push(`  ! ${note}`)
    const quiet: string[] = []
    for (const t of store.tables) {
      const changed = t.inserted.length + t.updated.length + t.deleted.length
      if (t.excluded) {
        lines.push(`  ${t.name}: excluded`)
        continue
      }
      if (changed === 0 && t.certain && t.notes.length === 0) {
        quiet.push(t.name)
        continue
      }
      const counts = `+${t.inserted.length} ~${t.updated.length} -${t.deleted.length}`
      lines.push(`  ${t.name}  ${counts}${t.certain ? "" : "  UNCERTAIN"}`)
      for (const note of t.notes) lines.push(`    ! ${note}`)
      for (const r of t.inserted) {
        lines.push(`    + ${row(r.row)}`)
        lines.push(...r.related.map(related))
      }
      for (const r of t.updated) {
        lines.push(`    ~ ${row(r.key)}`)
        for (const c of r.changed) {
          lines.push(`        ${c.field}: ${display(c.before)} → ${display(c.after)}`)
        }
        const same = Object.keys(r.unchanged).filter((k) => !Object.hasOwn(r.key, k))
        if (same.length) {
          lines.push(`        unchanged: ${same.map((k) => `${k}=${display(r.unchanged[k]!)}`).join(" ")}`)
        }
        lines.push(...r.related.map(related))
      }
      for (const r of t.deleted) {
        lines.push(`    - ${row(r.row)}`)
        lines.push(...r.related.map(related))
      }
    }
    if (quiet.length) lines.push(`  unchanged: ${quiet.join(", ")}`)
  }
  lines.push(
    d.certain
      ? "Every table that was not excluded was read and compared completely."
      : "UNCERTAIN: some stores or tables were not read completely; changes there may be missing.",
  )
  return lines.join("\n")
}
