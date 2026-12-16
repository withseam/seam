import { describe, expect, expectTypeOf, test } from "vitest"
import * as my from "drizzle-orm/mysql-core"
import * as pg from "drizzle-orm/pg-core"
import { defineDrizzleStore } from "../index.js"
import { drizzleTables } from "../table-metadata.js"
import { postgresDialect } from "@withseam/sql/postgres"
import { sqliteDialect } from "@withseam/sql/sqlite"
import * as schema from "./schema-module.js"

const column = (table: ReturnType<typeof drizzleTables>[number], name: string) =>
  table.columns.find((c) => c.name === name)!

describe("Drizzle schema mapping", () => {
  test("unsigned and zerofill modifiers keep the value's kind", () => {
    const [t] = drizzleTables([
      my.mysqlTable("t", {
        id: my.bigint("id", { mode: "bigint", unsigned: true }).primaryKey(),
        n: my.int("n", { unsigned: true }),
      }),
    ])
    expect(column(t!, "id").type).toBe("bigint")
    expect(column(t!, "n").type).toBe("number")
  })

  test("only a serial type is a counter, not an enum value named serial", () => {
    const [t] = drizzleTables([
      my.mysqlTable("t", {
        id: my.mysqlEnum("id", ["serial", "parallel"]).primaryKey().default("serial"),
      }),
    ])
    expect(column(t!, "id").autoIncrement).toBe(false)
    expect(column(t!, "id").generated).toBe(true) // a real SQL default
    const [u] = drizzleTables([pg.pgTable("u", { id: pg.serial("id").primaryKey() })])
    expect(column(u!, "id").generated).toBe(true)
  })

  test("defaults computed in the application are not database-generated", () => {
    const [t] = drizzleTables([
      pg.pgTable("t", {
        id: pg.integer("id").primaryKey(),
        token: pg
          .text("token")
          .notNull()
          .$defaultFn(() => "x"),
        touched: pg.timestamp("touched").$onUpdateFn(() => new Date()),
        created: pg.timestamp("created").defaultNow(),
      }),
    ])
    expect(column(t!, "token").generated).toBe(false)
    expect(column(t!, "touched").generated).toBe(false)
    expect(column(t!, "created").generated).toBe(true)
  })

  test("tables in an explicit schema are refused until schemas are supported", () => {
    const tenant = pg.pgSchema("tenant")
    expect(() =>
      drizzleTables([tenant.table("authors", { id: pg.integer("id").primaryKey() })]),
    ).toThrow(/explicit schema \("tenant"\)/)
  })
})

describe("PostgreSQL enums", () => {
  test("a pgEnum column is a string column", () => {
    const status = pg.pgEnum("order_status", ["open", "closed"])
    const orders = pg.pgTable("orders", {
      id: pg.serial("id").primaryKey(),
      status: status("status").notNull(),
    })
    expect(drizzleTables([orders])[0]!.columns.find((c) => c.name === "status")).toMatchObject({
      type: "string",
      nullable: false,
    })
  })

  test("an enum built from a TypeScript enum object is a string column too", () => {
    enum Mood {
      Happy = "happy",
      Sad = "sad",
    }
    const mood = pg.pgEnum("mood", Mood)
    const people = pg.pgTable("people", { id: pg.serial("id").primaryKey(), mood: mood("mood") })
    expect(drizzleTables([people])[0]!.columns.find((c) => c.name === "mood")).toMatchObject({
      type: "string",
      nullable: true,
    })
  })
})

describe("binding a Drizzle schema module", () => {
  test("binds the same tables and store name with both typed handles and the adapter", async () => {
    const db = defineDrizzleStore("app", schema)
    expectTypeOf(db.resources.customerRelations).toBeUndefined()
    expect(db.resources.orders).toEqual({ store: "app", resource: "app_orders" })
    expect(Object.keys(db.resources).sort()).toEqual(["customers", "orders"])

    const dialect = postgresDialect({ connectionString: "postgres://localhost/seam_test" })
    try {
      const stores = db.bind(dialect)
      expect(Object.keys(stores)).toEqual(["app"])
      expect(Object.keys(stores.app.resources).sort()).toEqual(["app_customers", "app_orders"])
      expect(stores.app.resources.app_orders!.fields?.customer_id).toEqual({
        type: "number",
        nullable: false,
      })
      expect(db.bind(dialect).app).not.toBe(stores.app)
    } finally {
      await dialect.close()
    }
  })

  test("refuses conflicting table definitions and a mismatched dialect", async () => {
    const duplicate = pg.pgTable("app_customers", { id: pg.text().primaryKey() })
    expect(() => defineDrizzleStore("app", { customers: schema.customers, duplicate })).toThrow(
      /more than one table definition for "app_customers"/,
    )
    const dialect = sqliteDialect()
    try {
      expect(() => defineDrizzleStore("app", schema).bind(dialect)).toThrow(
        /a postgres table cannot use the sqlite dialect/,
      )
    } finally {
      await dialect.close()
    }
  })
})
