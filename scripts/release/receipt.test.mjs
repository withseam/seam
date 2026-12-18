import assert from "node:assert/strict"
import test from "node:test"
import { selectReceipt } from "./receipt.mjs"

const first = {
  source: "a".repeat(40),
  version: "0.2.0-beta.0",
  artifact: "1",
  digest: "b".repeat(64),
}
const env = (receipt) => ({
  RELEASE_SOURCE: receipt.source,
  RELEASE_VERSION: receipt.version,
  RELEASE_ARTIFACT: receipt.artifact,
  RELEASE_DIGEST: receipt.digest,
})
const stable = { source: "c".repeat(40), version: "0.2.0", artifact: "2", digest: "d".repeat(64) }

test("the owner session defaults to the pinned first beta", () => {
  for (const mode of ["verify", "stage", "staged", "public", "audit"]) {
    assert.equal(selectReceipt(mode, {}, first), first)
  }
})

test("a first beta approval must match the pinned receipt", () => {
  assert.equal(selectReceipt("public", env(first), first), first)
  assert.equal(selectReceipt("ci-check", env(first), first), first)
  assert.throws(
    () => selectReceipt("public", env({ ...first, digest: "e".repeat(64) }), first),
    /digest/,
  )
  assert.throws(() => selectReceipt("ci-stage", env(first), first), /owner session/)
})

test("a later release uses the approved artifact and stages only through the workflow", () => {
  for (const mode of ["ci-check", "ci-stage", "staged", "public", "audit"]) {
    assert.deepEqual(
      selectReceipt(mode, { ...env(stable), RELEASE_PACKAGE: "core" }, first),
      stable,
    )
  }
  for (const mode of ["verify", "stage"]) {
    assert.throws(() => selectReceipt(mode, env(stable), first), /Stage an npm release workflow/)
  }
})

test("a local directory cannot stand in for a later release's approval", () => {
  assert.equal(selectReceipt("audit", {}, first, { local: true }), first)
  assert.equal(selectReceipt("audit", env(first), first, { local: true }), first)
  assert.throws(
    () => selectReceipt("audit", env(stable), first, { local: true }),
    /--local audits only the first beta receipt/,
  )
})

test("a later release's staged readback names one allowlisted package", () => {
  assert.throws(() => selectReceipt("staged", env(stable), first), /allowlisted/)
  assert.throws(
    () => selectReceipt("staged", { ...env(stable), RELEASE_PACKAGE: "drizzle-seam" }, first),
    /allowlisted/,
  )
  assert.deepEqual(
    selectReceipt("staged", { ...env(stable), RELEASE_PACKAGE: "core" }, first),
    stable,
  )
})
