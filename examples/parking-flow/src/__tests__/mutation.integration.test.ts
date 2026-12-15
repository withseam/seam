/**
 * Mutation testing with business-meaningful mutants (app.ts `Mutant`): each
 * is a plausible bug, switched on in the real app. Every mutant must be
 * detected by the example flow, the properties and the model.
 *
 * A detected mutant shows that these tests would catch that bug; it says
 * nothing about bugs no mutant represents, and a mutation score is not a
 * proof that the business rules are right.
 */

import fc from "fast-check"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import type { Mutant } from "../app.js"
import { available, openHarness, type Harness } from "./harness.js"
import { commands, exampleFlow, flows, runFlow, runModel } from "./flows.js"

const MUTANTS: readonly Mutant[] = [
  "first-space",
  "ignore-reproposal",
  "other-customer",
  "insert-not-update",
  "skip-mail",
  "stale-cache",
]

describe.skipIf(!available)("parking flow, mutation testing", () => {
  let h: Harness
  beforeAll(async () => {
    h = await openHarness()
  })
  afterAll(async () => {
    await h?.useApp()
    await h?.close()
  })

  for (const mutant of MUTANTS) {
    test(`the "${mutant}" mutant is detected`, async () => {
      await h.useApp(mutant)
      const example = (await runFlow(h, exampleFlow)).length > 0
      const property = (
        await fc.check(
          fc.asyncProperty(flows, async (flow) => {
            expect(await runFlow(h, flow)).toEqual([])
          }),
          { numRuns: 25, seed: 20261215 },
        )
      ).failed
      const model = (
        await fc.check(
          fc.asyncProperty(commands, (cmds) => runModel(h, cmds)),
          { numRuns: 50, seed: 20261216 },
        )
      ).failed
      expect({ mutant, example, property, model }).toEqual({
        mutant,
        example: true,
        property: true,
        model: true,
      })
    }, 120_000)
  }
})
