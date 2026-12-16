/**
 * The state at each seam of the parking flow: Alice is proposed space N1,
 * then N2, and registers as a prospect. Bob already holds a proposal for N3
 * and must stay untouched throughout.
 *
 * The values are written out, not computed from the application's answers.
 * Database ids are never written: they are observed, and references tie
 * every row to the customer and space entries the contract names.
 */

import { defineManifest, expr, rule } from "seam-core"

export const LOT = "north"

/** Two customers, three spaces, and Bob's existing proposal. */
export const start = defineManifest("start", (m) => {
  m.entry("alice", "db", "parking_customers", {
    id: expr.generated(),
    name: "Alice",
    email: "alice@example.test",
  })
  m.entry("bob", "db", "parking_customers", {
    id: expr.generated(),
    name: "Bob",
    email: "bob@example.test",
  })
  for (const [i, code] of ["N1", "N2", "N3"].entries()) {
    m.entry(code, "db", "parking_spaces", {
      id: expr.generated(),
      lot: LOT,
      code,
      monthly_fee: 10000 + 1000 * i,
    })
  }
  m.entry("bobProposal", "db", "parking_proposals", {
    id: expr.generated(),
    customer_id: expr.ref("bob", "id"),
    space_id: expr.ref("N3", "id"),
    status: "active",
    created_at: expr.generated(),
  })
  // Nothing else exists: no other customer, space, proposal, prospect or mail.
  m.complete("db", "parking_customers", {})
  m.complete("db", "parking_spaces", { lot: LOT })
  m.complete("db", "parking_proposals", {})
  m.complete("db", "parking_prospects", {})
  m.complete("mail", "messages", {})
})

const proposalMail = (customer: string, space: string) => ({
  id: expr.generated(),
  from: "parking@lots.example",
  to: expr.array([expr.ref(customer, "email")]),
  subject: "Parking proposal",
  text: `Proposed space: ${space}`,
})

/** Alice is proposed N1 and gets a mail. */
export const proposed = start.extend("proposed", (m) => {
  m.entry("aliceN1", "db", "parking_proposals", {
    id: expr.generated(),
    customer_id: expr.ref("alice", "id"),
    space_id: expr.ref("N1", "id"),
    status: "active",
    created_at: rule.instantInWindow(),
  })
  m.entry("aliceN1Mail", "mail", "messages", proposalMail("alice", "N1"))
})

/** Alice is proposed N2 instead: the N1 proposal is superseded. */
export const reproposed = proposed.extend("reproposed", (m) => {
  m.update("aliceN1", { status: "superseded" })
  m.entry("aliceN2", "db", "parking_proposals", {
    id: expr.generated(),
    customer_id: expr.ref("alice", "id"),
    space_id: expr.ref("N2", "id"),
    status: "active",
    created_at: rule.instantInWindow(),
  })
  m.entry("aliceN2Mail", "mail", "messages", proposalMail("alice", "N2"))
})

/** Alice registers as a prospect for the space proposed last. */
export const registered = reproposed.extend("registered", (m) => {
  m.entry("aliceProspect", "db", "parking_prospects", {
    id: expr.generated(),
    customer_id: expr.ref("alice", "id"),
    // N2 as the contract names it, not "whatever the proposal row says": a
    // bug that writes the same wrong space into both rows still fails.
    space_id: expr.ref("N2", "id"),
    proposal_id: expr.ref("aliceN2", "id"),
  })
})
