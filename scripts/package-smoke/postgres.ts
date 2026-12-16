import { createSeam, defineManifest, defineStore, expr, resourceType } from "@withseam/core"
import { sqlStore } from "@withseam/sql"
import { postgresDialect } from "@withseam/sql/postgres"

const name = `pack_smoke_${crypto.randomUUID().slice(0, 8)}`
const db = defineStore("db", { rows: resourceType<{ id: bigint; label: string }, "id">(name) })
const contract = defineManifest("one", (m) =>
  m.entry("row", db.rows, { id: expr.generated(), label: "packed" }),
)

export async function main(url?: string) {
  if (!url) return
  const dialect = postgresDialect({ connectionString: url })
  try {
    const connection = createSeam({ stores: { db: sqlStore({ dialect, tables: [] }) } })
    await connection.verify(defineManifest("empty", () => {}))
    await dialect.query(
      `CREATE TABLE ${name} (id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY, label TEXT NOT NULL)`,
      [],
    )
    try {
      const tables = await dialect.introspect([name])
      const seam = createSeam({ stores: { db: sqlStore({ dialect, tables }) } })
      const fixture = await seam.setup(contract)
      if (fixture.verdict !== "satisfied" || !(await seam.verify(contract)).passed) {
        throw new Error("The packed PostgreSQL adapter did not round-trip the fixture")
      }
    } finally {
      await dialect.query(`DROP TABLE ${name}`, [])
    }
  } finally {
    await dialect.close()
  }
}
