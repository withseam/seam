import { expect, test } from "vitest"
import { createSeam, defineManifest, defineStore, expr, resourceType } from "@withseam/core"
import { sqlStore } from "@withseam/sql"
import { sqliteDialect } from "@withseam/sql/sqlite"

test("mark an invoice paid", async () => {
  const sqlite = sqliteDialect()
  try {
    sqlite.database.exec(`
      CREATE TABLE invoices (
        id INTEGER PRIMARY KEY,
        customer TEXT NOT NULL,
        status TEXT NOT NULL
      ) STRICT
    `)

    const db = defineStore("db", {
      invoices: resourceType<{ id: bigint; customer: string; status: string }, "id">(),
    })
    const seam = createSeam({
      stores: { db: sqlStore({ dialect: sqlite, tables: await sqlite.introspect(["invoices"]) }) },
    })
    const draft = defineManifest("draft", (m) => ({
      invoice: m.entry("invoice", db.invoices, {
        id: expr.generated(),
        customer: "Alex",
        status: "draft",
      }),
    }))
    const paid = draft.extend("paid", (m) => m.update(draft.handles.invoice, { status: "paid" }))

    const before = await seam.setup(draft)
    sqlite.database.prepare("UPDATE invoices SET status = 'paid' WHERE customer = ?").run("Alex")
    expect((await seam.verify(paid, { before })).passed).toBe(true)
  } finally {
    await sqlite.close()
  }
})
