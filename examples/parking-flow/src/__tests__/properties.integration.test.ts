/**
 * Property-based testing with fast-check. The lot size, the customers, the
 * bystander, which spaces are proposed to whom, how often, and who registers
 * all vary. The property: after any such flow, the state satisfies the
 * contract built from what the test did. No id is hard-coded; the manifest's
 * references tie every row to the entries the test chose.
 *
 * A failure prints the seed and a shrunk counterexample.
 */

import fc from "fast-check"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { available, openHarness, type Harness } from "./harness.js"
import { flows, runFlow } from "./flows.js"

describe.skipIf(!available)("parking flow, property-based", () => {
  let h: Harness
  beforeAll(async () => {
    h = await openHarness()
  })
  afterAll(async () => h?.close())

  test("every flow leaves the state its contract describes", async () => {
    await fc.assert(
      fc.asyncProperty(flows, async (flow) => {
        expect(await runFlow(h, flow)).toEqual([])
      }),
      { numRuns: 25, seed: 20261215 },
    )
  }, 120_000)
})
