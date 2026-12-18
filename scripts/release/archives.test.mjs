import assert from "node:assert/strict"
import test from "node:test"
import { distTag } from "./archives.mjs"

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
