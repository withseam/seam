/**
 * Shared wiring for the parking-flow tests: PostgreSQL, MailPit, the app,
 * and a Seam instance per test. Steps are performed through the app's HTTP
 * API with ids observed in a snapshot, never guessed.
 */

import {
  Instant,
  createSandbox,
  createSeam,
  testTargets,
  type Seam,
  type Snapshot,
} from "seam-core"
import { mailpitStore, type MailpitStore } from "seam-mailpit"
import { sqlStore, type Dialect } from "seam-sql"
import type { Filter, StoreAdapter } from "seam-core"
import { postgresDialect } from "seam-sql/postgres"
import { SCHEMA, TABLES, startApp, type App, type Mutant } from "../app.js"
import type { Step } from "../manifests.js"
import type { Meter } from "./meter.js"

export const databaseUrl = process.env.SEAM_TEST_POSTGRES_URL
export const mailpitUrl = process.env.SEAM_TEST_MAILPIT_URL
export const available = Boolean(databaseUrl && mailpitUrl)
if (!available && process.env.SEAM_REQUIRE_INTEGRATION === "1") {
  throw new Error("[example] SEAM_TEST_POSTGRES_URL and SEAM_TEST_MAILPIT_URL are required")
}

export const now = () => Instant.fromEpochMilliseconds(Date.now())

export interface BusinessState {
  /** Customer email → codes of their proposals in creation order, with status. */
  readonly proposals: Readonly<Record<string, readonly string[]>>
  /** Customer email → the code of the space they are registered for. */
  readonly prospects: Readonly<Record<string, string>>
}

export interface Harness {
  readonly seam: Seam
  /** Empties every table and the mailbox, and gives a fresh Seam instance. */
  reset(): Promise<void>
  /** Restarts the app, optionally with a deliberate bug or another mail endpoint. */
  useApp(mutant?: Mutant, mailUrl?: string, mailTimeoutMs?: number): Promise<void>
  /** Sends a raw request to the app. */
  request(path: string, body: unknown): Promise<Response>
  /**
   * Performs steps through the API; returns the window they ran in. A
   * rejected step must be answered with 400; anything else throws.
   */
  perform(ids: Snapshot, steps: readonly Step[]): Promise<{ start: Instant; end: Instant }>
  /**
   * The business state, read with plain SQL and keyed by business keys
   * (emails, space codes) instead of generated ids. Joins follow the real
   * references, so a wrong reference still shows as a different space.
   */
  businessState(): Promise<BusinessState>
  close(): Promise<void>
}

/** With a meter, phases, queries and discovered records are measured. */
export async function openHarness(meter?: Meter): Promise<Harness> {
  const raw: Dialect = postgresDialect({ connectionString: databaseUrl! })
  const dialect: Dialect = meter
    ? {
        ...raw,
        query: (sql, params) => {
          meter.queries++
          return raw.query(sql, params)
        },
        // Setup's writes go through insert, which does not call query.
        insert: (...args: Parameters<Dialect["insert"]>) => {
          meter.queries++
          return raw.insert(...args)
        },
      }
    : raw
  const mail: MailpitStore = mailpitStore({ url: mailpitUrl! })
  const counted = <T extends { discover: StoreAdapter["discover"] }>(store: T): T =>
    meter
      ? {
          ...store,
          discover: async (resource: string, filters: readonly Filter[]) => {
            const rows = await store.discover(resource, filters)
            meter.discovered += rows.length
            return rows
          },
        }
      : store
  const measure = <T>(phase: Parameters<Meter["measure"]>[0], run: () => Promise<T>) =>
    meter ? meter.measure(phase, run) : run()
  for (const statement of SCHEMA) await dialect.query(statement, [])
  const tables = await dialect.introspect(TABLES)
  // PARKING_MUTANT starts the default app with a mutant (README, "Independence").
  const defaultMutant = process.env.PARKING_MUTANT as Mutant | undefined
  let app: App = await startApp({
    databaseUrl: databaseUrl!,
    mailpitUrl: mailpitUrl!,
    mutant: defaultMutant,
  })
  let seam: Seam | undefined

  const send = (path: string, body: unknown) =>
    fetch(`${app.url}${path}`, { method: "POST", body: JSON.stringify(body) })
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
      await measure("reset", async () => {
        for (const table of [...TABLES].reverse()) await raw.query(`DELETE FROM ${table}`, []) // the harness's reset, not Seam: unmetered
        await mail.clear()
      })
      const db = counted(sqlStore({ dialect, tables }))
      const inner = createSeam({
        sandbox: createSandbox({
          name: "parking-example",
          stores: { db, mail: counted(mail) },
          // A mailbox has no name, so the connection guard needs it named (ADR 0017).
          targets: [testTargets, { system: "mailpit", endpoint: new URL(mailpitUrl!).host }],
        }),
      })
      seam = meter
        ? {
            ...inner,
            setup: (m) => measure("setup", () => inner.setup(m)),
            verify: (m, o) => {
              meter.verifications++
              return measure("verify", () => inner.verify(m, o))
            },
          }
        : inner
    },
    async useApp(mutant, mailUrl, mailTimeoutMs) {
      await measure("app", async () => {
        await app.close()
        app = await startApp({
          databaseUrl: databaseUrl!,
          mailpitUrl: mailUrl ?? mailpitUrl!,
          mutant: mutant ?? defaultMutant,
          mailTimeoutMs,
        })
      })
    },
    request: (path, body) => send(path, body),
    async perform(ids, steps) {
      const start = now()
      if (meter) meter.operations += steps.length
      await measure("http", async () => {
        for (const step of steps) {
          if ("propose" in step) {
            await call("/proposals", {
              customerId: id(ids, `customer${step.propose.customer}`),
              spaceId: id(ids, `space${step.propose.space}`),
            })
          } else if ("rejected" in step) {
            const r = step.rejected
            const response =
              "register" in r
                ? await send("/prospects", { customerId: id(ids, `customer${r.register}`) })
                : await send("/proposals", {
                    customerId: id(ids, `customer${r.proposeUnknownSpace}`),
                    spaceId: "-1",
                  })
            if (response.status !== 400) {
              throw new Error(`a request the app must reject answered ${response.status}`)
            }
          } else {
            await call("/prospects", { customerId: id(ids, `customer${step.register}`) })
          }
        }
      })
      return { start, end: now() }
    },
    async businessState() {
      const proposals: Record<string, string[]> = {}
      for (const row of await dialect.query(
        `SELECT c.email, s.code, p.status FROM parking_proposals p
         JOIN parking_customers c ON c.id = p.customer_id
         JOIN parking_spaces s ON s.id = p.space_id ORDER BY p.id`,
        [],
      )) {
        ;(proposals[String(row.email)] ??= []).push(`${row.code}:${row.status}`)
      }
      const prospects: Record<string, string> = {}
      for (const row of await dialect.query(
        `SELECT c.email, s.code FROM parking_prospects x
         JOIN parking_customers c ON c.id = x.customer_id
         JOIN parking_spaces s ON s.id = x.space_id`,
        [],
      )) {
        prospects[String(row.email)] = String(row.code)
      }
      return { proposals, prospects }
    },
    async close() {
      await app.close()
      await dialect.close()
    },
  }
}
