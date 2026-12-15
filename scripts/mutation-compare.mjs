#!/usr/bin/env node
/**
 * Compares two directories of StrykerJS JSON reports (scripts/mutation.sh):
 * mutants that now survive and did not before, mutants killed now that
 * survived before, and per-file score changes. A mutant is identified by its
 * file, mutator, replacement and the source line it mutates (not the line
 * number, which moves), plus its occurrence among identical keys in the file,
 * so two mutants on equal lines never merge. When the number of such
 * identical mutants changes between runs, their occurrences cannot be matched,
 * so no transition is claimed for that group; it is listed separately.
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
  const groups = new Map() // mutant key -> [identity without occurrence, group size]
  const scores = new Map()
  if (!dir || !existsSync(dir)) return { mutants, groups, scores }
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
        const key = n === 1 ? base : `${base} #${n}`
        mutants.set(key, m.status)
        groups.set(key, base)
        if (detected(m.status)) killed++
        if (detected(m.status) || alive(m.status)) total++
      }
      for (const [key, base] of groups)
        if (key.startsWith(`${file} | `)) groups.set(key, [base, seen.get(base)])
      scores.set(file, total ? (100 * killed) / total : 0)
    }
  }
  return { mutants, groups, scores }
}

const before = load(previousDir)
const now = load(currentDir)
// A group of identical mutants whose size changed cannot be matched by occurrence.
const unmatched = new Set()
for (const [k, [base, size]] of now.groups) {
  const previous = before.groups.get(k)
  if (size > 1 && previous && previous[1] !== size) unmatched.add(base)
}
for (const [k, [base, size]] of before.groups) {
  const current = now.groups.get(k)
  if (size > 1 && current && current[1] !== size) unmatched.add(base)
}
const comparable = ([k]) => !unmatched.has(now.groups.get(k)[0])
const newlySurviving = [...now.mutants].filter(
  (e) =>
    comparable(e) && alive(e[1]) && before.mutants.has(e[0]) && detected(before.mutants.get(e[0])),
)
const newlyKilled = [...now.mutants].filter(
  (e) => comparable(e) && detected(e[1]) && alive(before.mutants.get(e[0])),
)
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
if (unmatched.size > 0) {
  out.push("", `## Not compared: identical mutants added or removed (${unmatched.size})`, "")
  for (const base of [...unmatched].sort()) out.push(`- ${base}`)
}
console.log(out.join("\n"))
