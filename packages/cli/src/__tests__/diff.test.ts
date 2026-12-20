/** `seam diff` never reports "no change" for what it could not compare. */

import { describe, expect, test } from "vitest"
import { diff, withRelated, type Diff } from "../diff.js"
import type { CaptureFile, Row, StoreCapture, TableCapture } from "../model.js"

const field = (name: string) =>
  ({ name, type: "string", dbType: "text", nullable: true, generated: false }) as const

function table(name: string, rows: Row[] | undefined, extra: Partial<TableCapture> = {}): TableCapture {
  const names = [...new Set((rows ?? []).flatMap((r) => Object.keys(r)))]
  return {
    name,
    status: rows ? "complete" : "partial",
    reasons: rows ? [] : ["more than 1 rows (the row limit); no rows are kept"],
    fields: (extra.fields ?? (names.length ? names : ["id"]).map(field)),
    primaryKey: ["id"],
    uniqueKeys: [],
    foreignKeys: [],
    redacted: [],
    digest: false,
    ...(rows ? { rows } : {}),
    ...extra,
  }
}

const store = (...tables: TableCapture[]): StoreCapture => ({
  status: "captured",
  system: "postgres",
  endpoint: "localhost:5432",
  names: ["app_test"],
  consistency: "transaction",
  startedAt: "2026-12-20T00:00:00Z",
  endedAt: "2026-12-20T00:00:01Z",
  tables,
})

const file = (name: string, stores: Record<string, StoreCapture>): CaptureFile => ({
  format: "seam-capture/1",
  name,
  createdAt: "2026-12-20T00:00:00Z",
  stores,
})

const run = (a: Record<string, StoreCapture>, b: Record<string, StoreCapture>): Diff => {
  const from = file("a", a)
  const to = file("b", b)
  return withRelated(diff(from, to), from, to)
}
const only = (d: Diff) => d.stores[0]!.tables[0]!

describe("seam diff", () => {
  test("rows are matched by primary key: insert, update with unchanged context, delete", () => {
    const d = run(
      { db: store(table("t", [{ id: 1, v: "x", w: "same" }, { id: 2, v: "y", w: "z" }])) },
      { db: store(table("t", [{ id: 1, v: "X", w: "same" }, { id: 3, v: "n", w: "z" }])) },
    )
    expect(d.certain).toBe(true)
    expect(only(d)).toMatchObject({
      inserted: [{ key: { id: 3 } }],
      updated: [{ key: { id: 1 }, changed: [{ field: "v", before: "x", after: "X" }], unchanged: { id: 1, w: "same" } }],
      deleted: [{ key: { id: 2 } }],
      unchanged: 0,
    })
  })

  test("a table that was not read completely on either side is uncertain and not compared", () => {
    for (const [a, b] of [
      [undefined, [{ id: 1 }]],
      [[{ id: 1 }], undefined],
    ] as const) {
      const d = run({ db: store(table("t", a && [...a])) }, { db: store(table("t", b && [...b])) })
      expect(d.certain).toBe(false)
      expect(only(d)).toMatchObject({ certain: false, unchanged: null, inserted: [], deleted: [] })
    }
  })

  test("a store missing, failed or unsupported on either side makes the diff uncertain", () => {
    const failed: StoreCapture = { status: "failed", reason: "connection refused" }
    expect(run({ db: store() }, {}).certain).toBe(false)
    expect(run({ db: failed }, { db: store() }).certain).toBe(false)
    expect(run({ db: { status: "unsupported", reason: "-" } }, { db: { status: "unsupported", reason: "-" } }).certain).toBe(false)
    const excluded: StoreCapture = { status: "excluded", reason: "-" }
    expect(run({ db: excluded }, { db: excluded }).certain).toBe(true)
  })

  test("rows without a primary key are compared as a multiset", () => {
    const keyless = (rows: Row[]) => table("log", rows, { primaryKey: [] })
    const d = run(
      { db: store(keyless([{ m: "a" }, { m: "a" }, { m: "b" }])) },
      { db: store(keyless([{ m: "a" }, { m: "b" }, { m: "b" }])) },
    )
    expect(only(d)).toMatchObject({
      certain: true,
      inserted: [{ key: null, row: { m: "b" } }],
      deleted: [{ key: null, row: { m: "a" } }],
      unchanged: 2,
    })
  })

  test("schema changes are reported and make the table uncertain", () => {
    const d = run(
      { db: store(table("t", [{ id: 1, v: "x" }])) },
      { db: store(table("t", [{ id: 1, v: "x", added: "y" }])) },
    )
    expect(only(d)).toMatchObject({ certain: false, notes: ["columns added: added"] })
  })

  test("a changed primary key is uncertain", () => {
    const d = run(
      { db: store(table("t", [{ id: 1, v: "x" }])) },
      { db: store(table("t", [{ id: 1, v: "x" }], { primaryKey: ["v"] })) },
    )
    expect(only(d).certain).toBe(false)
  })

  test("rows captured with different redaction or digest settings are not compared", () => {
    const d = run(
      { db: store(table("t", [{ id: 1, v: "x" }])) },
      { db: store(table("t", [{ id: 1, v: { $hmac: "00" } }], { redacted: ["v"] })) },
    )
    expect(only(d)).toMatchObject({ certain: false, unchanged: null, updated: [] })
  })

  test("created and dropped tables are reported with their rows", () => {
    const d = run({ db: store() }, { db: store(table("t", [{ id: 1 }])) })
    expect(only(d)).toMatchObject({ certain: true, notes: ["created"], inserted: [{ key: { id: 1 } }] })
    expect(run({ db: store(table("t", undefined)) }, { db: store() }).certain).toBe(false)
  })

  test("related rows carry their own state, and 'unknown' when their table was not read", () => {
    const parent = (rows: Row[] | undefined) => table("parent", rows)
    const child = (rows: Row[]) =>
      table("child", rows, { foreignKeys: [{ columns: ["parent_id"], table: "parent", references: ["id"] }] })
    const d = run(
      { db: store(parent([{ id: 1, v: "a" }, { id: 2, v: "b" }]), child([])) },
      {
        db: store(
          parent([{ id: 1, v: "a" }]),
          child([{ id: 10, parent_id: 1 }, { id: 11, parent_id: 2 }, { id: 12, parent_id: null }]),
        ),
      },
    )
    const inserted = d.stores[0]!.tables.find((t) => t.name === "child")!.inserted
    expect(inserted.map((r) => r.related.map((x) => x.state))).toEqual([["unchanged"], ["missing"], []])

    const unread = run(
      { db: store(parent(undefined), child([])) },
      { db: store(parent(undefined), child([{ id: 10, parent_id: 1 }])) },
    )
    expect(unread.stores[0]!.tables.find((t) => t.name === "child")!.inserted[0]!.related).toMatchObject([
      { table: "parent", state: "unknown" },
    ])
  })
})
