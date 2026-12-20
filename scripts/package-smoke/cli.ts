import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { postgresDialect } from "@withseam/sql/postgres"

const seam = (...args: string[]) =>
  spawnSync(join("node_modules", ".bin", "seam"), args, { encoding: "utf8" })

export async function main(url?: string) {
  const help = seam("help")
  assert.equal(help.status, 0, help.stderr)
  assert.match(help.stdout, /capture <name>/)
  if (!url) return

  const schema = `pack_cli_${crypto.randomUUID().slice(0, 8)}`
  const admin = postgresDialect({ connectionString: url })
  const scoped = new URL(url)
  scoped.searchParams.set("options", `-c search_path=${schema}`)
  // The configuration a test suite would share with the CLI, as plain TypeScript.
  writeFileSync(
    "seam.config.ts",
    [
      'import { sqlStore } from "@withseam/sql"',
      'import { postgresDialect } from "@withseam/sql/postgres"',
      `const dialect = postgresDialect({ connectionString: ${JSON.stringify(scoped.href)} })`,
      "export default { stores: { db: sqlStore({ dialect, tables: [] }) } }",
      "",
    ].join("\n"),
  )
  try {
    await admin.query(`CREATE SCHEMA ${schema}`, [])
    await admin.query(`CREATE TABLE ${schema}.accounts (id INTEGER PRIMARY KEY, password TEXT)`, [])
    const before = seam("capture", "before")
    assert.equal(before.status, 0, before.stderr)
    await admin.query(`INSERT INTO ${schema}.accounts VALUES (1, 'packed-canary')`, [])
    const after = seam("capture", "after")
    assert.equal(after.status, 0, after.stderr)
    const diff = seam("diff", "before", "after", "--json")
    assert.equal(diff.status, 0, diff.stderr)
    const result = JSON.parse(diff.stdout)
    assert.equal(result.certain, true)
    assert.equal(result.stores[0].tables[0].inserted.length, 1)
    assert.ok(!readFileSync(join(".seam", "captures", "after.json"), "utf8").includes("packed-canary"))
    assert.match(readFileSync(join(".seam", ".gitignore"), "utf8"), /^\*$/m)
  } finally {
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`, [])
    await admin.close()
  }
}
