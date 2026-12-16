/**
 * Type-level checks of manifests built from Drizzle schemas (ADR 0018). Each
 * `@ts-expect-error` is a mistake the compiler must catch; `tsc` fails if one
 * stops being an error. The runtime assertions only keep the file a test.
 */

import { describe, expect, expectTypeOf, test } from "vitest"
import * as my from "drizzle-orm/mysql-core"
import * as pg from "drizzle-orm/pg-core"
import {
  Decimal,
  Instant,
  LocalDate,
  LocalDateTime,
  type Bytes,
  type Expr,
  type FieldsOf,
  type GeneratedOf,
  type SeamValue,
  defineManifest,
  defineStore,
  expr,
  resource,
  resourceType,
  rule,
} from "@withseam/core"
import { defineDrizzleStore } from "../index.js"
import { drizzleTables } from "../table-metadata.js"

/** The value type an expression evaluates to. */
type ValueOf<E> = E extends Expr<infer T> ? T : never

const customers = pg.pgTable("app_customers", {
  id: pg.serial("id").primaryKey(),
  email: pg.text("email").notNull(),
  nickname: pg.text("nickname"),
  payload: pg.jsonb("payload"),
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

const app = defineDrizzleStore("app", { customers, orders, relationsLike }).resources
const logs = defineDrizzleStore("logs", { audit }).resources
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

      // Compile-time checks only: never run, since some would also fail at definition time.
      const compileTimeOnly = () => {
        // @ts-expect-error generated columns still require rules of the right value type
        m.entry("wrongGeneratedRule", app.customers, { id: rule.token() })
        // @ts-expect-error generated columns still require references of the right value type
        m.entry("wrongGeneratedRef", app.customers, { id: expr.ref(customer, "email") })
        // @ts-expect-error a broad JSON field is not generated
        m.entry("generatedJson", app.customers, { payload: expr.generated() })
        // @ts-expect-error a broad JSON condition cannot use generated()
        m.absent(app.customers, { payload: expr.generated() })
        // @ts-expect-error unknown field
        m.entry("x1", app.customers, { emial: "a" })
        // @ts-expect-error wrong value type
        m.entry("x2", app.customers, { email: 1 })
        // @ts-expect-error not nullable
        m.entry("x3", app.customers, { email: null })
        // @ts-expect-error a value outside the enum
        m.entry("x4", app.customers, { plan: "gold" })
        // @ts-expect-error generated() only where the database generates: $defaultFn runs in the app
        m.entry("x5", app.customers, { email: "a", token: expr.generated() })
        // @ts-expect-error not generated at all
        m.entry("x6", app.customers, { plan: "free", email: expr.generated() })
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
      }
      void compileTimeOnly
      return { customer, order }
    })

    const { customer, order } = m.handles
    const next = m.extend("upgraded", (m) => {
      m.update(customer, { plan: "pro" })
      // @ts-expect-error update takes the resource's fields
      m.update(customer, { plan: "gold" })
      // An update may re-declare a generated value (ADR 0013), only where the database generates.
      m.update(customer, { joined_at: expr.generated() })
      const invalidUpdate = () => {
        // @ts-expect-error a generated field does not accept a nullable string reference
        m.update(customer, { id: expr.ref(customer, "nickname") })
      }
      void invalidUpdate
      // @ts-expect-error not a generated field
      m.update(customer, { email: expr.generated() })
      m.remove(order)
      const typed = m.inherited("customer", app.customers)
      m.update(typed, { nickname: "kim" })
      // @ts-expect-error inherited() needs the resource it expects
      expect(() => m.inherited("customer")).toThrow(/declared as/)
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

describe("nullability, alone", () => {
  const t = defineStore("t", {
    a: resourceType<{ id: number; n: number | null; s: string | null }>(),
    b: resourceType<{ id: number; n: number; s: string; nn: number | null; ns: string | null }>(),
  })
  const other = defineStore("other", { c: resourceType<{ id: number; n: number }>() })

  test("a nullable value never flows into a non-null field of the same type", () => {
    defineManifest("nulls", (m) => {
      const a = m.entry("a", t.a, { id: 1, n: null, s: null })
      const b = m.entry("b", t.b, { id: 2, n: 1, s: "x", nn: null, ns: null })
      // The references differ from the fields only in null: the base types are equal.
      expectTypeOf<ValueOf<ReturnType<typeof expr.ref<typeof t.a, "n">>>>().toEqualTypeOf<
        number | null
      >()
      expectTypeOf<ValueOf<ReturnType<typeof expr.ref<typeof t.a, "s">>>>().toEqualTypeOf<
        string | null
      >()
      expectTypeOf<ValueOf<ReturnType<typeof expr.ref<typeof t.b, "n">>>>().toEqualTypeOf<number>()
      // @ts-expect-error number | null into number
      m.entry("x1", t.b, { n: expr.ref(a, "n") })
      // @ts-expect-error string | null into string
      m.entry("x2", t.b, { s: expr.ref(a, "s") })
      // @ts-expect-error null literal into a non-null number
      m.entry("x3", t.b, { n: null })
      // @ts-expect-error across stores, too
      m.entry("x4", other.c, { n: expr.ref(a, "n") })
      // Non-null into nullable, and null literals where null is allowed.
      m.entry("ok1", t.b, { nn: expr.ref(b, "n"), ns: expr.ref(b, "s") })
      m.entry("ok2", t.a, { n: expr.ref(b, "nn"), s: expr.ref(b, "ns") })
      m.entry("ok3", other.c, { n: expr.ref(b, "n") })
    })
  })
})

describe("the static mapping agrees with drizzleTables", () => {
  const status = pg.pgEnum("status", ["open", "closed"])
  const kinds = pg.pgTable("pg_kinds", {
    id: pg.integer().primaryKey().generatedAlwaysAsIdentity(),
    customerId: pg.integer("customer_id").notNull(),
    serialKey: pg.serial("serial_key"),
    big53: pg.bigint("big53", { mode: "number" }).notNull(),
    big64: pg.bigint("big64", { mode: "bigint" }),
    bigSerial: pg.bigserial("big_serial", { mode: "number" }),
    amount: pg.numeric("amount", { precision: 10, scale: 2 }).notNull(),
    amountNumber: pg.numeric("amount_number", { mode: "number" }),
    local: pg.timestamp("local").notNull(),
    absolute: pg.timestamp("absolute", { withTimezone: true }).notNull().defaultNow(),
    day: pg.date("day").notNull(),
    doc: pg.json("doc").$type<{ a: number }>().notNull(),
    docb: pg.jsonb("docb"),
    state: status("state").notNull(),
    uuid: pg.uuid("uuid").notNull().defaultRandom(),
    flag: pg.boolean("flag").notNull().default(false),
    appDefault: pg.text("app_default").$defaultFn(() => "x"),
    appUpdate: pg.text("app_update").$onUpdateFn(() => "y"),
  })
  const myKinds = my.mysqlTable(
    "my_kinds",
    {
      tenant: my.int("tenant").notNull(),
      seq: my.int("seq").notNull().autoincrement(),
      at: my.timestamp("at", { fsp: 3 }).notNull(),
      local: my.datetime("local").notNull(),
      price: my.decimal("price", { precision: 10, scale: 2 }).notNull(),
      payload: my.json("payload"),
      kind: my.mysqlEnum("kind", ["a", "b"]).notNull(),
      big: my.bigint("big", { mode: "number" }).notNull(),
      blob: my.varbinary("blob", { length: 16 }),
      on: my.boolean("on").notNull(),
    },
    (t) => [my.primaryKey({ columns: [t.tenant, t.seq] })],
  )
  const s = defineDrizzleStore("s", { kinds, myKinds }).resources

  test("field names, value types, nullability and generated fields", () => {
    type K = FieldsOf<typeof s.kinds>
    expectTypeOf<K>().toEqualTypeOf<{
      readonly id: number
      readonly customer_id: number
      readonly serial_key: number
      readonly big53: bigint
      readonly big64: bigint | null
      readonly big_serial: bigint
      readonly amount: Decimal
      readonly amount_number: Decimal | null
      readonly local: Instant | LocalDateTime
      readonly absolute: Instant | LocalDateTime
      readonly day: LocalDate
      readonly doc: { a: number }
      readonly docb: SeamValue
      readonly state: "open" | "closed"
      readonly uuid: string
      readonly flag: boolean
      readonly app_default: string | null
      readonly app_update: string | null
    }>()
    // $onUpdateFn is typed like a database default (Drizzle's types do not tell
    // them apart), so app_update is generated here; drizzleTables says it is not,
    // and binding refuses generated() on it.
    expectTypeOf<GeneratedOf<typeof s.kinds>>().toEqualTypeOf<
      "id" | "serial_key" | "big_serial" | "absolute" | "uuid" | "flag" | "app_update"
    >()
    type M = FieldsOf<typeof s.myKinds>
    expectTypeOf<M>().toEqualTypeOf<{
      readonly tenant: number
      readonly seq: number
      readonly at: Instant
      readonly local: LocalDateTime
      readonly price: Decimal
      readonly payload: SeamValue
      readonly kind: "a" | "b"
      readonly big: bigint
      readonly blob: Bytes | null
      readonly on: boolean
    }>()
    expectTypeOf<GeneratedOf<typeof s.myKinds>>().toEqualTypeOf<"seq">()

    // The run-time schema says the same, column by column.
    const runtime = Object.fromEntries(
      drizzleTables([kinds, myKinds]).map((t) => [
        t.name,
        Object.fromEntries(
          t.columns.map((c) => [
            c.name,
            `${c.type}${c.nullable ? "?" : ""}${c.generated ? "!" : ""}`,
          ]),
        ),
      ]),
    )
    expect(runtime.pg_kinds).toEqual({
      id: "number!",
      customer_id: "number",
      serial_key: "number!",
      big53: "bigint",
      big64: "bigint?",
      big_serial: "bigint!",
      amount: "decimal",
      amount_number: "decimal?",
      local: "localDateTime", // the static type also allows an instant: Drizzle's types lack withTimezone
      absolute: "instant!",
      day: "localDate",
      doc: "json",
      docb: "json?",
      state: "string",
      uuid: "string!",
      flag: "boolean!",
      app_default: "string?",
      app_update: "string?",
    })
    expect(runtime.my_kinds).toEqual({
      tenant: "number",
      seq: "number!",
      at: "instant",
      local: "localDateTime",
      price: "decimal",
      payload: "json?",
      kind: "string",
      big: "bigint",
      blob: "bytes?",
      on: "boolean",
    })
    expect(drizzleTables([myKinds])[0]!.primaryKey).toEqual(["tenant", "seq"])
  })

  test("property names that differ from column names: the column name is the field", () => {
    const m = defineManifest("names", (m) => ({
      row: m.entry("row", s.kinds, {
        customer_id: 1,
        local: new LocalDateTime("2026-06-01T10:00:00"),
      }),
    }))
    expect([...m.entries.get("row")!.fields.keys()]).toEqual(["customer_id", "local"])
    // @ts-expect-error the Drizzle property name is not a field
    m.extend("x", (m) => m.update(m.inherited("row", s.kinds), { customerId: 1 }))
    expect(s.kinds.resource).toBe("pg_kinds")
  })
})
