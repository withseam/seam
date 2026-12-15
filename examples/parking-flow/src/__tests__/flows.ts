/**
 * Generators and runners shared by the property-based, model-based and
 * mutation tests. Not a test file: importing it registers no tests.
 */

import fc from "fast-check"
import { expect } from "vitest"
import type { Snapshot } from "seam-core"
import { after, start, type FlowState, type Step, type World } from "../manifests.js"
import type { Harness } from "./harness.js"

/** Alice and Bob; Bob already holds an active proposal for N3. */
export const exampleWorld: World = {
  spaces: ["N1", "N2", "N3"],
  customers: ["Alice", "Bob"],
  bystander: { customer: 1, space: 2 },
}

/** Alice is proposed N1, then N2, and registers. */
export const exampleFlow = {
  world: exampleWorld,
  steps: [
    { propose: { customer: 0, space: 0 } },
    { propose: { customer: 0, space: 1 } },
    { register: 0 },
  ] as readonly Step[],
}

/** A world and the steps a flow takes in it. */
export const flows = fc
  .record({ spaces: fc.integer({ min: 1, max: 4 }), customers: fc.integer({ min: 1, max: 3 }) })
  .chain(({ spaces, customers }) =>
    fc.record({
      world: fc.record({
        spaces: fc.constant(Array.from({ length: spaces }, (_, i) => `N${i + 1}`)),
        customers: fc.constant(["Alice", "Bob", "Carol"].slice(0, customers)),
        bystander: fc.option(
          fc.record({
            customer: fc.integer({ min: 0, max: customers - 1 }),
            space: fc.integer({ min: 0, max: spaces - 1 }),
          }),
          { nil: undefined },
        ),
      }) as fc.Arbitrary<World>,
      proposals: fc.array(
        fc.record({
          customer: fc.integer({ min: 0, max: customers - 1 }),
          space: fc.integer({ min: 0, max: spaces - 1 }),
        }),
        { minLength: 1, maxLength: 4 },
      ),
      registrations: fc.array(fc.integer({ min: 0, max: customers - 1 }), { maxLength: 3 }),
    }),
  )
  .map(({ world, proposals, registrations }) => {
    // Only customers with an active proposal can register.
    const proposed = new Set([
      ...proposals.map((p) => p.customer),
      ...(world.bystander ? [world.bystander.customer] : []),
    ])
    const steps: Step[] = [
      ...proposals.map((p) => ({ propose: p })),
      ...registrations.filter((c) => proposed.has(c)).map((c) => ({ register: c })),
    ]
    return { world, steps }
  })

/** Runs one flow against the app and verifies the contract; returns the failures. */
export async function runFlow(h: Harness, flow: { world: World; steps: readonly Step[] }) {
  await h.reset()
  const initial = start(flow.world)
  const fixture = await h.seam.setup(initial.manifest)
  const window = await h.perform(fixture, flow.steps)
  const expected = after(initial, "flow", flow.world, flow.steps)
  return (await h.seam.verify(expected.manifest, { before: fixture, window })).failures
}

const world = exampleWorld

interface Model {
  state: FlowState
  steps: number
}
interface Real {
  h: Harness
  snapshot: Snapshot
}

/** Performs one step, then verifies the transition from the previous snapshot. */
async function transition(model: Model, real: Real, step: Step) {
  const next = after(model.state, `step${++model.steps}`, world, [step])
  const window = await real.h.perform(real.snapshot, [step])
  const result = await real.h.seam.verify(next.manifest, { before: real.snapshot, window })
  expect(result.failures).toEqual([])
  model.state = next
  real.snapshot = result.snapshot
}

class Propose implements fc.AsyncCommand<Model, Real> {
  constructor(
    readonly customer: number,
    readonly space: number,
  ) {}
  check() {
    return true
  }
  run(model: Model, real: Real) {
    return transition(model, real, { propose: { customer: this.customer, space: this.space } })
  }
  toString() {
    return `propose(${world.customers[this.customer]}, ${world.spaces[this.space]})`
  }
}

class Register implements fc.AsyncCommand<Model, Real> {
  constructor(readonly customer: number) {}
  /** Only a customer with an active proposal can register. */
  check(model: Readonly<Model>) {
    return model.state.active.has(this.customer)
  }
  run(model: Model, real: Real) {
    return transition(model, real, { register: this.customer })
  }
  toString() {
    return `register(${world.customers[this.customer]})`
  }
}

export const commands = fc.commands(
  [
    fc
      .record({
        customer: fc.integer({ min: 0, max: world.customers.length - 1 }),
        space: fc.integer({ min: 0, max: world.spaces.length - 1 }),
      })
      .map(({ customer, space }) => new Propose(customer, space)),
    fc.integer({ min: 0, max: world.customers.length - 1 }).map((c) => new Register(c)),
  ],
  { maxCommands: 8 },
)

/** Runs a command sequence from a fresh fixture; throws on the first failed transition. */
export async function runModel(h: Harness, cmds: Iterable<fc.AsyncCommand<Model, Real>>) {
  await h.reset()
  const initial = start(world)
  const snapshot = await h.seam.setup(initial.manifest)
  await fc.asyncModelRun(
    () => ({ model: { state: initial, steps: 0 }, real: { h, snapshot } }),
    cmds,
  )
}
