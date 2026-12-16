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

import { execFileSync } from "node:child_process"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { basename, join } from "node:path"
import { isDeepStrictEqual } from "node:util"

const checkOnly = process.argv[2] === "--compatible"
const [previousDir, currentDir] = process.argv.slice(checkOnly ? 3 : 2)
const detected = (s) => s === "Killed" || s === "Timeout"
const alive = (s) => s === "Survived" || s === "NoCoverage"

function readJson(dir, name) {
  if (!dir) return undefined
  try {
    return JSON.parse(readFileSync(join(dir, name), "utf8"))
  } catch (error) {
    if (error.code === "ENOENT" || error instanceof SyntaxError) return undefined
    throw error
  }
}

function measurementTools(commit) {
  if (!/^[a-f0-9]{40}$/.test(commit)) return undefined
  const paths = ["scripts/mutation.sh", "vitest.mutation.config.ts"]
  try {
    return execFileSync("git", ["rev-parse", ...paths.map((path) => `${commit}:${path}`)], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    })
  } catch {
    return undefined
  }
}

function sameMeasurement(previous, current) {
  if (previous?.scope === "partial" || current?.scope !== "full") return false
  // Older reports lack `scope`. An exact match to the current full file set
  // establishes equivalent coverage for those reports too.
  if (!Array.isArray(previous?.files) || !Array.isArray(current.files) || !current.files.length)
    return false
  if (!isDeepStrictEqual([...previous.files].sort(), [...current.files].sort())) return false
  const tools = measurementTools(previous.commit)
  return (
    tools !== undefined &&
    tools === measurementTools(current.commit) &&
    previous.config != null &&
    isDeepStrictEqual(previous.config, current.config) &&
    previous.files.every((file) => {
      const report = readJson(previousDir, `${basename(file, ".ts")}.json`)
      return report?.files && typeof report.files === "object"
    })
  )
}

const current = readJson(currentDir, "meta.json")
const compatible = sameMeasurement(readJson(previousDir, "meta.json"), current)
if (checkOnly) process.exit(compatible ? 0 : 1)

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

const before = load(compatible ? previousDir : undefined)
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
const out = ["# Mutation testing", ""]
if (compatible) out.push("Compared with the latest available comparable full run on main.", "")
else if (current?.scope === "partial")
  out.push("Partial run. Scores are reported without a baseline.", "")
else
  out.push(
    "No comparable full reports available on main with the same files and measurement configuration.",
    "",
  )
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
