/**
 * The state contracts at the flow's seams, declared once and used both to
 * verify what the application did and to set up fixtures for later scenarios.
 */

import { Instant, defineManifest, defineStore, expr, resourceType, rule } from "@withseam/core"
import { mailpitSchema } from "@withseam/mailpit"

// The application uses plain SQL, so its table is described here; the store
// checks this against the database when the manifest is bound.
const db = defineStore("db", {
  signup_users: resourceType<
    { id: bigint; email: string; plan: string; created_at: Instant },
    "id" | "plan" | "created_at"
  >(),
})
const mail = defineStore("mail", mailpitSchema)

/** After a visitor signs up: a user row and a welcome mail. */
export const signedUp = defineManifest("signedUp", (m) => {
  const user = m.entry("user", db.signup_users, {
    id: expr.generated(),
    email: "kim@example.test",
    plan: "free",
    created_at: rule.instantInWindow(),
  })
  m.entry("welcome", mail.messages, {
    id: expr.generated(),
    from: "noreply@shop.example",
    to: expr.array([expr.ref(user, "email")]),
    subject: "Welcome",
    text: "Thanks for signing up.",
  })
  // Exactly one user with this address, and no other mail to it.
  m.complete(db.signup_users, { email: "kim@example.test" })
  m.complete(mail.messages, { to: expr.array([expr.ref(user, "email")]) })
  return { user }
})

/** After the user upgrades: the plan changed and a receipt was sent. */
export const upgraded = signedUp.extend("upgraded", (m) => {
  const { user } = signedUp.handles
  m.update(user, { plan: "pro" })
  m.entry("receipt", mail.messages, {
    id: expr.generated(),
    from: "noreply@shop.example",
    to: expr.array([expr.ref(user, "email")]),
    subject: "Your receipt",
    text: "You are now on the pro plan.",
  })
})
