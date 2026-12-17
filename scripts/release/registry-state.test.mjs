import assert from "node:assert/strict";
import test from "node:test";
import { verifyBootstrap } from "./registry-state.mjs";

const pkg = { name: "@withseam/core", version: "0.2.0-beta.0" };
const document = {
  versions: { "0.0.0-stage": { stub: true }, [pkg.version]: {} },
  "dist-tags": { latest: "0.0.0-stage", beta: pkg.version },
};

test("npm's public staging placeholder is allowed even after beta approval", () => {
  assert.doesNotThrow(() => verifyBootstrap(document, pkg));
});

test("the beta cannot occupy latest and a placeholder must be an npm stub", () => {
  assert.throws(
    () => verifyBootstrap({ ...document, "dist-tags": { latest: pkg.version } }, pkg),
    /latest/,
  );
  assert.throws(
    () =>
      verifyBootstrap(
        {
          ...document,
          versions: { "0.0.0-stage": {}, [pkg.version]: {} },
        },
        pkg,
      ),
    /latest/,
  );
});
