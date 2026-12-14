/**
 * The state contracts at the flow's seams, declared once and used both to
 * verify what the application did and to set up fixtures for later scenarios.
 */

import { defineManifest, expr, rule } from "seam-core"

/** After a visitor signs up: a user row and a welcome mail. */
export const signedUp = defineManifest("signedUp", (s) => {
  s.entry("user", "db", "signup_users", {
    id: expr.generated(),
    email: "kim@example.test",
    plan: "free",
    created_at: rule.instantInWindow(),
  })
  s.entry("welcome", "mail", "messages", {
    id: expr.generated(),
    from: "noreply@shop.example",
    to: expr.array([expr.ref("user", "email")]),
    subject: "Welcome",
    text: "Thanks for signing up.",
  })
  // Exactly one user with this address, and no other mail to it.
  s.complete("db", "signup_users", { email: "kim@example.test" })
  s.complete("mail", "messages", { to: expr.array([expr.ref("user", "email")]) })
})

/** After the user upgrades: the plan changed and a receipt was sent. */
export const upgraded = signedUp.extend("upgraded", (s) => {
  s.update("user", { plan: "pro" })
  s.entry("receipt", "mail", "messages", {
    id: expr.generated(),
    from: "noreply@shop.example",
    to: expr.array([expr.ref("user", "email")]),
    subject: "Your receipt",
    text: "You are now on the pro plan.",
  })
})
