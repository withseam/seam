/**
 * Generators, histories, coverage and runners shared by the property-based,
 * model-based and mutation tests. Not a test file: importing it registers no
 * tests.
 *
 * Important histories are not left to chance. Each is a constructed history
 * that both PBT and MBT always run (fast-check `examples`), and `classify`
 * labels which important histories a run actually reached, so a suite can
 * assert its coverage instead of trusting the run count or the seed.
 */

import fc from "fast-check"
import { SetupError, type Failure, type Snapshot } from "seam-core"
import { after, start, type FlowState, type Step, type World } from "../manifests.js"
import type { Harness } from "./harness.js"

/** Alice and Bob; Bob already holds an active proposal for N3. */
export const exampleWorld: World = {
  spaces: ["N1", "N2", "N3"],
  customers: ["Alice", "Bob"],
  bystander: { customer: 1, space: 2 },
}
const [ALICE, BOB] = [0, 1]
const [N1, N2] = [0, 1]
const P = (customer: number, space: number): Step => ({ propose: { customer, space } })
const R = (customer: number): Step => ({ register: customer })

/** Alice is proposed N1, then N2, and registers. */
export const exampleFlow = { world: exampleWorld, steps: [P(ALICE, N1), P(ALICE, N2), R(ALICE)] }

/** Histories that must always be checked, in the example world. */
export const HISTORIES: readonly { readonly name: string; readonly steps: readonly Step[] }[] = [
  { name: "re-proposed elsewhere, then registered", steps: exampleFlow.steps },
  { name: "re-proposed the same space", steps: [P(ALICE, N1), P(ALICE, N1), R(ALICE)] },
  {
    name: "customers interleaved",
    steps: [P(ALICE, N1), P(BOB, N1), P(ALICE, N2), R(BOB), R(ALICE)],
  },
  { name: "every operation repeated", steps: [P(ALICE, N2), P(ALICE, N2), R(ALICE), R(ALICE)] },
  {
    name: "rejected requests change nothing",
    steps: [
      { rejected: { register: ALICE } },
      { rejected: { proposeUnknownSpace: ALICE } },
      P(ALICE, N1),
      R(ALICE),
    ],
  },
  { name: "the bystander re-proposed", steps: [P(BOB, N1), R(BOB)] },
]

// ---------------------------------------------------------------------------
// Coverage

/** Labels of the important histories a run reached. */
export type Label =
  | "repeated proposal to one customer"
  | "registered after a re-proposal elsewhere"
  | "re-proposal of the same space"
  | "customers interleaved"
  | "operation repeated"
  | "rejected request"
  | "bystander re-proposed"

export const IMPORTANT: readonly Label[] = [
  "repeated proposal to one customer",
  "registered after a re-proposal elsewhere",
  "re-proposal of the same space",
  "customers interleaved",
  "operation repeated",
  "rejected request",
  "bystander re-proposed",
]

/** Which important histories `steps` reaches, from the business state alone. */
export function classify(world: World, steps: readonly Step[]): Set<Label> {
  const labels = new Set<Label>()
  const active = new Map<number, number>()
  const first = new Map<number, number>()
  const proposedTo = new Map<number, number>()
  if (world.bystander) active.set(world.bystander.customer, world.bystander.space)
  const registered = new Set<number>()
  let previous: string | undefined
  const actors: number[] = []
  for (const step of steps) {
    const key = JSON.stringify(step)
    if (key === previous) labels.add("operation repeated")
    previous = key
    if ("rejected" in step) {
      labels.add("rejected request")
      continue
    }
    const customer = "propose" in step ? step.propose.customer : step.register
    if (actors[actors.length - 1] !== customer) actors.push(customer)
    if ("propose" in step) {
      const { space } = step.propose
      proposedTo.set(customer, (proposedTo.get(customer) ?? 0) + 1)
      if (proposedTo.get(customer)! >= 2) labels.add("repeated proposal to one customer")
      if (active.get(customer) === space) labels.add("re-proposal of the same space")
      if (world.bystander?.customer === customer) labels.add("bystander re-proposed")
      if (!first.has(customer)) first.set(customer, space)
      active.set(customer, space)
    } else if (!registered.has(customer)) {
      registered.add(customer)
      // The history a stale per-customer cache gets wrong.
      if (first.has(customer) && first.get(customer) !== active.get(customer)) {
        labels.add("registered after a re-proposal elsewhere")
      }
    }
  }
  if (actors.some((c, i) => actors.indexOf(c) < i)) labels.add("customers interleaved")
  return labels
}

