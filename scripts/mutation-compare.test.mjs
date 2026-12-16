import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const compare = fileURLToPath(new URL("mutation-compare.mjs", import.meta.url))
const files = ["packages/core/src/expr.ts", "packages/core/src/plan.ts"]
const config = { coverageAnalysis: "perTest" }
const commit = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim()

test("comparison accepts the same full measurement and rejects incompatible baselines", (t) => {
  const root = mkdtempSync(join(tmpdir(), "seam-mutation-compare-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const fixture = (name, overrides = {}, reports = files) => {
    const dir = join(root, name)
    mkdirSync(dir)
    writeFileSync(
      join(dir, "meta.json"),
      JSON.stringify({ scope: "full", commit, files, config, ...overrides }),
    )
    for (const file of reports)
      writeFileSync(join(dir, `${basename(file, ".ts")}.json`), JSON.stringify({ files: {} }))
    return dir
  }
  const current = fixture("current")
  const earlier = fixture("earlier", { scope: undefined, files: [...files].reverse() })
  const partial = fixture("partial", { scope: "partial" })
  const changedFiles = fixture("changed-files", { files: [files[0]] })
  const changedConfig = fixture("changed-config", { config: { coverageAnalysis: "off" } })
  const unavailableCommit = fixture("unavailable-commit", { commit: "0".repeat(40) })
  const incompleteArtifact = fixture("incomplete", {}, [files[0]])
  const corruptArtifact = fixture("corrupt")
  writeFileSync(join(corruptArtifact, "expr.json"), "{")
  const run = (...args) => spawnSync(process.execPath, [compare, ...args], { encoding: "utf8" })

  assert.equal(run("--compatible", earlier, current).status, 0)
  for (const dir of [
    partial,
    changedFiles,
    changedConfig,
    unavailableCommit,
    incompleteArtifact,
    corruptArtifact,
  ])
    assert.equal(run("--compatible", dir, current).status, 1, dir)

  assert.match(run(earlier, current).stdout, /latest available comparable full run/)
  assert.match(run(changedConfig, current).stdout, /No comparable full reports/)
  assert.match(run(earlier, partial).stdout, /Scores are reported without a baseline/)
})
