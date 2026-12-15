/**
 * The state contracts of the parking flow, built from what a test did.
 *
 * A test describes its steps with indices: "propose space 2 to customer 0",
 * "register customer 0". The builder turns them into manifest layers whose
 * references tie every row to the customer and space entries the test chose.
 * That choice is the independent evidence: a prospect must reference the
 * space the test last proposed, not merely agree with the proposal row, so a
 * bug that writes the same wrong space into both rows still fails.
 *
 * No database id is ever written into a manifest; ids are observed.
 */

import { defineManifest, expr, rule, type Manifest, type ManifestBuilder } from "seam-core"

export type Step =
  | { readonly propose: { readonly customer: number; readonly space: number } }
  | { readonly register: number }
  /** A request the app must reject (400) without changing anything. */
  | { readonly rejected: RejectedRequest }

export type RejectedRequest =
  | { readonly register: number } // the customer has no active proposal
  | { readonly proposeUnknownSpace: number } // to this customer

export interface World {
  /** Space codes in one lot, e.g. ["N1", "N2"]. */
  readonly spaces: readonly string[]
  /** Customer names; emails are derived from them. */
  readonly customers: readonly string[]
  /** A customer who already holds an active proposal for a space when the flow starts. */
  readonly bystander?: { readonly customer: number; readonly space: number }
}

export const LOT = "north"
export const emailOf = (name: string) => `${name.toLowerCase()}@example.test`
const customer = (i: number) => `customer${i}`
const space = (i: number) => `space${i}`

/** The business state a contract describes, independent of the database. */
export interface FlowState {
  readonly manifest: Manifest
  /** Customer → the entry key of their active proposal, and its space. */
  readonly active: ReadonlyMap<number, { readonly key: string; readonly space: number }>
  /** Customer → the space and proposal they were registered with. */
  readonly registered: ReadonlyMap<number, { readonly space: number; readonly proposal: string }>
  readonly proposals: number
}

/** The starting state: customers, the lot's spaces and the bystander's proposal. */
export function start(world: World): FlowState {
  const active = new Map<number, { key: string; space: number }>()
  const manifest = defineManifest("start", (m) => {
    world.customers.forEach((name, i) =>
      m.entry(customer(i), "db", "parking_customers", {
        id: expr.generated(),
        name,
        email: emailOf(name),
      }),
    )
    world.spaces.forEach((code, i) =>
      m.entry(space(i), "db", "parking_spaces", {
        id: expr.generated(),
        lot: LOT,
        code,
        monthly_fee: 10000 + 1000 * i,
      }),
    )
    if (world.bystander) {
      const { customer: c, space: s } = world.bystander
      m.entry("bystanderProposal", "db", "parking_proposals", {
        id: expr.generated(),
        customer_id: expr.ref(customer(c), "id"),
        space_id: expr.ref(space(s), "id"),
        status: "active",
        created_at: expr.generated(),
      })
      active.set(c, { key: "bystanderProposal", space: s })
    }
    // The lot holds exactly these spaces, and nobody else is a customer.
    m.complete("db", "parking_spaces", { lot: LOT })
    m.complete("db", "parking_customers", {})
  })
  return { manifest, active, registered: new Map(), proposals: 0 }
}

/**
 * The state after `steps`, as one new layer. A re-proposal supersedes the
 * customer's active proposal; registering twice changes nothing.
 */
export function after(
  state: FlowState,
  name: string,
  world: World,
  steps: readonly Step[],
): FlowState {
  const active = new Map(state.active)
  const registered = new Map(state.registered)
  let proposals = state.proposals
  const inherited = new Set([...active.values()].map((a) => a.key))
  const added: { key: string; customer: number; space: number }[] = []
  const superseded: string[] = []
  for (const step of steps) {
    if ("propose" in step) {
      const { customer: c, space: s } = step.propose
      const previous = active.get(c)
      if (previous) superseded.push(previous.key)
      const key = `proposal${++proposals}`
      added.push({ key, customer: c, space: s })
      active.set(c, { key, space: s })
    } else if ("rejected" in step) {
      // Rejected: the state is unchanged.
    } else if (!registered.has(step.register)) {
      const proposal = active.get(step.register)
      if (!proposal) throw new Error(`customer ${step.register} has no active proposal`)
      registered.set(step.register, { space: proposal.space, proposal: proposal.key })
    }
  }
  const newlyRegistered = [...registered].filter(([c]) => !state.registered.has(c))

  const manifest = state.manifest.extend(name, (m: ManifestBuilder) => {
    for (const key of superseded) if (inherited.has(key)) m.update(key, { status: "superseded" })
    for (const p of added) {
      m.entry(p.key, "db", "parking_proposals", {
        id: expr.generated(),
        customer_id: expr.ref(customer(p.customer), "id"),
        space_id: expr.ref(space(p.space), "id"),
        status: superseded.includes(p.key) ? "superseded" : "active",
        created_at: rule.instantInWindow(),
      })
      m.entry(`${p.key}Mail`, "mail", "messages", {
        id: expr.generated(),
        from: "parking@lots.example",
        to: expr.array([expr.ref(customer(p.customer), "email")]),
        subject: "Parking proposal",
        text: `Proposed space: ${world.spaces[p.space]}`,
      })
    }
    for (const [c, { space: s, proposal }] of newlyRegistered) {
      m.entry(`prospect${c}`, "db", "parking_prospects", {
        id: expr.generated(),
        customer_id: expr.ref(customer(c), "id"),
        // The space the test chose: independent of what the proposal row says.
        space_id: expr.ref(space(s), "id"),
        proposal_id: expr.ref(proposal, "id"),
      })
    }
    // Every proposal and prospect is declared; no other mail was sent.
    m.complete("db", "parking_proposals", {})
    m.complete("db", "parking_prospects", {})
    m.complete("mail", "messages", {})
  })
  return { manifest, active, registered, proposals }
}
