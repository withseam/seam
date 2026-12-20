import assert from "node:assert/strict"
import test from "node:test"
import { readFileSync } from "node:fs"
import { distTag, inventory, latestRelease, packages } from "./archives.mjs"

test("a stable version takes latest and a beta never does", () => {
  assert.equal(distTag("0.2.0"), "latest")
  assert.equal(distTag("1.10.3"), "latest")
  assert.equal(distTag("0.2.0-beta.0"), "beta")
  assert.equal(distTag("0.3.0-beta.12"), "beta")
})

test("other prereleases and malformed versions are rejected", () => {
  for (const version of [
    "0.2.0-rc.1",
    "0.2.0-alpha.0",
    "0.2",
    "v0.2.0",
    "0.2.0-beta",
    "0.2.0+build.1",
    "",
  ]) {
    assert.throws(() => distTag(version), /Unsupported release version/, version)
  }
})

function fakeGitHub(runs, { artifacts = {}, builds = {} }) {
  return (path) => {
    if (path.endsWith("/actions/workflows/publish.yml/runs?branch=main&per_page=50")) {
      return { workflow_runs: runs }
    }
    const jobs = /\/actions\/runs\/(\d+)\/jobs$/.exec(path)
    if (jobs) {
      const ran = jobs[1] in builds
      return { jobs: ran ? [{ name: "build", conclusion: builds[jobs[1]] }] : [] }
    }
    const listed = /\/actions\/runs\/(\d+)\/artifacts$/.exec(path)
    if (listed) return { artifacts: artifacts[listed[1]] ?? [] }
    if (path.includes("/contents/packages/core/package.json")) {
      return { content: Buffer.from(JSON.stringify({ version: "0.2.1" })).toString("base64") }
    }
    throw new Error(`unexpected ${path}`)
  }
}
const run = (id, sha, status = "completed") => ({
  id,
  head_sha: sha.repeat(40),
  html_url: `run/${id}`,
  status,
})
const artifact = (id, sha) => ({ id, name: `seam-beta-${sha.repeat(40)}`, digest: "sha256:ab" })

test("maintainer commands use the newest run that started a build", () => {
  const github = fakeGitHub([run(3, "c"), run(2, "b"), run(1, "a")], {
    builds: { 3: "skipped", 2: "success", 1: "success" },
    artifacts: { 2: [artifact(20, "b")], 1: [artifact(10, "a")] },
  })
  assert.deepEqual(latestRelease(github), {
    RELEASE_SOURCE: "b".repeat(40),
    RELEASE_VERSION: "0.2.1",
    RELEASE_ARTIFACT: "20",
    RELEASE_DIGEST: "sha256:ab",
  })
})

test("a newer build without an artifact never falls back to an older release", () => {
  for (const state of [null, "failure", "cancelled"]) {
    const github = fakeGitHub([run(2, "b"), run(1, "a")], {
      builds: { 2: state, 1: "success" },
      artifacts: { 1: [artifact(10, "a")] },
    })
    assert.throws(() => latestRelease(github), /run\/2 has no package artifact/)
  }
})

test("a run that has not reached its build job yet is not skipped", () => {
  const github = fakeGitHub([run(2, "b", "in_progress"), run(1, "a")], {
    builds: { 1: "success" },
    artifacts: { 1: [artifact(10, "a")] },
  })
  assert.throws(() => latestRelease(github), /run\/2 has not decided/)
})

test("runs from before the build job existed are not releases", () => {
  const github = fakeGitHub([run(1, "a")], { builds: {} })
  assert.throws(() => latestRelease(github), /No recent Release run/)
})

test("a reviewed receipt keeps its own package inventory; a new release uses every package", () => {
  const first = JSON.parse(readFileSync(new URL("./first-beta.json", import.meta.url), "utf8"))
  assert.deepEqual(inventory(first), packages.filter((name) => name !== "cli"))
  assert.deepEqual(inventory({ version: "0.3.0" }), packages)
  const hashes = (names) => Object.fromEntries(names.map((name) => [`withseam-${name}-0.3.0.tgz`, "0"]))
  assert.throws(() => inventory({ version: "0.3.0", hashes: hashes(["core", "unknown"]) }), /known and in release order/)
  assert.throws(() => inventory({ version: "0.3.0", hashes: hashes(["sql", "core"]) }), /known and in release order/)
  assert.throws(() => inventory({ version: "0.3.0", hashes: { "withseam-core-0.2.0.tgz": "0" } }), /Unexpected archive/)
})
