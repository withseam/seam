import { describe, expect, test } from "vitest"
import type { Dialect, Row } from "../dialect.js"
import { resourceSpec, type SqlTable } from "../schema.js"
import { sqlStore } from "../store.js"

const table: SqlTable = {
  name: "t",
  primaryKey: ["id"],
  columns: [
    { name: "id", type: "number", nullable: false, generated: false },
    { name: "__proto__", type: "string", nullable: true, generated: false },
  ],
}

describe("SQL store without a database", () => {
  test("a column named __proto__ is written as a column", async () => {
    let inserted: Row | undefined
    const dialect = {
      name: "fake",
      quote: (s: string) => s,
      placeholder: () => "?",
      query: async () => [],
      insert: async (_t: SqlTable, row: Row) => {
        inserted = row
        return row
      },
      toDriver: (v: unknown) => v,
      fromDriver: (v: unknown) => (v === undefined ? null : v),
      introspect: async () => [],
      close: async () => {},
    } as unknown as Dialect
    const store = sqlStore({ dialect, tables: [table] })
    const values = JSON.parse('{"id": 1, "__proto__": "x"}') as Record<string, never>
    await store.materialize("t", values)
    expect(Object.keys(inserted!).sort()).toEqual(["__proto__", "id"])
  })

  test("an approximate primary key is refused", () => {
    expect(() =>
      resourceSpec({
        name: "f",
        primaryKey: ["k"],
        columns: [
          { name: "k", type: "number", nullable: false, generated: false, approximate: true },
        ],
      }),
    ).toThrow(/approximate/)
  })
})
