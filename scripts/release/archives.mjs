import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

export const repo = "withseam/seam"
export const registry = "https://registry.npmjs.org/"
// Every released package, in dependency order.
export const packages = [
  "core",
  "sql",
  "drizzle",
  "prisma",
  "redis",
  "s3",
  "gcs",
  "firebase",
  "mailpit",
  "playwright",
  "cli",
]

// A stable version goes to `latest`. A beta goes to `beta` and never moves `latest`.
export function distTag(version) {
  const match = /^\d+\.\d+\.\d+(-beta\.\d+)?$/.exec(version)
  assert.ok(match, `Unsupported release version ${version}`)
  return match[1] ? "beta" : "latest"
}

export function command(binary, args, cwd) {
  try {
    return execFileSync(binary, args, {
      cwd,
      maxBuffer: 32 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    })
  } catch (error) {
    const detail = error.stderr
      ?.toString()
      .match(/\b(?:HTTP \d{3}|npm error code [A-Z0-9_]+)\b/)?.[0]
    throw new Error(`${binary} ${args[0]} ${args[1] ?? ""} failed${detail ? ` (${detail})` : ""}`)
  }
}

export function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex")
}

const gh = (path) => JSON.parse(command("gh", ["api", path]))
const api = `repos/${repo}`

export function verifyGitHub(receipt, { run: ownRun } = {}) {
  const { source, version, artifact, digest } = receipt
  assert.match(source, /^[0-9a-f]{40}$/)
  distTag(version)
  assert.match(artifact, /^[1-9]\d*$/)
  assert.match(digest, /^[0-9a-f]{64}$/)
  const metadata = gh(`${api}/actions/artifacts/${artifact}`)
  assert.equal(metadata.expired, false, "The approved artifact expired")
  assert.equal(metadata.name, `seam-beta-${source}`)
  assert.equal(metadata.digest, `sha256:${digest}`, "GitHub artifact digest differs from approval")
  if (ownRun) {
    assert.equal(String(metadata.workflow_run.id), ownRun, "Stage only this run's artifact")
  }
  const run = gh(`${api}/actions/runs/${metadata.workflow_run.id}`)
  assert.equal(run.head_branch, "main")
  assert.equal(run.head_sha, source)
  if (run.path === ".github/workflows/publish.yml") {
    assert.ok(["push", "workflow_dispatch"].includes(run.event), `Unexpected ${run.event} run`)
    let { object } = gh(`${api}/git/ref/tags/seam-v${version}`)
    if (object.type === "tag") ({ object } = gh(`${api}/git/tags/${object.sha}`))
    assert.equal(object.sha, source, `Tag seam-v${version} does not point at the built commit`)
    // The release run may still be staging, or may have stopped after its build.
    const { jobs } = gh(`${api}/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs`)
    assert.ok(
      jobs.some((job) => job.name === "build" && job.conclusion === "success"),
      "The release run's build did not succeed",
    )
  } else {
    assert.equal(run.path, ".github/workflows/beta-dry-run.yml")
    assert.equal(run.event, "workflow_dispatch")
    assert.equal(run.conclusion, "success")
  }
  assert.ok(
    ["ahead", "identical"].includes(gh(`${api}/compare/${source}...main`).status),
    "The approved commit is not on main",
  )
  const runs = gh(
    `${api}/actions/workflows/ci.yml/runs?head_sha=${source}&branch=main&event=push&status=success`,
  )
  const required = ["test (node 22)", "test (node 24)"]
  assert.ok(
    runs.workflow_runs.some((ci) => {
      const { jobs } = gh(`${api}/actions/runs/${ci.id}/attempts/${ci.run_attempt}/jobs`)
      return required.every((name) =>
        jobs.some((job) => job.name === name && job.conclusion === "success"),
      )
    }),
    "The approved source lacks successful Node 22 and 24 main CI",
  )
  console.log(`Verified GitHub source ${source}, artifact ${artifact}, and both required CI jobs`)
}

