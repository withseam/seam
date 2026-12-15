/**
 * Model-based testing with fast-check commands.
 *
 * The model is deliberately small and independent of the database: which
 * space each customer was last proposed and whether they registered (the
 * contract builder's FlowState). It does not reimplement the schema. Each
 * command checks its business precondition, runs against the real app, and
 * the next state is verified with the previous run's snapshot as `before`,
 * so every step is a checked transition: rows the step must not touch keep
 * their observed values.
 *
 * The constructed histories always run first, and the suite asserts that
 * every important history was reached. Commands skipped by a precondition
 * are counted. A failure prints the seed, the replay path and the shrunk
 * command sequence.
 */

import fc from "fast-check"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { available, openHarness, type Harness } from "./harness.js"
import { Coverage, commands, historyCommands, runModel } from "./flows.js"

describe.skipIf(!available)("parking flow, model-based", () => {
  let h: Harness
  beforeAll(async () => {
    h = await openHarness()
  })
  afterAll(async () => h?.close())

  test("every reachable sequence of steps is a checked transition", async () => {
    const coverage = new Coverage()
    await fc.assert(
      fc.asyncProperty(commands, async (cmds) => {
        expect(await runModel(h, cmds, coverage)).toEqual({ kind: "passed" })
      }),
      { numRuns: 25, seed: 20261216, examples: historyCommands.map((c) => [c]) },
    )
    console.info("model-based coverage", coverage.summary())
    expect(coverage.missing()).toEqual([])
  }, 120_000)
})
