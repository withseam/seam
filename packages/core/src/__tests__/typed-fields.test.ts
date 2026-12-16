import { describe, expect, test } from "vitest"
import {
  createSeam,
  defineManifest,
  defineStore,
  expr,
  memoryStore,
  resource,
  resourceType,
  rule,
} from "../index.js"

type Json = string | number | boolean | null | readonly Json[] | { readonly [key: string]: Json }

const docs = defineStore("db", {
  docs: resourceType<{ id: number; title: string; payload: Json | null }, "id">(),
}).docs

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
  test("an untyped scope cannot use generated values nested in a condition", async () => {
    const store = db()
    const seam = createSeam({ stores: { db: store } })
    const manifest = defineManifest("s", (s) => {
      s.entry("a", docs, { title: "first" })
      s.absent(resource("db", "docs"), { payload: expr.object({ value: expr.generated() }) })
    })
    await expect(seam.setup(manifest)).rejects.toThrow(/absent\(docs\)\.payload\.value: generated/)
    expect(store.all("docs")).toEqual([])
    await expect(seam.verify(manifest)).rejects.toThrow(/absent\(docs\)\.payload\.value: generated/)
  })

  test("a json field accepts JSON-compatible rules, references and structures", async () => {
    const store = db()
    const seam = createSeam({ stores: { db: store } })
    const manifest = defineManifest("s", (s) => {
      const a = s.entry("a", docs, { id: expr.generated(), title: "t", payload: rule.token() })
      s.entry("b", docs, {
        id: expr.generated(),
        title: "u",
        payload: expr.ref(a, "title"),
      })
      s.entry("c", docs, {
        id: expr.generated(),
        title: "v",
        payload: expr.object({
          title: expr.ref(a, "title"),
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
      s.entry("a", docs, { id: 1, title: "first" })
      // The types refuse the bigint too; binding refuses it at run time all the same.
      // @ts-expect-error a bigint is not JSON
      s.entry("b", docs, { id: 2, title: "second", payload: expr.object({ nested: 1n }) })
    })
    await expect(seam.setup(manifest)).rejects.toThrow(/b.payload.nested: the literal is a bigint/)
    expect(store.all("docs")).toEqual([])
    const arrays = defineManifest("s", (s) =>
      // @ts-expect-error a bigint is not JSON
      s.entry("a", docs, { id: 1, title: "t", payload: expr.array([1n]) }),
    )
    await expect(seam.verify(arrays)).rejects.toThrow(/a.payload\[0\]/)
  })
})

// Type-level: the resource type catches at compile time what binding would refuse.
// eslint-disable-next-line no-constant-condition
if (false) {
  defineManifest("types", (s) => {
    const a = s.entry("a", docs, { id: 1, title: "t" })
    // @ts-expect-error a misspelled field
    s.entry("b", docs, { id: 2, titel: "t" })
    // @ts-expect-error a value of the wrong type
    s.entry("c", docs, { id: 3, title: 1 })
    // @ts-expect-error generated() on a field the store does not generate
    s.entry("d", docs, { id: 4, title: expr.generated() })
    // @ts-expect-error a reference to a field the resource does not have
    s.entry("e", docs, { id: 5, payload: expr.ref(a, "missing") })
    // @ts-expect-error a reference of the wrong type (a JSON payload is not a string)
    s.entry("f", docs, { id: 6, title: expr.ref(a, "payload") })
  })
}