// The newest Release run on main that started a build names the artifact to
// verify, so maintainer commands need no copied inputs. verifyGitHub still
// checks everything it names.
export function latestRelease(github = gh) {
  const { workflow_runs: runs } = github(
    `${api}/actions/workflows/publish.yml/runs?branch=main&per_page=50`,
  )
  // Most runs only update the release PR and skip the build.
  const run = runs.find((candidate) => {
    const { jobs } = github(`${api}/actions/runs/${candidate.id}/jobs`)
    const build = jobs.find((job) => job.name === "build")
    assert.ok(
      build || candidate.status === "completed",
      `Release run ${candidate.html_url} has not decided whether to build yet`,
    )
    return build && build.conclusion !== "skipped"
  })
  assert.ok(run, "No recent Release run on main built packages")
  const { artifacts } = github(`${api}/actions/runs/${run.id}/artifacts`)
  const artifact = artifacts.find((item) => item.name === `seam-beta-${run.head_sha}`)
  assert.ok(artifact, `Release run ${run.html_url} has no package artifact yet`)
  const core = github(`${api}/contents/packages/core/package.json?ref=${run.head_sha}`)
  const { version } = JSON.parse(Buffer.from(core.content, "base64").toString("utf8"))
  console.log(`Using Release run ${run.html_url} (Seam ${version} from ${run.head_sha})`)
  return {
    RELEASE_SOURCE: run.head_sha,
    RELEASE_VERSION: version,
    RELEASE_ARTIFACT: String(artifact.id),
    RELEASE_DIGEST: artifact.digest,
  }
}

// A receipt with reviewed hashes names its own packages: an earlier release
// may predate a package that later joined the lockstep release.
export function inventory({ version, hashes }) {
  if (!hashes) return packages
  const names = Object.keys(hashes).map((file) => {
    const match = /^withseam-([a-z0-9-]+)-(.+)\.tgz$/.exec(file)
    assert.ok(match && match[2] === version, `Unexpected archive ${file} in the receipt`)
    return match[1]
  })
  assert.deepEqual(
    names,
    packages.filter((name) => names.includes(name)),
    "Receipt packages must be known and in release order",
  )
  return names
}

function artifactFiles(receipt) {
  return inventory(receipt)
    .map((name) => `withseam-${name}-${receipt.version}.tgz`)
    .concat("source-commit.txt", "SHA256SUMS", "pack-index.json")
}

function exactFiles(actual, expected) {
  assert.deepEqual([...actual].sort(), [...expected].sort(), "Unexpected or missing archive files")
}

export function unpack(receipt, dir, input) {
  const files = artifactFiles(receipt)
  let zip
  try {
    zip = input
      ? readFileSync(input)
      : command("gh", ["api", `${api}/actions/artifacts/${receipt.artifact}/zip`])
  } catch (error) {
    throw new Error(
      `${error.message}. Download the ZIP from the approved Actions run and supply --zip PATH.`,
    )
  }
  assert.equal(sha256(zip), receipt.digest, "Approved ZIP SHA-256 mismatch")
  const path = join(dir, "artifact.zip")
  writeFileSync(path, zip)
  exactFiles(command("unzip", ["-Z1", path]).toString().trim().split("\n"), files)
  for (const name of files) writeFileSync(join(dir, name), command("unzip", ["-p", path, name]))
}

