/**
 * The state at each seam of the parking flow: Alice is proposed space N1,
 * then N2, and registers as a prospect. Bob already holds a proposal for N3
 * and must stay untouched throughout.
 *
 * The values are written out, not computed from the application's answers.
 * Database ids are never written: they are observed, and references tie
 * every row to the customer and space entries the contract names.
 */

import {
  Instant,
  defineManifest,
  defineStore,
  expr,
  resourceType,
  rule,
  type EntryHandle,
} from "@withseam/core"
import { mailpitSchema } from "@withseam/mailpit"

export const LOT = "north"

// The application uses plain SQL (app.ts), so its tables are described here;
// the store checks these against the database when a manifest is bound.
const db = defineStore("db", {
  parking_customers: resourceType<{ id: bigint; name: string; email: string }, "id">(),
  parking_spaces: resourceType<
    { id: bigint; lot: string; code: string; monthly_fee: number },
    "id"
  >(),
  parking_proposals: resourceType<
    { id: bigint; customer_id: bigint; space_id: bigint; status: string; created_at: Instant },
    "id" | "status" | "created_at"
  >(),
  parking_prospects: resourceType<
    { id: bigint; customer_id: bigint; space_id: bigint; proposal_id: bigint },
    "id"
  >(),
})
const mail = defineStore("mail", mailpitSchema)

/** Two customers, three spaces, and Bob's existing proposal. */
export const start = defineManifest("start", (m) => {
  const alice = m.entry("alice", db.parking_customers, {
    id: expr.generated(),
    name: "Alice",
    email: "alice@example.test",
  })
  const bob = m.entry("bob", db.parking_customers, {
    id: expr.generated(),
    name: "Bob",
    email: "bob@example.test",
  })
  const space = (code: string, monthly_fee: number) =>
    m.entry(code, db.parking_spaces, { id: expr.generated(), lot: LOT, code, monthly_fee })
  const N1 = space("N1", 10000)
  const N2 = space("N2", 11000)
  const N3 = space("N3", 12000)
  const bobProposal = m.entry("bobProposal", db.parking_proposals, {
    id: expr.generated(),
    customer_id: expr.ref(bob, "id"),
    space_id: expr.ref(N3, "id"),
    status: "active",
    created_at: expr.generated(),
  })
  // Nothing else exists: no other customer, space, proposal, prospect or mail.
  m.complete(db.parking_customers, {})
  m.complete(db.parking_spaces, { lot: LOT })
  m.complete(db.parking_proposals, {})
  m.complete(db.parking_prospects, {})
  m.complete(mail.messages, {})
  return { alice, bob, N1, N2, N3, bobProposal }
})

const proposalMail = (customer: EntryHandle<typeof db.parking_customers>, space: string) => ({
  id: expr.generated(),
  from: "parking@lots.example",
  to: expr.array([expr.ref(customer, "email")]),
  subject: "Parking proposal",
  text: `Proposed space: ${space}`,
})

/** Alice is proposed N1 and gets a mail. */
export const proposed = start.extend("proposed", (m) => {
  const { alice, N1 } = start.handles
  const aliceN1 = m.entry("aliceN1", db.parking_proposals, {
    id: expr.generated(),
    customer_id: expr.ref(alice, "id"),
    space_id: expr.ref(N1, "id"),
    status: "active",
    created_at: rule.instantInWindow(),
  })
  m.entry("aliceN1Mail", mail.messages, proposalMail(alice, "N1"))
  return { aliceN1 }
})

/** Alice is proposed N2 instead: the N1 proposal is superseded. */
export const reproposed = proposed.extend("reproposed", (m) => {
  const { alice, N2, aliceN1 } = proposed.handles
  m.update(aliceN1, { status: "superseded" })
  const aliceN2 = m.entry("aliceN2", db.parking_proposals, {
    id: expr.generated(),
    customer_id: expr.ref(alice, "id"),
    space_id: expr.ref(N2, "id"),
    status: "active",
    created_at: rule.instantInWindow(),
  })
  m.entry("aliceN2Mail", mail.messages, proposalMail(alice, "N2"))
  return { aliceN2 }
})

/** Alice registers as a prospect for the space proposed last. */
export const registered = reproposed.extend("registered", (m) => {
  const { alice, N2, aliceN2 } = reproposed.handles
  m.entry("aliceProspect", db.parking_prospects, {
    id: expr.generated(),
    customer_id: expr.ref(alice, "id"),
    // N2 as the contract names it, not "whatever the proposal row says": a
    // bug that writes the same wrong space into both rows still fails.
    space_id: expr.ref(N2, "id"),
    proposal_id: expr.ref(aliceN2, "id"),
  })
})
