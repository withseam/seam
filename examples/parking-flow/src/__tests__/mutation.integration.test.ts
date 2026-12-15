/**
 * Mutation testing with business-meaningful mutants (app.ts `Mutant`): each
 * is a plausible bug, switched on in the real app.
 *
 * A mutant counts as detected only for the intended reason: Seam reports a
 * contract violation at the rows the bug corrupts. A crash, a rejected
 * request, a failed setup or a timeout is not a detection, and fails this
 * test. Each method (the example flow, the properties and the model) is
 * checked separately.
 *
 * A detected mutant shows that these tests would catch that bug; it says
 * nothing about bugs no mutant represents, and a mutation score is not a
 * proof that the business rules are right. These are manual mutants;
 * automated mutation testing (Stryker) mutates code mechanically and is a
 * separate measurement.
 */

import fc from "fast-check"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import type { Mutant } from "../app.js"
import { available, openHarness, type Harness } from "./harness.js"
import {
  commands,
  exampleFlow,
  flows,
  historyCommands,
  historyFlows,
  runFlow,
  runModel,
  type Outcome,
} from "./flows.js"

/** For each mutant, a contract path its corruption must show at. */
const EXPECTED: Readonly<Record<Mutant, RegExp>> = {
  "first-space": /^prospect\d+\.space_id$/,
  "ignore-reproposal": /^proposal\d+(\.status|\.space_id|Mail(\.text)?)?$/,
  "other-customer": /^bystanderProposal\.status$/,
  "insert-not-update": /^(proposal\d+|bystanderProposal)\.status$/,
  "skip-mail": /^proposal\d+Mail$/,
  "stale-cache": /^prospect\d+\.space_id$/,
}

describe.skipIf(!available)("parking flow, mutation testing", () => {
  let h: Harness
  beforeAll(async () => {
    h = await openHarness()
  })
  afterAll(async () => {
    await h?.useApp()
    await h?.close()
  })

  /** The first failing outcome of a property, or "passed". */
  async function firstFailure<T>(
    arb: fc.Arbitrary<T>,
    examples: T[],
    run: (v: T) => Promise<Outcome>,
    seed: number,
  ) {
    let failure: Outcome = { kind: "passed" }
    await fc.check(
      fc.asyncProperty(arb, async (value) => {
        const outcome = await run(value)
        if (outcome.kind !== "passed" && failure.kind === "passed") failure = outcome
        return outcome.kind === "passed"
      }),
      { numRuns: 25, seed, examples: examples.map((e) => [e]), endOnFailure: true },
    )
    return failure
  }

  for (const [mutant, path] of Object.entries(EXPECTED) as [Mutant, RegExp][]) {
    test(`the "${mutant}" mutant is detected as a contract violation by every method`, async () => {
      await h.useApp(mutant)
      const outcomes = {
        example: await runFlow(h, exampleFlow),
        property: await firstFailure(flows, historyFlows, (f) => runFlow(h, f), 20261215),
        model: await firstFailure(commands, historyCommands, (c) => runModel(h, c), 20261216),
      }
      for (const [method, outcome] of Object.entries(outcomes)) {
        expect(outcome.kind, `${mutant} / ${method}: ${JSON.stringify(outcome)}`).toBe("contract")
        const paths = outcome.kind === "contract" ? outcome.paths : []
        expect(
          paths.some((p) => path.test(p)),
          `${mutant} / ${method} failed at ${paths.join(", ")}`,
        ).toBe(true)
      }
    }, 120_000)
  }
})
