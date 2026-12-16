import { afterAll, beforeAll, describe, expect, test } from "vitest"
import type { StoreRecord, SeamValue, StoreAdapter } from "seam-core"
import { KIT_RESOURCES, conformanceSuite, type ConformanceHarness } from "seam-core/testkit"
import type { Dialect } from "../dialect.js"
import { sqlStore } from "../store.js"
import { databases, required } from "./dialects.js"

for (const database of databases) {
  const name = `${database.name} (SEAM_TEST_${database.name.toUpperCase()}_URL)`
  if (!required(name, database.url)) {
    describe.skip(`${database.name}: Seam conformance`, () => test("skipped", async () => {}))
    continue
  }
  let dialect: Dialect | undefined
  let store: StoreAdapter | undefined
  const connected = () => {
    if (!dialect || !store) throw new Error("[test] not connected")
    return { dialect, store }
  }
  // Writes on behalf of the application, with the dialect's own value mapping.
  const write = async (
    verb: "insert" | "update" | "delete",
    resource: string,
    values: Record<string, SeamValue>,
    where: StoreRecord = {},
  ) => {
    const { dialect } = connected()
    const table = (await dialect.introspect([resource]))[0]!
    const column = (n: string) => table.columns.find((c) => c.name === n)!
    const params: unknown[] = []
    const mark = (value: SeamValue, n: string) => {
      params.push(dialect.toDriver(value, column(n)))
      return dialect.placeholder(params.length)
    }
    const q = dialect.quote
    if (verb === "insert") {
      const names = Object.keys(values)
      const marks = names.map((n) => mark(values[n]!, n))
      await dialect.query(
        `INSERT INTO ${q(resource)} (${names.map(q).join(", ")}) VALUES (${marks.join(", ")})`,
        params,
      )
      return
    }
    const set = Object.entries(values).map(([n, v]) => `${q(n)} = ${mark(v, n)}`)
    const cond = Object.entries(where).map(([n, v]) => `${q(n)} = ${mark(v, n)}`)
    const sql =
      verb === "update"
        ? `UPDATE ${q(resource)} SET ${set.join(", ")} WHERE ${cond.join(" AND ")}`
        : `DELETE FROM ${q(resource)} WHERE ${cond.join(" AND ")}`
    await dialect.query(sql, params)
  }

  const harness: ConformanceHarness = {
    get store() {
      return connected().store
    },
    async reset() {
      for (const table of KIT_RESOURCES) await connected().dialect.query(`DELETE FROM ${table}`, [])
    },
    insert: (resource, values) => write("insert", resource, values),
    update: (resource, location, changes) => write("update", resource, changes, location),
    remove: (resource, location) => write("delete", resource, {}, location),
  }

  describe(database.name, () => {
    beforeAll(async () => {
      dialect = database.connect()
      for (const statement of database.kitDdl) await dialect.query(statement, [])
      store = sqlStore({ dialect, tables: await dialect.introspect([...KIT_RESOURCES]) })
    })
    afterAll(async () => {
      await dialect?.close()
    })
    conformanceSuite(database.name, harness, { describe, test }, { cases: 25, timeout: 120_000 })
    test("the target names the database the server reports (ADR 0017)", async () => {
      const target = await connected().store.target()
      expect(target).toEqual({
        kind: "external",
        system: database.name === "mysql" ? "mysql" : "postgresql",
        endpoint: new URL(database.url!).host,
        names: [new URL(database.url!).pathname.slice(1)],
      })
    })
  })
}
