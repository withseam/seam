/**
 * Type-level checks of manifests built from Drizzle schemas (ADR 0018). Each
 * `@ts-expect-error` is a mistake the compiler must catch; `tsc` fails if one
 * stops being an error. The runtime assertions only keep the file a test.
 */

import { describe, expect, test } from "vitest"
import * as my from "drizzle-orm/mysql-core"
import * as pg from "drizzle-orm/pg-core"
import {
  Decimal,
  Instant,
  LocalDateTime,
  defineManifest,
  defineStore,
  expr,
  resource,
  resourceType,
  rule,
} from "seam-core"
import { drizzleSchema } from "../index.js"

const customers = pg.pgTable("app_customers", {
  id: pg.serial("id").primaryKey(),
  email: pg.text("email").notNull(),
  nickname: pg.text("nickname"),
  plan: pg.text("plan", { enum: ["free", "pro"] }).notNull(),
  balance: pg.numeric("balance").notNull(),
  joined_at: pg.timestamp("joined_at", { withTimezone: true }).notNull().defaultNow(),
  token: pg
    .text("token")
    .notNull()
    .$defaultFn(() => "client-side"),
})
const orders = pg.pgTable("orders", {
  id: pg.bigserial("id", { mode: "number" }).primaryKey(),
  customer_id: pg.integer("customer_id").notNull(),
  note: pg.text("note"),
})
const audit = my.mysqlTable("audit_log", {
  id: my.serial("id").primaryKey(),
  customer_id: my.int("customer_id").notNull(),
  at: my.timestamp("at", { fsp: 3 }).notNull(),
  local_at: my.datetime("local_at").notNull(),
})
const relationsLike = { notATable: true }

const app = defineStore("app", drizzleSchema({ customers, orders, relationsLike }))
const logs = defineStore("logs", drizzleSchema({ audit }))
const mail = defineStore("mail", {
  messages: resourceType<{ id: string; to: readonly string[]; subject: string }, "id">(),
})

describe("typed manifests from Drizzle", () => {
  test("handles carry the store and the SQL table name", () => {
    expect(app.customers).toEqual({ store: "app", resource: "app_customers" })
    expect(logs.audit).toEqual({ store: "logs", resource: "audit_log" })
    expect("relationsLike" in app).toBe(false)
  })

  test("what the compiler accepts and refuses", () => {
    const m = defineManifest("signedUp", (m) => {
      const customer = m.entry("customer", app.customers, {
        id: expr.generated(),
        email: "kim@example.test",
        nickname: null,
        plan: rule.oneOf(["free", "pro"]),
        balance: new Decimal("0"),
        joined_at: rule.instantInWindow(),
        token: rule.token(),
      })
      const order = m.entry("order", app.orders, {
        id: expr.generated(),
        customer_id: expr.ref(customer, "id"),
        note: expr.ref(customer, "nickname"),
      })
      // Across databases and stores.
      m.entry("audit", logs.audit, {
        id: expr.generated(),
        customer_id: expr.ref(customer, "id"),
        at: rule.instantInWindow(),
        local_at: new LocalDateTime("2026-06-01T10:00:00"),
      })
      m.entry("welcome", mail.messages, {
        id: expr.generated(),
        to: expr.array([expr.ref(customer, "email")]),
        subject: "Welcome",
      })
      m.complete(app.orders, { customer_id: expr.ref(customer, "id") })
      m.absent(app.customers, { email: "someone@example.test" })

      // @ts-expect-error unknown field
      m.entry("x1", app.customers, { emial: "a" })
      // @ts-expect-error wrong value type
      m.entry("x2", app.customers, { email: 1 })
      // @ts-expect-error not nullable
      m.entry("x3", app.customers, { email: null })
      // @ts-expect-error a value outside the enum
      m.entry("x4", app.customers, { plan: "gold" })
      // @ts-expect-error generated() only where the database generates: $defaultFn runs in the app
      m.entry("x5", app.customers, { token: expr.generated() })
      // @ts-expect-error not generated at all
      m.entry("x6", app.customers, { email: expr.generated() })
      // @ts-expect-error a rule of another value type
      m.entry("x7", app.customers, { email: rule.integer({ min: 0, max: 9 }) })
      // @ts-expect-error a reference to an unknown field
      m.entry("x8", app.orders, { customer_id: expr.ref(customer, "nope") })
      // @ts-expect-error a reference of another type: email is a string
      m.entry("x9", app.orders, { customer_id: expr.ref(customer, "email") })
      // @ts-expect-error a nullable reference into a non-null field
      m.entry("x10", app.orders, { customer_id: expr.ref(order, "note") })
      // @ts-expect-error a bigserial is a Seam bigint, whatever Drizzle's mode
      m.entry("x11", app.orders, { id: 1 })
      // @ts-expect-error a MySQL TIMESTAMP is an instant, not a local date-time
      m.entry("x12", logs.audit, { at: new LocalDateTime("2026-06-01T10:00:00") })
      // @ts-expect-error a scope condition never takes generated()
      m.absent(app.customers, { id: expr.generated() })
      // @ts-expect-error an unknown field in a scope condition
      m.complete(app.orders, { customer: 1 })
      // @ts-expect-error a store name is not a handle
      m.entry("x13", "app", { email: "a" })
      return { customer, order }
    })

    const next = m.extend("upgraded", (m, { customer, order }) => {
      m.update(customer, { plan: "pro" })
      // @ts-expect-error update takes the resource's fields
      m.update(customer, { plan: "gold" })
      // @ts-expect-error update never takes generated()
      m.update(customer, { id: expr.generated() })
      m.remove(order)
      const typed = m.inherited("customer", app.customers)
      m.update(typed, { nickname: "kim" })
      // An untyped handle accepts any field; the store checks at bind time.
      m.update(m.inherited("customer"), { anything: 1 })
    })
    expect(next.layers).toEqual(["signedUp", "upgraded"])
  })

  test("a PostgreSQL timestamp is an instant or a local date-time until the store says which", () => {
    defineManifest("pgTime", (m) => {
      m.entry("a", app.customers, { email: "a", joined_at: Instant.parse("2026-06-01T10:00:00Z") })
      m.entry("b", app.customers, {
        email: "b",
        joined_at: new LocalDateTime("2026-06-01T10:00:00"),
      })
    })
  })

  test("an untyped resource accepts anything the store accepts at run time", () => {
    const rows = resource("db", "rows")
    defineManifest("untyped", (m) => {
      const a = m.entry("a", rows, { id: expr.generated(), v: 1 })
      m.entry("b", rows, { parent: expr.ref(a, "id") })
    })
  })
})
