import { relations } from "drizzle-orm"
import { integer, pgTable, serial } from "drizzle-orm/pg-core"

export const customers = pgTable("app_customers", { id: serial().primaryKey() })
export const orders = pgTable("app_orders", {
  id: serial().primaryKey(),
  customerId: integer("customer_id")
    .notNull()
    .references(() => customers.id),
})

export const customerRelations = relations(customers, ({ many }) => ({
  orders: many(orders),
}))
export const schemaVersion = 2
