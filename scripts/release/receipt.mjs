import assert from "node:assert/strict"

function fromEnv(env) {
  return {
    source: env.RELEASE_SOURCE,
    version: env.RELEASE_VERSION,
    artifact: env.RELEASE_ARTIFACT,
    digest: env.RELEASE_DIGEST?.replace(/^sha256:/, ""),
  }
}

// The first beta is pinned to its reviewed receipt and is chosen with
// RELEASE_VERSION. Every other release is the artifact of a Release run:
// CI passes its own run's artifact, and maintainer commands default to the
// newest run on main.
export function selectReceipt(mode, env, first, { local = false, latest } = {}) {
  const automated = mode === "ci-stage"
  if (!automated && env.RELEASE_VERSION === first.version) {
    for (const field of ["source", "artifact", "digest"]) {
      const value = fromEnv(env)[field]
      assert.ok(
        value === undefined || value === first[field],
        `First beta approval differs for ${field}`,
      )
    }
    return first
  }
  if (automated) assert.ok(env.RELEASE_VERSION, "CI must pass its release artifact")
  // A local directory carries no approval to compare against.
  assert.ok(!local, `--local audits only the first beta (RELEASE_VERSION=${first.version})`)
  if (!automated) {
    assert.ok(
      ["staged", "public", "audit"].includes(mode),
      "Stage releases with the Release workflow",
    )
  }
  const receipt = fromEnv(env.RELEASE_VERSION ? env : latest())
  assert.notEqual(
    receipt.version,
    first.version,
    "The first beta uses the owner session for staging",
  )
  return receipt
}
