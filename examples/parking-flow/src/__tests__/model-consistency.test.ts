/**
 * The contract builder itself: applying steps all at once and one at a time
 * must describe the same business state. This checks the model, not the app,
 * and needs no database.
 *
 * Only business facts are compared (each customer's active and registered
 * space, how many proposals each received, each proposal's final status), not
 * the internal representation: layers, entry order and event windows differ
 * on purpose between the two ways.
 */

import fc from "fast-check"
import { describe, expect, test } from "vitest"
import { after, start, type FlowState, type Step, type World } from "../manifests.js"
import { flows } from "./flows.js"

/** The business facts a state describes. */
function business(state: FlowState) {
  const status = (key: string) => {
    // A status is always declared as a literal.
    return (state.manifest.entries.get(key)!.fields.get("status")!.expr as { value?: unknown })
      .value
  }
  const proposals = [...state.manifest.entries.keys()].filter((k) =>
    /^proposal\d+$|^bystanderProposal$/.test(k),
  )
  return {
    active: Object.fromEntries([...state.active].map(([c, a]) => [c, a.space])),
    registered: Object.fromEntries([...state.registered].map(([c, r]) => [c, r.space])),
    proposals: state.proposals,
    // Proposals per customer, read from each proposal's customer reference.
    perCustomer: proposals.reduce<Record<string, number>>((counts, k) => {
      const ref = state.manifest.entries.get(k)!.fields.get("customer_id")!.expr as {
        entry?: string
      }
      counts[ref.entry!] = (counts[ref.entry!] ?? 0) + 1
      return counts
    }, {}),
    statuses: Object.fromEntries(proposals.map((k) => [k, status(k)])),
  }
}

describe("the contract builder", () => {
  test("all steps at once and one step at a time describe the same business state", () => {
    fc.assert(
      fc.property(flows, ({ world, steps }: { world: World; steps: readonly Step[] }) => {
        const initial = start(world)
        const together = after(initial, "together", world, steps)
        const stepwise = steps.reduce(
          (state, step, i) => after(state, `step${i}`, world, [step]),
          initial,
        )
        expect(business(together)).toEqual(business(stepwise))
      }),
      { numRuns: 300, seed: 20261217 },
    )
  })
})
