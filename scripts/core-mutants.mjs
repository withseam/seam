#!/usr/bin/env node
/**
 * Meaningful mutants of Seam's core: each weakens one guarantee (DESIGN.md
 * §3) the way a plausible bug would. For each, the source is patched, the
 * core suite runs, and the patch is reverted. A mutant is killed only when
 * a test fails on an assertion; a suite that does not even load counts as
 * an error, not a kill.
 *
 *   node scripts/core-mutants.mjs            # every mutant
 *   node scripts/core-mutants.mjs pin carry  # mutants whose id contains a word
 *
 * This complements automated mutation testing (StrykerJS): those mutants
 * are mechanical; these are the changes a verification engine must never
 * survive.
 */

import { execFileSync } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"

const core = (file) => `packages/core/src/${file}`

/** id, guarantee, file, the exact text to replace, and its replacement. */
const MUTANTS = [
  {
    id: "first-solution-decides-identity",
    guarantee: "no guessing: bound only when every solution agrees",
    file: core("decide.ts"),
    find: "if (seen && seen.id !== id) forced.set(key, null)",
    replace: "void seen",
  },
  {
    id: "no-one-to-one",
    guarantee: "injective identity",
    file: core("assignment.ts"),
    find: "if (uncoveredEntries.length > 0) {",
    replace: "if (false) {",
  },
  {
    id: "reference-equality-unchecked",
    guarantee: "a reference is an equality",
    file: core("decide.ts"),
    find: "valueEquals(r.record[p.field]!, values.get(p.k)!)",
    replace: "true",
  },
  {
    id: "complete-unchecked",
    guarantee: "declared completeness",
    file: core("decide.ts"),
    find: "if (!plan.reserved.has(id)) required.add(id)",
    replace: "void id",
  },
  {
    id: "absent-unchecked",
    guarantee: "declared absence",
    file: core("decide.ts"),
    find: 'if (s.c.kind !== "absent" || ![...s.where!.values()].every(fixed)) continue',
    replace: "continue",
  },
  {
    id: "pin-disabled",
    guarantee: "a bound identity keeps its resource (ADR 0010 §2)",
    file: core("plan.ts"),
    find: "pins.set(entry.key, locate(entry.store, entry.resource, specOf(env, entry), prior.location))",
    replace: "void prior",
  },
  {
    id: "carry-disabled",
    guarantee: "the frame condition (ADR 0013)",
    file: core("plan.ts"),
    find: "def.layer <= preconditionLayer && fact ? carry(def.expr, fact.value) : def.expr",
    replace: "def.expr",
  },
  {
    id: "removal-unchecked",
    guarantee: "a removal is a constraint",
    file: core("decide.ts"),
    find: "if (found.has(at.id))",
    replace: "if (false)",
  },
  {
    id: "setup-self-check-skipped",
    guarantee: "setup satisfies its own contract",
    file: core("engine.ts"),
    find: 'if (decision.verdict !== "satisfied" || failures.length > 0) throw fail(failures)',
    replace: "void decision",
  },
  {
    id: "setup-events-count-as-evidence",
    guarantee: "setup-created events are never evidence",
    file: core("plan.ts"),
    find: "...env.ledger.createdEvents,",
    replace: "",
  },
  {
    id: "inconclusive-passes",
    guarantee: "inconclusive is not a pass",
    file: core("engine.ts"),
    find: 'const passed = verdict === "satisfied" && failures.length === 0',
    // Without `failures`: an inconclusive run always carries an `inconclusive`
    // failure, so keeping that condition would make the mutant equivalent.
    replace: 'const passed = verdict !== "violated"',
  },
  {
    id: "rule-membership-ignored",
    guarantee: "a value outside its rule fails",
    file: core("match.ts"),
    find: "return verdict.ok ? [] : [`${path}: ${verdict.reason}`]",
    replace: "return []",
  },
  {
    id: "array-shape-unchecked",
    guarantee: "a structure never matches a value of another shape",
    file: core("match.ts"),
    find: "if (!Array.isArray(actual)) return",
    replace: "if (false) return",
  },
  {
    id: "parent-scopes-dropped",
    guarantee: "a child keeps its parent's complete scopes and absences",
    file: core("manifest.ts"),
    find: "const constraints = [...parentConstraints]",
    replace: "const constraints: ConstraintDef[] = []",
  },
  {
    id: "decimal-zeros-loosened",
    guarantee: "decimals compare by value",
    file: core("values.ts"),
    find: 'fracPart.replace(/0+$/, "")',
    replace: 'fracPart.replace(/0+/, "")',
  },
  {
    id: "kinds-compared-by-text",
    guarantee: "values of different kinds are never equal (ADR 0002)",
    file: core("values.ts"),
    find: "if (kind !== valueKind(b)) return false",
    replace: "if (kind !== valueKind(b)) return String(a) === String(b)",
  },
  {
    id: "event-window-ignored",
    guarantee: "an event is evidence only inside the window",
    file: core("decide.ts"),
    find: "if (!inWindow || plan.excludedEvents.has(id)) found.delete(id)",
    replace: "if (plan.excludedEvents.has(id)) found.delete(id)",
  },
  {
    id: "ambiguous-not-recorded-as-ambiguous",
    guarantee: "a non-satisfied run records no entries",
    file: core("engine.ts"),
    find: 'if (verdict === "satisfied") {',
    replace: "if (true) {",
  },
]

const filter = process.argv.slice(2)
const selected = MUTANTS.filter((m) => filter.length === 0 || filter.some((w) => m.id.includes(w)))
const results = []
for (const mutant of selected) {
  const original = readFileSync(mutant.file, "utf8")
  const count = original.split(mutant.find).length - 1
  if (count !== 1) {
    results.push({ ...mutant, status: `not applied (${count} matches)` })
    continue
  }
  writeFileSync(mutant.file, original.replace(mutant.find, mutant.replace))
  let output = ""
  let status
  try {
    output = execFileSync("vp", ["exec", "vitest", "run", "packages/core"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    })
    status = "SURVIVED"
  } catch (error) {
    output = `${error.stdout ?? ""}${error.stderr ?? ""}`
    const failed = /Tests\s+(\d+) failed/.exec(output)
    status = failed ? `killed (${failed[1]} tests)` : "error (the suite did not run)"
  } finally {
    writeFileSync(mutant.file, original)
  }
  const killers = [...output.matchAll(/^\s+× (.+?)(?: \d+ms)?$/gm)].map((m) => m[1]).slice(0, 3)
  results.push({ ...mutant, status, killers })
}
for (const r of results) {
  console.log(`${r.status.padEnd(24)} ${r.id}  — ${r.guarantee}`)
  for (const k of r.killers ?? []) console.log(`${"".padEnd(26)}× ${k}`)
}
if (results.some((r) => r.status !== "SURVIVED" && !r.status.startsWith("killed")))
  process.exitCode = 2
else if (results.some((r) => r.status === "SURVIVED")) process.exitCode = 1
