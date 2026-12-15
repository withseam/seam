/**
 * Model-based testing with fast-check commands.
 *
 * The model is deliberately small and independent of the database: which
 * space each customer was last proposed and whether they registered (the
 * contract builder's FlowState). It does not reimplement the schema. Each
 * command runs against the real app, then the next state is verified with
 * the previous run's snapshot as `before`, so every step is a checked
 * transition: rows the step must not touch keep their observed values.
 */

import fc from "fast-check"
import { afterAll, beforeAll, describe, test } from "vitest"
import { available, openHarness, type Harness } from "./harness.js"
import { commands, runModel } from "./flows.js"

describe.skipIf(!available)("parking flow, model-based", () => {
  let h: Harness
  beforeAll(async () => {
    h = await openHarness()
  })
  afterAll(async () => h?.close())

  test("every reachable sequence of steps is a checked transition", async () => {
    await fc.assert(
      fc.asyncProperty(commands, (cmds) => runModel(h, cmds)),
      { numRuns: 50, seed: 20261216 },
    )
  }, 120_000)
})