export function verifyArchives(receipt, dir, local = false) {
  const { source, version, hashes } = receipt
  const names = inventory(receipt)
  const files = artifactFiles(receipt)
  exactFiles(readdirSync(dir), local ? files : [...files, "artifact.zip"])
  assert.equal(readFileSync(join(dir, "source-commit.txt"), "utf8").trim(), source)
  const ledger = readFileSync(join(dir, "SHA256SUMS"), "utf8").trim().split("\n")
  const index = JSON.parse(readFileSync(join(dir, "pack-index.json"), "utf8"))
  assert.equal(index.length, names.length)
  assert.equal(ledger.length, names.length)

  return names.map((name, position) => {
    const filename = files[position]
    const scoped = `@withseam/${name}`
    const path = join(dir, filename)
    const bytes = readFileSync(path)
    const hash = sha256(bytes)
    assert.ok(ledger.includes(`${hash}  ${filename}`), `SHA256SUMS does not match ${filename}`)
    if (hashes) assert.equal(hash, hashes[filename], `Reviewed SHA-256 mismatch for ${filename}`)
    const integrity = `sha512-${createHash("sha512").update(bytes).digest("base64")}`
    const record = index[position]
    assert.equal(record.name, scoped)
    assert.equal(record.version, version)
    assert.equal(record.filename, filename)
    assert.equal(record.size, bytes.length)
    assert.equal(record.integrity, integrity)

    const tar = (...args) => command("tar", args)
    const entries = tar("-tzf", path).toString().trim().split("\n")
    assert.ok(
      entries.every(
        (entry) =>
          /^package\/(?:LICENSE|README\.md|package\.json|dist\/(?:[\w-]+\/)*[\w.-]+\.(?:js|ts))$/.test(
            entry,
          ) && !entry.includes(".."),
      ),
      `Unexpected payload in ${filename}`,
    )
    const inventory = entries.map((entry) => entry.slice("package/".length))
    exactFiles(inventory, record.files)
    assert.ok(tar("-xOzf", path, "package/README.md").length > 0)
    assert.ok(tar("-xOzf", path, "package/LICENSE").toString().includes("MIT License"))
    const manifest = JSON.parse(tar("-xOzf", path, "package/package.json"))
    assert.equal(manifest.name, scoped)
    assert.equal(manifest.version, version)
    assert.equal(manifest.license, "MIT")
    assert.equal(manifest.type, "module")
    assert.ok(!manifest.private)
    assert.deepEqual(manifest.publishConfig, { access: "public", tag: distTag(version) })
    assert.deepEqual(manifest.files, ["dist"])
    assert.deepEqual(manifest.repository, {
      type: "git",
      url: `git+https://github.com/${repo}.git`,
      directory: `packages/${name}`,
    })
    assert.equal(manifest.homepage, `https://github.com/${repo}#readme`)
    assert.equal(manifest.bugs.url, `https://github.com/${repo}/issues`)
    assert.ok(manifest.engines.node?.includes("22"))
    if (name !== "prisma") assert.ok(manifest.exports["."])
    for (const entry of Object.values(manifest.exports)) {
      for (const target of [entry.types, entry.import]) {
        assert.ok(
          target?.startsWith("./dist/") && inventory.includes(target.slice(2)),
          `Missing export for ${scoped}`,
        )
      }
    }
    if (name === "prisma") {
      assert.deepEqual(manifest.bin, { "seam-prisma": "./dist/cli.js" })
      assert.ok(inventory.includes(manifest.bin["seam-prisma"].slice(2)))
    } else if (name === "cli") {
      assert.deepEqual(manifest.bin, { seam: "./dist/bin.js" })
      assert.ok(inventory.includes(manifest.bin.seam.slice(2)))
    } else {
      assert.equal(manifest.bin, undefined)
    }
    const dependencies = {
      ...manifest.dependencies,
      ...manifest.peerDependencies,
      ...manifest.optionalDependencies,
    }
    if (name === "core") assert.deepEqual(dependencies, {})
    for (const [dependency, range] of Object.entries(dependencies)) {
      assert.ok(
        !/^(?:workspace:|file:|link:|portal:|\/|\.)/.test(range) && !/^seam-/.test(dependency),
        `Unresolved dependency ${dependency} in ${scoped}`,
      )
      if (dependency.startsWith("@withseam/")) {
        assert.equal(range, version)
        assert.ok(
          names.slice(0, position).includes(dependency.slice("@withseam/".length)),
          `Dependency order for ${scoped} is invalid`,
        )
      }
    }
    console.log(`${scoped}@${version} ${bytes.length} bytes SHA-256 ${hash}`)
    return { name: scoped, version, path, hash, integrity }
  })
}
