/**
 * Two scenarios stitched by one state contract (`signedUp`):
 *
 * 1. The sign-up scenario drives the real application and verifies that it
 *    produced `signedUp`, observing the generated user id and the mail.
 * 2. The upgrade scenario starts from `signedUp` without replaying sign-up:
 *    setup builds the fixture from the same contract. It then drives the
 *    application and verifies `upgraded`. It also runs chained after (1).
 */

import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest"
import {
  Instant,
  createSandbox,
  createSeam,
  testTargets,
  type Seam,
  type Snapshot,
} from "@withseam/core"
import { mailpitStore } from "@withseam/mailpit"
import { sqlStore, type Dialect } from "@withseam/sql"
import { postgresDialect } from "@withseam/sql/postgres"
import { SCHEMA, startApp, type App } from "../app.js"
import { signedUp, upgraded } from "../manifests.js"

import { resetInbox } from "../../../../packages/mailpit/src/__tests__/reset-inbox.js"

const databaseUrl = process.env.SEAM_TEST_POSTGRES_URL
const mailpitUrl = process.env.SEAM_TEST_MAILPIT_URL
if ((!databaseUrl || !mailpitUrl) && process.env.SEAM_REQUIRE_INTEGRATION === "1") {
  throw new Error("[example] SEAM_TEST_POSTGRES_URL and SEAM_TEST_MAILPIT_URL are required")
}

const now = () => Instant.fromEpochMilliseconds(Date.now())
const settle = () => new Promise((resolve) => setTimeout(resolve, 20))

describe.skipIf(!databaseUrl || !mailpitUrl)("sign-up flow, stitched by state contracts", () => {
  // Built in a hook: a skipped suite's body still runs, and has no URLs.
  let dialect: Dialect
  let mail: ReturnType<typeof mailpitStore>
  let app: App
  let seam: Seam
  const call = async (path: string, body: unknown) =>
    (await fetch(`${app.url}${path}`, { method: "POST", body: JSON.stringify(body) })).json()

  beforeAll(async () => {
    dialect = postgresDialect({ connectionString: databaseUrl! })
    mail = mailpitStore({ url: mailpitUrl! })
    for (const statement of SCHEMA) await dialect.query(statement, [])
    app = await startApp({ databaseUrl: databaseUrl!, mailpitUrl: mailpitUrl! })
  })
  afterAll(async () => {
    await app?.close()
    await dialect.close()
  })
  beforeEach(async () => {
    await dialect.query("DELETE FROM signup_users", [])
    await resetInbox(mailpitUrl!)
    const db = sqlStore({ dialect, tables: await dialect.introspect(["signup_users"]) })
    seam = createSeam({
      sandbox: createSandbox({
        name: "signup-example",
        stores: { db, mail },
        // A mailbox has no name, so the connection guard needs it named (ADR 0017).
        targets: [testTargets, { system: "mailpit", endpoint: new URL(mailpitUrl!).host }],
      }),
    })
  })

  /** Scenario 1: sign up through the real API, then verify the contract. */
  async function signUpScenario(): Promise<Snapshot> {
    const start = now()
    await call("/signup", { email: "kim@example.test" })
    await settle()
    const result = await seam.verify(signedUp, { window: { start, end: now() } })
    expect(result.failures).toEqual([])
    return result.snapshot
  }

  /** Scenario 2: upgrade, starting from a snapshot of `signedUp`. */
  async function upgradeScenario(precondition: Snapshot) {
    const userId = precondition.entries.user!.fields.id!.value // observed, never guessed
    const start = now()
    await call("/upgrade", { userId: String(userId) })
    await settle()
    return seam.verify(upgraded, { before: precondition, window: { start, end: now() } })
  }

  test("1. sign-up: the application produces the signedUp contract", async () => {
    const snapshot = await signUpScenario()
    expect(typeof snapshot.entries.user!.fields.id!.value).toBe("bigint")
    expect(snapshot.entries.welcome!.identity).toBe("bound")
  })

  test("2. upgrade, independently: a fixture from the same contract replaces sign-up", async () => {
    const fixture = await seam.setup(signedUp) // writes the user, sends a seeded welcome mail
    const result = await upgradeScenario(fixture)
    expect(result.failures).toEqual([])
    expect(result.snapshot.entries.receipt!.identity).toBe("bound")
    // The seeded welcome mail is carried as a fixture fact, never as evidence.
    const welcome = result.snapshot.entries.welcome!
    expect(welcome.identity).toBe("bound")
    expect(Object.values(welcome.fields).map((f) => f!.provenance)).not.toContain("observed")
    expect(welcome.fields.to!.provenance).toBe("materialized")
  })

  test("2'. upgrade, chained: the same scenario after the real sign-up", async () => {
    const result = await upgradeScenario(await signUpScenario())
    expect(result.failures).toEqual([])
  })

  test("a broken application fails the contract", async () => {
    const fixture = await seam.setup(signedUp)
    // The application "forgets" the receipt: only the plan changes.
    await dialect.query("UPDATE signup_users SET plan = 'pro'", [])
    const result = await seam.verify(upgraded, {
      before: fixture,
      window: { start: now(), end: now() },
    })
    expect(result.failures.map((f) => [f.path, f.kind])).toEqual([["receipt", "missing"]])
  })
})
