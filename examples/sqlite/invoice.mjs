import { createSeam, defineManifest, expr, resource } from "@withseam/core"
import { sqlStore } from "@withseam/sql"
import { sqliteDialect } from "@withseam/sql/sqlite"

const invoices = resource("db", "invoices")
const draft = defineManifest("draft", (m) => ({
  invoice: m.entry("invoice", invoices, {
    id: expr.generated(),
    customer: "Alex",
    status: "draft",
  }),
}))
const paid = draft.extend("paid", (m) => {
  m.update(draft.handles.invoice, { status: "paid" })
})

const dialect = sqliteDialect()
try {
  dialect.database.exec(`
    CREATE TABLE invoices (
      id INTEGER PRIMARY KEY,
      customer TEXT NOT NULL,
      status TEXT NOT NULL
    ) STRICT
  `)
  const tables = await dialect.introspect(["invoices"])
  const seam = createSeam({ stores: { db: sqlStore({ dialect, tables }) } })
  const before = await seam.setup(draft)
  const id = before.get(draft.handles.invoice, "id")
  if (id.status !== "observed") throw new Error("Expected a generated invoice ID")

  // Stand-in for the application, using the same connection as Seam.
  const status = process.argv.includes("--wrong") ? "void" : "paid"
  dialect.database.prepare("UPDATE invoices SET status = ? WHERE id = ?").run(status, id.value)

  await seam.assert(paid, { before })
  console.log(`Invoice ${id.value} verified.`)
} finally {
  await dialect.close()
}
