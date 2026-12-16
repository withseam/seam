import { int, mysqlTable, varchar } from "drizzle-orm/mysql-core"
import { createSeam, defineManifest, defineStore, expr } from "@withseam/core"
import { drizzleSchema, drizzleTables } from "@withseam/drizzle"
import { sqlStore } from "@withseam/sql"
import { mysqlDialect } from "@withseam/sql/mysql"

const name = `pack_smoke_${crypto.randomUUID().slice(0, 8)}`
const rows = mysqlTable(name, {
  id: int("id").autoincrement().primaryKey(),
  label: varchar("label", { length: 50 }).notNull(),
})
const db = defineStore("db", drizzleSchema({ rows }))
const contract = defineManifest("one", (m) => {
  const row = m.entry("row", db.rows, { id: expr.generated(), label: "packed" })
  const invalid = () => {
    // @ts-expect-error a generated MySQL int is a number, so this cannot match the label
    m.entry("invalid", db.rows, { label: expr.ref(row, "id") })
  }
  void invalid
})

export async function main(url?: string) {
  if (!url) return
  const dialect = mysqlDialect({ uri: url })
  const seam = createSeam({ stores: { db: sqlStore({ dialect, tables: drizzleTables([rows]) }) } })
  try {
    await seam.verify(defineManifest("empty", () => {}))
    await dialect.query(
      `CREATE TABLE ${name} (id INT AUTO_INCREMENT PRIMARY KEY, label VARCHAR(50) NOT NULL)`,
      [],
    )
    try {
      const fixture = await seam.setup(contract)
      if (fixture.verdict !== "satisfied" || !(await seam.verify(contract)).passed) {
        throw new Error("The packed MySQL/Drizzle adapter did not round-trip the fixture")
      }
    } finally {
      await dialect.query(`DROP TABLE ${name}`, [])
    }
  } finally {
    await dialect.close()
  }
}