/** Counts what a suite actually ran. */
export class Coverage {
  runs = 0
  commands = 0
  skipped = 0
  readonly operations = new Map<string, number>()
  readonly reached = new Map<Label, number>()

  record(world: World, steps: readonly Step[], skipped = 0) {
    this.runs++
    this.commands += steps.length
    this.skipped += skipped
    for (const step of steps) {
      const op = "propose" in step ? "propose" : "register" in step ? "register" : "rejected"
      this.operations.set(op, (this.operations.get(op) ?? 0) + 1)
    }
    for (const label of classify(world, steps))
      this.reached.set(label, (this.reached.get(label) ?? 0) + 1)
  }

  missing(): Label[] {
    return IMPORTANT.filter((label) => !this.reached.has(label))
  }

  summary() {
    return {
      runs: this.runs,
      commands: this.commands,
      skippedByPrecondition: this.skipped,
      operations: Object.fromEntries(this.operations),
      reached: Object.fromEntries(IMPORTANT.map((l) => [l, this.reached.get(l) ?? 0])),
    }
  }
}

// ---------------------------------------------------------------------------
// Outcomes: why a run failed

/**
 * - `contract`: Seam reports that the state violates the contract (the paths
 *   say where). This is the detection a mutant should cause.
 * - `rejected`: the app refused a request the test expected to succeed, or
 *   accepted one it must reject.
 * - `setup`: the fixture could not be built.
 * - `error`: anything else (the environment, a crash).
 */
export type Outcome =
  | { readonly kind: "passed" }
  | { readonly kind: "contract"; readonly paths: readonly string[] }
  | { readonly kind: "rejected" | "setup" | "error"; readonly message: string }

export class ContractViolation extends Error {
  constructor(readonly failures: readonly Failure[]) {
    super(`the contract is violated: ${failures.map((f) => f.path).join(", ")}`)
  }
}

export function outcomeOf(error: unknown): Outcome {
  if (error instanceof ContractViolation)
    return { kind: "contract", paths: error.failures.map((f) => f.path) }
  if (error instanceof SetupError) return { kind: "setup", message: error.message }
  const message = error instanceof Error ? error.message : String(error)
  if (/^\/(proposals|prospects)|must reject/.test(message)) return { kind: "rejected", message }
  return { kind: "error", message }
}

// ---------------------------------------------------------------------------
// Property-based: a world and the steps a flow takes in it

const opsFor = (customers: number, spaces: number) =>
  fc.array(
    fc.oneof(
      {
        weight: 4,
        arbitrary: fc.record({ customer: fc.nat(customers - 1), space: fc.nat(spaces - 1) }),
      },
      { weight: 3, arbitrary: fc.nat(customers - 1).map((c) => ({ register: c })) },
      { weight: 1, arbitrary: fc.nat(customers - 1).map((c) => ({ unknownSpace: c })) },
    ),
    { minLength: 1, maxLength: 6 },
  )

export const flows = fc
  .record({ spaces: fc.integer({ min: 1, max: 4 }), customers: fc.integer({ min: 1, max: 3 }) })
  .chain(({ spaces, customers }) =>
    fc.record({
      world: fc.record({
        spaces: fc.constant(Array.from({ length: spaces }, (_, i) => `N${i + 1}`)),
        customers: fc.constant(["Alice", "Bob", "Carol"].slice(0, customers)),
        bystander: fc.option(
          fc.record({ customer: fc.nat(customers - 1), space: fc.nat(spaces - 1) }),
          {
            nil: undefined,
          },
        ),
      }) as fc.Arbitrary<World>,
      ops: opsFor(customers, spaces),
    }),
  )
  .map(({ world, ops }) => {
    // Interleaved operations; a registration without an active proposal is a rejected request.
    const active = new Set(world.bystander ? [world.bystander.customer] : [])
    const steps: Step[] = ops.map((op) => {
      if ("space" in op) {
        active.add(op.customer)
        return P(op.customer, op.space)
      }
      if ("unknownSpace" in op) return { rejected: { proposeUnknownSpace: op.unknownSpace } }
      return active.has(op.register) ? R(op.register) : { rejected: { register: op.register } }
    })
    return { world, steps }
  })

