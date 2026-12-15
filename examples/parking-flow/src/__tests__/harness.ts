/**
 * Shared wiring for the parking-flow tests: PostgreSQL, MailPit, the app,
 * and a Seam instance per test. Steps are performed through the app's HTTP
 * API with ids observed in a snapshot, never guessed.
 */

import { Instant, createSandbox, createSeam, type Seam, type Snapshot } from "seam-core"
import { mailpitStore, type MailpitStore } from "seam-mailpit"
import { sqlStore, type Dialect } from "seam-sql"
import { postgresDialect } from "seam-sql/postgres"
import { SCHEMA, TABLES, startApp, type App, type Mutant } from "../app.js"
import type { Step } from "../manifests.js"

export const databaseUrl = process.env.SEAM_TEST_POSTGRES_URL
export const mailpitUrl = process.env.SEAM_TEST_MAILPIT_URL
export const available = Boolean(databaseUrl && mailpitUrl)
if (!available && process.env.SEAM_REQUIRE_INTEGRATION === "1") {
  throw new Error("[example] SEAM_TEST_POSTGRES_URL and SEAM_TEST_MAILPIT_URL are required")
}

export const now = () => Instant.fromEpochMilliseconds(Date.now())
const settle = () => new Promise((resolve) => setTimeout(resolve, 30))

export interface Harness {
  readonly seam: Seam
  /** Empties every table and the mailbox, and gives a fresh Seam instance. */
  reset(): Promise<void>
  /** Restarts the app, optionally with a deliberate bug. */
  useApp(mutant?: Mutant): Promise<void>
  /** Performs steps through the API; returns the window they ran in. */
  perform(ids: Snapshot, steps: readonly Step[]): Promise<{ start: Instant; end: Instant }>
  close(): Promise<void>
}

export async function openHarness(): Promise<Harness> {
  const dialect: Dialect = postgresDialect({ connectionString: databaseUrl! })
  const mail: MailpitStore = mailpitStore({ url: mailpitUrl! })
  for (const statement of SCHEMA) await dialect.query(statement, [])
  const tables = await dialect.introspect(TABLES)
  let app: App = await startApp({ databaseUrl: databaseUrl!, mailpitUrl: mailpitUrl! })
  let seam: Seam | undefined

  const call = async (path: string, body: unknown) => {
    const response = await fetch(`${app.url}${path}`, {
      method: "POST",
      body: JSON.stringify(body),
    })
    if (!response.ok) throw new Error(`${path}: ${await response.text()}`)
    return response.json()
  }
  const id = (snapshot: Snapshot, key: string) => {
    const value = snapshot.entries[key]?.fields.id?.value
    if (value === undefined) throw new Error(`${key} has no observed id`)
    return String(value)
  }

  return {
    get seam() {
      return seam!
    },
    async reset() {
      for (const table of [...TABLES].reverse()) await dialect.query(`DELETE FROM ${table}`, [])
      await mail.clear()
      const db = sqlStore({ dialect, tables })
      seam = createSeam({
        sandbox: createSandbox({ name: "parking-example", stores: { db, mail } }),
      })
    },
    async useApp(mutant) {
      await app.close()
      app = await startApp({ databaseUrl: databaseUrl!, mailpitUrl: mailpitUrl!, mutant })
    },
    async perform(ids, steps) {
      const start = now()
      for (const step of steps) {
        if ("propose" in step) {
          await call("/proposals", {
            customerId: id(ids, `customer${step.propose.customer}`),
            spaceId: id(ids, `space${step.propose.space}`),
          })
        } else {
          await call("/prospects", { customerId: id(ids, `customer${step.register}`) })
        }
      }
      await settle()
      return { start, end: now() }
    },
    async close() {
      await app.close()
      await dialect.close()
    },
  }
}
