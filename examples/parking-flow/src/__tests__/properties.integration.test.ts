/**
 * Property-based testing with fast-check. The lot size, the customers, the
 * bystander and an interleaved sequence of proposals, registrations and
 * requests the app must reject all vary. The property: after any such flow,
 * the state satisfies the contract built from what the test did. No id is
 * hard-coded; the manifest's references tie every row to the entries the
 * test chose.
 *
 * The constructed histories always run first (fast-check `examples`), and
 * the suite asserts that every important history was reached, so coverage
 * does not depend on the seed or the run count. To reproduce a failure, pass
 * the printed `seed` and `path` to `fc.assert`; the counterexample shown is
 * already shrunk.
 */

import fc from "fast-check"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { available, openHarness, type Harness } from "./harness.js"
import { Coverage, flows, historyFlows, runFlow } from "./flows.js"

describe.skipIf(!available)("parking flow, property-based", () => {
  let h: Harness
  beforeAll(async () => {
    h = await openHarness()
  })
  afterAll(async () => h?.close())

  test("every flow leaves the state its contract describes", async () => {
    const coverage = new Coverage()
    await fc.assert(
      fc.asyncProperty(flows, async (flow) => {
        coverage.record(flow.world, flow.steps)
        expect(await runFlow(h, flow)).toEqual({ kind: "passed" })
      }),
      { numRuns: 25, seed: 20261215, examples: historyFlows.map((f) => [f]) },
    )
    console.info("property-based coverage", coverage.summary())
    expect(coverage.missing()).toEqual([])
  }, 120_000)
})