/** The constructed histories, as flows. */
export const historyFlows = HISTORIES.map((h) => ({ world: exampleWorld, steps: h.steps }))

/** Runs one flow from a fixture of its start state and verifies the contract. */
export async function runFlow(
  h: Harness,
  flow: { world: World; steps: readonly Step[] },
): Promise<Outcome> {
  try {
    await h.reset()
    const initial = start(flow.world)
    const fixture = await h.seam.setup(initial.manifest)
    const window = await h.perform(fixture, flow.steps)
    const expected = after(initial, "flow", flow.world, flow.steps)
    const result = await h.seam.verify(expected.manifest, { before: fixture, window })
    if (result.failures.length > 0) throw new ContractViolation(result.failures)
    return { kind: "passed" }
  } catch (error) {
    return outcomeOf(error)
  }
}

// ---------------------------------------------------------------------------
// Model-based: commands over the business state

const world = exampleWorld

interface Model {
  state: FlowState
  steps: Step[]
  skipped: { count: number }
}
interface Real {
  h: Harness
  snapshot: Snapshot
}

/** Performs one step, then verifies the transition from the previous snapshot. */
async function transition(model: Model, real: Real, step: Step) {
  const next = after(model.state, `step${model.steps.length + 1}`, world, [step])
  const window = await real.h.perform(real.snapshot, [step])
  const result = await real.h.seam.verify(next.manifest, { before: real.snapshot, window })
  if (result.failures.length > 0) throw new ContractViolation(result.failures)
  model.state = next
  model.steps.push(step)
  real.snapshot = result.snapshot
}

/** One command per kind of step, with the step's precondition. */
class Command implements fc.AsyncCommand<Model, Real> {
  constructor(readonly step: Step) {}
  check(model: Readonly<Model>) {
    const s = this.step
    const ok =
      "register" in s
        ? model.state.active.has(s.register) // a registration needs an active proposal
        : "rejected" in s && "register" in s.rejected
          ? !model.state.active.has(s.rejected.register) // only then is it rejected
          : true
    if (!ok) model.skipped.count++
    return ok
  }
  run(model: Model, real: Real) {
    return transition(model, real, this.step)
  }
  toString() {
    return JSON.stringify(this.step)
  }
}

export const commands: fc.Arbitrary<Commands> = fc.commands(
  [
    fc
      .record({
        customer: fc.nat(world.customers.length - 1),
        space: fc.nat(world.spaces.length - 1),
      })
      .map(({ customer, space }) => new Command(P(customer, space))),
    fc.nat(world.customers.length - 1).map((c) => new Command(R(c))),
    fc.nat(world.customers.length - 1).map((c) => new Command({ rejected: { register: c } })),
    fc
      .nat(world.customers.length - 1)
      .map((c) => new Command({ rejected: { proposeUnknownSpace: c } })),
  ],
  { maxCommands: 8 },
)

/** The constructed histories, as command sequences. */
export type Commands = Iterable<fc.AsyncCommand<Model, Real>>
export const historyCommands: Commands[] = HISTORIES.map((h) => h.steps.map((s) => new Command(s)))

/** Runs a command sequence from a fresh fixture; records coverage; returns the outcome. */
export async function runModel(
  h: Harness,
  cmds: Iterable<fc.AsyncCommand<Model, Real>>,
  coverage?: Coverage,
): Promise<Outcome> {
  const model: Model = { state: start(world), steps: [], skipped: { count: 0 } }
  try {
    await h.reset()
    const snapshot = await h.seam.setup(model.state.manifest)
    await fc.asyncModelRun(() => ({ model, real: { h, snapshot } }), cmds)
    return { kind: "passed" }
  } catch (error) {
    return outcomeOf(error)
  } finally {
    coverage?.record(world, model.steps, model.skipped.count)
  }
}
