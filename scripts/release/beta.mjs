import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { parseArgs } from "node:util"
import {
  command,
  distTag,
  registry,
  sha256,
  unpack,
  verifyArchives,
  verifyGitHub,
} from "./archives.mjs"

import { selectReceipt } from "./receipt.mjs"
import { verifyBootstrap } from "./registry-state.mjs"

const first = JSON.parse(readFileSync(new URL("./first-beta.json", import.meta.url)))
const cliVersion = "11.21.3"

function npm(cwd, args) {
  return command("npm", [...args, `--registry=${registry}`, "--workspaces=false"], cwd)
    .toString()
    .trim()
}

function verifyNpm(cwd, owner) {
  const [major, minor] = process.versions.node.split(".").map(Number)
  assert.ok((major === 22 && minor >= 14) || major === 24, "Use Node 24 or Node 22.14+")
  assert.equal(npm(cwd, ["--version"]), cliVersion, `Use npm ${cliVersion}`)
  assert.ok(
    ["undefined", registry, registry.slice(0, -1)].includes(
      npm(cwd, ["config", "get", "@withseam:registry"]),
    ),
    "The @withseam scope is configured for a different registry",
  )
  if (owner) {
    const user = npm(cwd, ["whoami"])
    assert.match(user, /^[a-z\d][a-z\d._-]*$/i)
    const membership = JSON.parse(npm(cwd, ["org", "ls", "withseam", user, "--json"]))
    assert.ok(
      ["owner", "admin"].includes(membership[user]),
      "The npm account must administer the withseam organization",
    )
    console.log(`Verified npm organization access for ${user}`)
  }
}

function publicUrl(address) {
  const url = new URL(address, registry)
  assert.equal(url.origin, registry.slice(0, -1), "Unexpected registry URL")
  assert.ok(!url.username && !url.password)
  return url
}

async function registryResponse(path) {
  return fetch(publicUrl(path), { redirect: "error", signal: AbortSignal.timeout(30_000) })
}

async function publicState(pkg, bootstrap) {
  const response = await registryResponse(encodeURIComponent(pkg.name))
  if (response.status === 404) return "unused"
  assert.ok(response.ok, `Registry lookup for ${pkg.name} failed with HTTP ${response.status}`)
  const document = await response.json()
  const versions = document.versions ?? {}
  const tags = document["dist-tags"] ?? {}
  if (bootstrap) verifyBootstrap(document, pkg)
  const published = versions[pkg.version]
  if (!published) {
    return bootstrap ? "placeholder" : "existing"
  }
  const tag = distTag(pkg.version)
  assert.equal(tags[tag], pkg.version, `The ${tag} tag on ${pkg.name} differs from approval`)
  assert.equal(
    published.dist.integrity,
    pkg.integrity,
    `Published integrity differs for ${pkg.name}`,
  )
  const download = await registryResponse(published.dist.tarball)
  assert.ok(download.ok, `Published tarball for ${pkg.name} returned HTTP ${download.status}`)
  assert.equal(
    sha256(Buffer.from(await download.arrayBuffer())),
    pkg.hash,
    `Published bytes differ for ${pkg.name}`,
  )
  return "published"
}

function stagedMatches(cwd, pkg) {
  const list = JSON.parse(npm(cwd, ["stage", "list", pkg.name, "--json"]))
  assert.ok(Array.isArray(list), "Unexpected npm stage list result")
  return list.filter((item) => item.packageName === pkg.name && item.version === pkg.version)
}

function verifyStaged(cwd, pkg, id) {
  assert.match(id, /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i, "Unexpected npm stage ID")
  const details = JSON.parse(npm(cwd, ["stage", "view", id, "--json"]))
  assert.equal(details.id, id)
  assert.equal(details.packageName, pkg.name)
  assert.equal(details.version, pkg.version)
  assert.equal(details.tag, distTag(pkg.version))
  const download = mkdtempSync(join(cwd, "stage-"))
  try {
    npm(download, ["stage", "download", id, "--json", "--ignore-scripts"])
    const files = readdirSync(download)
    assert.ok(files.length === 1 && files[0].endsWith(".tgz"), "Expected one staged tarball")
    assert.equal(
      sha256(readFileSync(join(download, files[0]))),
      pkg.hash,
      `Staged bytes differ for ${pkg.name}`,
    )
  } finally {
    rmSync(download, { recursive: true, force: true })
  }
  console.log(`${pkg.name} staged SHA-256 verified. Approval ID: ${id}`)
}

function submit(cwd, pkg, dryRun, provenance) {
  const args = [
    "stage",
    "publish",
    pkg.path,
    `--tag=${distTag(pkg.version)}`,
    "--access=public",
    "--ignore-scripts",
    "--json",
    `--provenance=${provenance}`,
    "--force=false",
  ]
  if (dryRun) args.push("--dry-run", "--offline")
  try {
    const output = JSON.parse(npm(cwd, args))
    if (!dryRun) return output[pkg.name].stageId
  } catch (error) {
    throw new Error(
      `${pkg.name}: ${error.message}.${
        dryRun ? "" : " Reconcile with npm stage list before submitting again."
      }`,
    )
  }
}

