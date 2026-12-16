import { afterAll, beforeAll, describe, expect, test } from "vitest"
import type { StoreRecord, SeamValue, StoreAdapter, StoreTarget } from "@withseam/core"
import { KIT_RESOURCES, conformanceSuite, type ConformanceHarness } from "@withseam/core/testkit"
import type { Dialect } from "../dialect.js"
import type { SqlTable } from "../schema.js"
import { sqlStore } from "../store.js"

interface SqlConformanceOptions {
  readonly name: string
  readonly target:
    | Exclude<StoreTarget, { kind: "external" }>
    | Omit<Extract<StoreTarget, { kind: "external" }>, "storage">
  readonly ddl: readonly string[]
  connect(): Dialect
  mapTables?(tables: SqlTable[]): SqlTable[]
}

export function sqlConformance({ name, target, ddl, connect, mapTables }: SqlConformanceOptions) {
  let dialect: Dialect | undefined
  let store: StoreAdapter | undefined
  let tables: SqlTable[]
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
    const table = tables.find((table) => table.name === resource)!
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

  describe(name, () => {
    beforeAll(async () => {
      dialect = connect()
      for (const statement of ddl) await dialect.query(statement, [])
      const discovered = await dialect.introspect([...KIT_RESOURCES])
      tables = mapTables ? mapTables(discovered) : discovered
      store = sqlStore({ dialect, tables })
    })
    afterAll(async () => {
      await dialect?.close()
    })
    conformanceSuite(name, harness, { describe, test }, { cases: 25, timeout: 120_000 })
    test("the target names the database the server reports (ADR 0017)", async () => {
      const actual = await connected().store.target()
      expect(actual).toMatchObject(target)
      expect(actual.storage).toHaveLength(KIT_RESOURCES.length)
    })
  })
}
