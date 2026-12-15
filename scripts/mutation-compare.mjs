#!/usr/bin/env node
/**
 * Compares two directories of StrykerJS JSON reports (scripts/mutation.sh):
 * mutants that now survive and did not before, mutants killed now that
 * survived before, and per-file score changes. A mutant is identified by its
 * file, mutator, replacement and the source line it mutates (not the line
 * number, which moves).
 *
 *   node scripts/mutation-compare.mjs previous/ current/ > comparison.md
 */

import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

const [previousDir, currentDir] = process.argv.slice(2)
const load = (dir) => {
  const mutants = new Map()
  const scores = new Map()
  if (!dir || !existsSync(dir)) return { mutants, scores }
  for (const name of readdirSync(dir).filter(
    (n) => n.endsWith(".json") && !n.startsWith("stryker."),
  )) {
    const report = JSON.parse(readFileSync(join(dir, name), "utf8"))
    for (const [file, f] of Object.entries(report.files ?? {})) {
      const lines = f.source.split("\n")
      let killed = 0
      let total = 0
      for (const m of f.mutants) {
        const key = [
          file,
          m.mutatorName,
          m.replacement ?? "",
          lines[m.location.start.line - 1].trim(),
        ].join(" | ")
        mutants.set(key, m.status)
        if (["Killed", "Timeout"].includes(m.status)) killed++
        if (["Killed", "Timeout", "Survived", "NoCoverage"].includes(m.status)) total++
      }
      scores.set(file, total ? (100 * killed) / total : 0)
    }
  }
  return { mutants, scores }
}
const before = load(previousDir)
const now = load(currentDir)
const alive = (s) => s === "Survived" || s === "NoCoverage"
const newlySurviving = [...now.mutants].filter(
  ([k, s]) => alive(s) && before.mutants.has(k) && !alive(before.mutants.get(k)),
)
const newlyKilled = [...now.mutants].filter(([k, s]) => !alive(s) && alive(before.mutants.get(k)))
const lines = ["# Mutation testing: compared with the previous run", ""]
if (before.mutants.size === 0) lines.push("No previous reports: this run is the baseline.", "")
lines.push("| File | Previous score | Score |", "| --- | --- | --- |")
for (const [file, score] of [...now.scores].sort())
  lines.push(
    `| ${file} | ${before.scores.has(file) ? before.scores.get(file).toFixed(1) : "—"} | ${score.toFixed(1)} |`,
  )
lines.push("", `## Newly surviving (${newlySurviving.length})`, "")
for (const [k] of newlySurviving) lines.push(`- ${k}`)
lines.push("", `## Newly killed (${newlyKilled.length})`, "")
for (const [k] of newlyKilled) lines.push(`- ${k}`)
console.log(lines.join("\n"))
