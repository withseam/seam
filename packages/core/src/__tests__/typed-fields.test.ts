import { describe, expect, test } from "vitest"
import { createSeam, defineManifest, expr, memoryStore, rule } from "../index.js"

const db = () =>
  memoryStore({
    docs: {
      key: ["id"],
      generated: ["id"],
      fields: {
        id: { type: "number", nullable: false },
        title: { type: "string", nullable: false },
        payload: { type: "json", nullable: true },
      },
    },
  })

describe("field types are checked when binding (JSON included)", () => {
  test("a json field accepts JSON-compatible rules, references and structures", async () => {
    const store = db()
    const seam = createSeam({ stores: { db: store } })
    const manifest = defineManifest("s", (s) => {
      s.entry("a", "db", "docs", { id: expr.generated(), title: "t", payload: rule.token() })
      s.entry("b", "db", "docs", {
        id: expr.generated(),
        title: "u",
        payload: expr.ref("a", "title"),
      })
      s.entry("c", "db", "docs", {
        id: expr.generated(),
        title: "v",
        payload: expr.object({
          title: expr.ref("a", "title"),
          n: 1,
          list: expr.array([null, "x"]),
        }),
      })
    })
    await expect(seam.setup(manifest)).resolves.toMatchObject({ verdict: "satisfied" })
  })

  test("a non-JSON value nested in a json structure is refused before any write", async () => {
    const store = db()
    const seam = createSeam({ stores: { db: store } })
    const manifest = defineManifest("s", (s) => {
      s.entry("a", "db", "docs", { id: 1, title: "first" })
      s.entry("b", "db", "docs", { id: 2, title: "second", payload: expr.object({ nested: 1n }) })
    })
    await expect(seam.setup(manifest)).rejects.toThrow(/b.payload.nested: the literal is a bigint/)
    expect(store.all("docs")).toEqual([])
    const arrays = defineManifest("s", (s) =>
      s.entry("a", "db", "docs", { id: 1, title: "t", payload: expr.array([1n]) }),
    )
    await expect(seam.verify(arrays)).rejects.toThrow(/a.payload\[0\]/)
  })
})
