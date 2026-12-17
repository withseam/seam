import assert from "node:assert/strict";

export function verifyBootstrap(packument, pkg) {
  const versions = packument.versions ?? {};
  const tags = packument["dist-tags"] ?? {};
  const placeholder = versions["0.0.0-stage"]?.stub === true;
  assert.ok(
    tags.latest === undefined || (tags.latest === "0.0.0-stage" && placeholder),
    `Unexpected latest tag on ${pkg.name}`,
  );
  assert.ok(
    Object.keys(versions).every(
      (version) => version === pkg.version || (version === "0.0.0-stage" && placeholder),
    ),
    `Unexpected published versions on ${pkg.name}`,
  );
}
