import { getTableName, is, Table } from "drizzle-orm"
import { defineStore, type Store } from "@withseam/core"
import { sqlStore, type Dialect, type SqlStore } from "@withseam/sql"
import type { DrizzleSchema } from "./schema.js"
import { drizzleTables } from "./table-metadata.js"

/** Typed manifest resources and a connection factory for one named store. */
export interface DrizzleStore<Name extends string, Schema> {
  readonly resources: Store<Name, DrizzleSchema<Schema>>
  bind(dialect: Dialect): Readonly<Record<Name, SqlStore>>
}

/**
 * Pass an application's Drizzle schema module. Non-table exports are ignored.
 * Resource handles are defined without a connection and can be reused when
 * binding the same manifest to independent test databases.
 */
export function defineDrizzleStore<
  const Name extends string,
  const Schema extends Record<string, unknown>,
>(name: Name, schema: Schema): DrizzleStore<Name, Schema> {
  const byName = new Map<string, Table>()
  const descriptors: [string, { readonly name: string }][] = []
  for (const [exportName, value] of Object.entries(schema)) {
    if (!is(value, Table)) continue
    const tableName = getTableName(value)
    const previous = byName.get(tableName)
    if (previous !== undefined && previous !== value)
      throw new Error(`[@withseam/drizzle] more than one table definition for "${tableName}"`)
    byName.set(tableName, value)
    descriptors.push([exportName, { name: tableName }])
  }
  const resources = defineStore(name, Object.fromEntries(descriptors) as DrizzleSchema<Schema>)
  return Object.freeze({
    resources,
    bind(dialect: Dialect) {
      const tables = drizzleTables([...byName.values()], dialect.name)
      return Object.freeze({ [name]: sqlStore({ dialect, tables }) }) as Readonly<
        Record<Name, SqlStore>
      >
    },
  })
}
