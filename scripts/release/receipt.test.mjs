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
const latest = () => env(stable)
const unused = () => assert.fail("The newest Release run must not be looked up")

test("maintainer commands default to the newest Release run", () => {
  for (const mode of ["staged", "public", "audit"]) {
    assert.deepEqual(selectReceipt(mode, {}, first, { latest }), stable)
  }
  for (const mode of ["verify", "stage"]) {
    assert.throws(() => selectReceipt(mode, {}, first, { latest: unused }), /Release workflow/)
  }
})

test("CI stages only its own run's artifact, never the newest run or the first beta", () => {
  assert.deepEqual(selectReceipt("ci-stage", env(stable), first, { latest: unused }), stable)
  assert.throws(() => selectReceipt("ci-stage", {}, first, { latest }), /CI must pass/)
  assert.throws(() => selectReceipt("ci-stage", env(first), first, { latest }), /owner session/)
})

test("GitHub's sha256: digest prefix is accepted", () => {
  const prefixed = { ...env(stable), RELEASE_DIGEST: `sha256:${stable.digest}` }
  assert.deepEqual(selectReceipt("ci-stage", prefixed, first), stable)
})

test("the first beta is chosen by version and must match its pinned receipt", () => {
  for (const mode of ["verify", "stage", "staged", "public", "audit"]) {
    const selected = selectReceipt(mode, { RELEASE_VERSION: first.version }, first, {
      latest: unused,
    })
    assert.equal(selected, first)
  }
  assert.equal(selectReceipt("public", env(first), first), first)
  assert.throws(
    () => selectReceipt("public", env({ ...first, digest: "e".repeat(64) }), first),
    /digest/,
  )
})

test("a local directory cannot stand in for a later release's approval", () => {
  assert.equal(
    selectReceipt("audit", { RELEASE_VERSION: first.version }, first, { local: true }),
    first,
  )
  assert.throws(
    () => selectReceipt("audit", env(stable), first, { local: true }),
    /--local audits only the first beta/,
  )
  assert.throws(
    () => selectReceipt("audit", {}, first, { local: true, latest }),
    /--local audits only the first beta/,
  )
})
