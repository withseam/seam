import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { postgresDialect } from "@withseam/sql/postgres"

const seam = (...args: string[]) =>
  spawnSync(join("node_modules", ".bin", "seam"), args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })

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
    await admin.query(`CREATE TABLE ${schema}.bulk (id INTEGER PRIMARY KEY, body TEXT)`, [])
    const before = seam("capture", "before")
    assert.equal(before.status, 0, before.stderr)
    await admin.query(`INSERT INTO ${schema}.accounts VALUES (1, 'packed-canary')`, [])
    // Large enough that a pipe cannot take it in one write before the process exits.
    await admin.query(
      `INSERT INTO ${schema}.bulk SELECT n, repeat('x', 200) FROM generate_series(1, 3000) AS n`,
      [],
    )
    const after = seam("capture", "after")
    assert.equal(after.status, 0, after.stderr)
    const diff = seam("diff", "before", "after", "--json")
    assert.equal(diff.status, 0, diff.stderr)
    assert.ok(diff.stdout.length > 256 * 1024)
    const result = JSON.parse(diff.stdout)
    assert.equal(result.certain, true)
    const inserted = (name: string) =>
      result.stores[0].tables.find((t: { name: string }) => t.name === name).inserted.length
    assert.equal(inserted("accounts"), 1)
    assert.equal(inserted("bulk"), 3000)
    assert.ok(!readFileSync(join(".seam", "captures", "after.json"), "utf8").includes("packed-canary"))
    assert.match(readFileSync(join(".seam", ".gitignore"), "utf8"), /^\*$/m)
  } finally {
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`, [])
    await admin.close()
  }
}
