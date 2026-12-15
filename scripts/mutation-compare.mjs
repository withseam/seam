#!/usr/bin/env node
/**
 * Compares two directories of StrykerJS JSON reports (scripts/mutation.sh):
 * mutants that now survive and did not before, mutants killed now that
 * survived before, and per-file score changes. A mutant is identified by its
 * file, mutator, replacement and the source line it mutates (not the line
 * number, which moves), plus its occurrence among identical keys in the file,
 * so two mutants on equal lines never merge.
 *
 *   node scripts/mutation-compare.mjs previous/ current/ > comparison.md
 */

import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

const [previousDir, currentDir] = process.argv.slice(2)
const detected = (s) => s === "Killed" || s === "Timeout"
const alive = (s) => s === "Survived" || s === "NoCoverage"

function load(dir) {
  const mutants = new Map()
  const scores = new Map()
  if (!dir || !existsSync(dir)) return { mutants, scores }
  const names = readdirSync(dir).filter(
    (n) => n.endsWith(".json") && !n.startsWith("stryker.") && n !== "meta.json",
  )
  for (const name of names) {
    const report = JSON.parse(readFileSync(join(dir, name), "utf8"))
    // Only StrykerJS reports: files with their source and mutants.
    if (!report.files || typeof report.files !== "object") continue
    for (const [file, f] of Object.entries(report.files)) {
      if (typeof f?.source !== "string" || !Array.isArray(f.mutants)) continue
      const lines = f.source.split("\n")
      const seen = new Map()
      const ordered = [...f.mutants].sort(
        (a, b) =>
          a.location.start.line - b.location.start.line ||
          a.location.start.column - b.location.start.column,
      )
      let killed = 0
      let total = 0
      for (const m of ordered) {
        const source = lines[m.location.start.line - 1]?.trim() ?? ""
        const base = [file, m.mutatorName, m.replacement ?? "", source].join(" | ")
        const n = (seen.get(base) ?? 0) + 1
        seen.set(base, n)
        mutants.set(n === 1 ? base : `${base} #${n}`, m.status)
        if (detected(m.status)) killed++
        if (detected(m.status) || alive(m.status)) total++
      }
      scores.set(file, total ? (100 * killed) / total : 0)
    }
  }
  return { mutants, scores }
}

const before = load(previousDir)
const now = load(currentDir)
const newlySurviving = [...now.mutants].filter(
  ([k, s]) => alive(s) && before.mutants.has(k) && detected(before.mutants.get(k)),
)
const newlyKilled = [...now.mutants].filter(([k, s]) => detected(s) && alive(before.mutants.get(k)))
const out = ["# Mutation testing: compared with the previous run", ""]
if (before.mutants.size === 0) out.push("No previous reports: this run is the baseline.", "")
out.push("| File | Previous score | Score |", "| --- | --- | --- |")
for (const [file, score] of [...now.scores].sort()) {
  const previous = before.scores.has(file) ? before.scores.get(file).toFixed(1) : "—"
  out.push(`| ${file} | ${previous} | ${score.toFixed(1)} |`)
}
out.push("", `## Newly surviving (${newlySurviving.length})`, "")
for (const [k] of newlySurviving) out.push(`- ${k}`)
out.push("", `## Newly killed (${newlyKilled.length})`, "")
for (const [k] of newlyKilled) out.push(`- ${k}`)
console.log(out.join("\n"))
