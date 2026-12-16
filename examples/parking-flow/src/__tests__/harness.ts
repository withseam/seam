/**
 * Wiring for the parking-flow tests: PostgreSQL, MailPit, the app and a Seam
 * instance. Requests use ids observed in a snapshot, never guessed.
 */

import { Instant, createSeam, testTargets, type Seam, type Snapshot } from "@withseam/core"
import { mailpitStore } from "@withseam/mailpit"
import { sqlStore } from "@withseam/sql"
import { postgresDialect } from "@withseam/sql/postgres"
import { SCHEMA, TABLES, startApp, type App, type Mutant } from "../app.js"

import { resetInbox } from "../../../../packages/mailpit/src/__tests__/reset-inbox.js"

const databaseUrl = process.env.SEAM_TEST_POSTGRES_URL
const mailpitUrl = process.env.SEAM_TEST_MAILPIT_URL
export const available = Boolean(databaseUrl && mailpitUrl)
if (!available && process.env.SEAM_REQUIRE_INTEGRATION === "1") {
  throw new Error("[example] SEAM_TEST_POSTGRES_URL and SEAM_TEST_MAILPIT_URL are required")
}

export const now = () => Instant.fromEpochMilliseconds(Date.now())

/** The id a snapshot observed for an entry. */
export const idOf = (snapshot: Snapshot, key: string) => {
  const value = snapshot.entries[key]?.fields.id?.value
  if (value === undefined) throw new Error(`${key} has no observed id`)
  return String(value)
}

export interface Harness {
  readonly seam: Seam
  /** Empties the tables and the mailbox. */
  reset(): Promise<void>
  /** Restarts the app, optionally with a deliberate bug or another mail endpoint. */
  useApp(options?: { mutant?: Mutant; mailUrl?: string; mailTimeoutMs?: number }): Promise<void>
  /** Sends a request; returns the response and the window it ran in. */
  post(
    path: string,
    body: unknown,
  ): Promise<{ response: Response; window: { start: Instant; end: Instant } }>
  close(): Promise<void>
}

export async function openHarness(): Promise<Harness> {
  const dialect = postgresDialect({ connectionString: databaseUrl! })
  for (const statement of SCHEMA) await dialect.query(statement, [])
  const mail = mailpitStore({ url: mailpitUrl! })
  const seam = createSeam({
    stores: { db: sqlStore({ dialect, tables: await dialect.introspect(TABLES) }), mail },
    // A mailbox has no name, so the connection guard needs it named (ADR 0017).
    targets: [testTargets, { system: "mailpit", endpoint: new URL(mailpitUrl!).host }],
  })
  let app: App = await startApp({ databaseUrl: databaseUrl!, mailpitUrl: mailpitUrl! })

  return {
    seam,
    async reset() {
      for (const table of [...TABLES].reverse()) await dialect.query(`DELETE FROM ${table}`, [])
      await resetInbox(mailpitUrl!)
    },
    async useApp(options = {}) {
      await app.close()
      app = await startApp({
        databaseUrl: databaseUrl!,
        mailpitUrl: options.mailUrl ?? mailpitUrl!,
        mutant: options.mutant,
        mailTimeoutMs: options.mailTimeoutMs,
      })
    },
    async post(path, body) {
      const start = now()
      const response = await fetch(`${app.url}${path}`, {
        method: "POST",
        body: JSON.stringify(body),
      })
      return { response, window: { start, end: now() } }
    },
    async close() {
      await app.close()
      await dialect.close()
    },
  }
}
