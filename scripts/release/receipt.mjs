import assert from "node:assert/strict"
import { packages } from "./archives.mjs"

// The first beta is pinned to its reviewed receipt. Later releases are
// approved by the Actions artifact named in the RELEASE_* variables.
export function selectReceipt(mode, env, first, { local = false } = {}) {
  const automated = mode === "ci-check" || mode === "ci-stage"
  if (!automated && !env.RELEASE_VERSION) return first
  const receipt = {
    source: env.RELEASE_SOURCE,
    version: env.RELEASE_VERSION,
    artifact: env.RELEASE_ARTIFACT,
    digest: env.RELEASE_DIGEST,
  }
  if (receipt.version === first.version) {
    if (automated)
      assert.equal(mode, "ci-check", "The first beta uses the owner session for staging")
    for (const field of ["source", "artifact", "digest"]) {
      assert.equal(receipt[field], first[field], `First beta approval differs for ${field}`)
    }
    return first
  }
  // A local directory carries no approval to compare against.
  assert.ok(!local, "--local audits only the first beta receipt")
  if (!automated) {
    assert.ok(
      ["staged", "public", "audit"].includes(mode),
      "Stage later releases with the Stage an npm release workflow",
    )
  }
  if (mode === "staged") {
    assert.ok(packages.includes(env.RELEASE_PACKAGE), "Choose an allowlisted package")
  }
  return receipt
}