async function ownerBatch(cwd, candidates, mode, bootstrap) {
  const pending = []
  const approvals = []
  for (const pkg of candidates) {
    const state = await publicState(pkg, bootstrap)
    if (state === "published") {
      console.log(`${pkg.name} published bytes and dist-tag verified`)
      continue
    }
    if (mode === "public") throw new Error(`${pkg.name}@${pkg.version} is not publicly available`)
    const staged = stagedMatches(cwd, pkg)
    assert.ok(staged.length <= 1, `Multiple staging records for ${pkg.name}`)
    if (staged.length === 1) {
      verifyStaged(cwd, pkg, staged[0].id)
      approvals.push(staged[0].id)
      continue
    }
    assert.equal(
      state,
      bootstrap ? "unused" : "existing",
      `Investigate the npm reservation for ${pkg.name} before proceeding`,
    )
    console.log(`${pkg.name} is available`)
    pending.push(pkg)
  }

  if (mode === "staged") {
    if (approvals.length) {
      console.log("Approve in this order:")
      for (const id of approvals) console.log(`npm stage approve ${id} --registry=${registry}`)
    }
    assert.equal(pending.length, 0, "Some candidates are still awaiting submission")
  }
  for (const pkg of pending) {
    if (mode === "verify") {
      submit(cwd, pkg, true, false)
    } else if (mode === "stage") {
      const id = submit(cwd, pkg, false, false)
      verifyStaged(cwd, pkg, id)
    }
  }
  if (mode === "verify") console.log(`Dry-run passed for ${pending.length} unsubmitted packages`)
}

async function run() {
  const { values: flags, positionals } = parseArgs({
    allowPositionals: true,
    options: { zip: { type: "string" }, local: { type: "string" } },
  })
  const [mode = "verify", ...rest] = positionals
  const automated = mode === "ci-check" || mode === "ci-stage"
  assert.ok(
    ["verify", "stage", "staged", "public", "audit", "ci-check", "ci-stage"].includes(mode) &&
      !rest.length,
    "Usage: node scripts/release/beta.mjs [verify|stage|staged|public|audit] [--zip FILE | --local DIRECTORY]",
  )
  assert.ok(
    !flags.local || (mode === "audit" && !flags.zip),
    "--local is available for artifact-only audit",
  )
  const receipt = selectReceipt(mode, process.env, first, { local: Boolean(flags.local) })

  if (automated) {
    assert.equal(process.env.GITHUB_REPOSITORY, "withseam/seam")
    assert.equal(process.env.GITHUB_REF, "refs/heads/main")
    assert.equal(process.env.GITHUB_EVENT_NAME, "workflow_dispatch")
    if (receipt !== first) {
      assert.equal(
        process.env.GITHUB_SHA,
        receipt.source,
        "Dispatch the workflow on the approved source commit for provenance",
      )
    }
    assert.ok(!flags.zip, "CI must download the approved artifact directly from GitHub")
    if (mode === "ci-stage")
      assert.equal(process.env.SEAM_NPM_STAGE_ENABLED, "true", "Staging is disabled")
  }
  if (!flags.local) verifyGitHub(receipt)
  const work = mkdtempSync(join(tmpdir(), "seam-beta-"))
  try {
    if (!flags.local) unpack(receipt, work, flags.zip)
    const candidates = verifyArchives(
      receipt,
      flags.local ? resolve(flags.local) : work,
      Boolean(flags.local),
    )
    if (mode === "audit") return
    verifyNpm(work, !automated && mode !== "public")
    if (!automated) {
      await ownerBatch(work, candidates, mode, receipt === first)
      return
    }

    if (receipt === first) {
      for (const pkg of candidates) {
        console.log(`${pkg.name} registry state: ${await publicState(pkg, true)}`)
        submit(work, pkg, true, false)
      }
      console.log("First beta archive comparison and offline staging rehearsal passed")
      return
    }

    // The OIDC identity can stage but cannot read staged records back. Published
    // packages are skipped, so a fresh run resumes after the maintainer approves.
    for (const pkg of candidates) {
      const state = await publicState(pkg, false)
      if (state === "published") {
        console.log(`${pkg.name} published bytes and dist-tag verified`)
        continue
      }
      assert.equal(
        state,
        "existing",
        "Register Trusted Publishing on an existing public package first",
      )
      if (mode === "ci-check") {
        submit(work, pkg, true, false)
        console.log(`${pkg.name} staging dry run passed`)
        continue
      }
      const id = submit(work, pkg, false, true)
      assert.match(
        String(id),
        /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i,
        `${pkg.name}: unexpected npm stage ID. Reconcile with npm stage list before submitting again.`,
      )
      console.log(`${pkg.name} submitted. Stage ID: ${id}`)
    }
    if (mode === "ci-stage")
      console.log("Verify the staged tarballs with the maintainer account before approving them")
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

run().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
