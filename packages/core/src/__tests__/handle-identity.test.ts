/**
 * An entry handle names one declaration (ADR 0018). A handle from another
 * manifest, another branch, a removed entry or a forged object is refused
 * when the manifest is defined, never resolved by its key.
 */

import { describe, expect, test } from "vitest"
import {
  createSeam,
  defineManifest,
  defineStore,
  expr,
  memoryStore,
  resourceType,
  type EntryHandle,
} from "../index.js"

const db = defineStore("db", {
  customers: resourceType<{ id: number; name: string }>(),
  orders: resourceType<{ id: number; customer_id: number }>(),
  people: resourceType<{ id: number; name: string }>(),
})
const other = defineStore("other", {
  customers: resourceType<{ id: number; name: string }>(),
})

const a = defineManifest("a", (m) => ({
  customer: m.entry("customer", db.customers, { id: 1, name: "Alice" }),
}))
const b = defineManifest("b", (m) => ({
  customer: m.entry("customer", db.customers, { id: 2, name: "Bob" }),
}))

const refused = /not declared by this manifest|another declaration|not an entry handle|removed/

describe("an entry handle names one declaration", () => {
  test("a reference to another manifest's entry of the same key never verifies (reproduction)", async () => {
    const store = memoryStore({ customers: { key: ["id"] }, orders: { key: ["id"] } })
    const seam = createSeam({ stores: { db: store } })
    // Defining it must fail; if it did not, verification must not pass.
    let c
    try {
      c = b.extend("order", (m) => {
        m.entry("order", db.orders, { id: 5, customer_id: expr.ref(a.handles.customer, "id") })
      })
    } catch (error) {
      expect(String(error)).toMatch(/not declared by this manifest|another declaration/)
      return
    }
    await seam.setup(b)
    store.insert("orders", { id: 5, customer_id: 2 })
    expect((await seam.verify(c)).passed).toBe(false)
  })

  test("references, updates and removals by another manifest's handle are refused", () => {
    expect(() =>
      b.extend("ref", (m) => {
        m.entry("order", db.orders, { id: 5, customer_id: expr.ref(a.handles.customer, "id") })
      }),
    ).toThrow(refused)
    expect(() =>
      b.extend("updated", (m) => m.update(a.handles.customer, { name: "Robert" })),
    ).toThrow(refused)
    expect(() => b.extend("removed", (m) => m.remove(a.handles.customer))).toThrow(refused)
  })

  test("the same key on another resource or another store is another declaration", () => {
    const people = defineManifest("people", (m) => ({
      customer: m.entry("customer", db.people, { id: 1, name: "Alice" }),
    }))
    const elsewhere = defineManifest("elsewhere", (m) => ({
      customer: m.entry("customer", other.customers, { id: 1, name: "Alice" }),
    }))
    for (const parent of [people, elsewhere]) {
      expect(() => parent.extend("x", (m) => m.update(a.handles.customer, { name: "B" }))).toThrow(
        refused,
      )
      expect(() =>
        parent.extend("y", (m) => {
          m.entry("order", db.orders, { id: 5, customer_id: expr.ref(a.handles.customer, "id") })
        }),
      ).toThrow(refused)
    }
  })

  test("a sibling's own entry is refused; an entry from the common ancestor is accepted", () => {
    const root = defineManifest("root", (m) => ({
      customer: m.entry("customer", db.customers, { id: 1, name: "Alice" }),
    }))
    const left = root.extend("left", (m) => ({
      order: m.entry("order", db.orders, { id: 5, customer_id: 1 }),
    }))
    const right = root.extend("right", (m) => {
      m.entry("order", db.orders, { id: 6, customer_id: 1 })
    })
    expect(() =>
      right.extend("r2", (m) => m.update(left.handles.order, { customer_id: 2 })),
    ).toThrow(refused)
    // The common ancestor's handle names the same declaration in both branches.
    expect(() =>
      right.extend("r3", (m) => {
        m.update(root.handles.customer, { name: "A" })
        m.entry("o2", db.orders, { id: 7, customer_id: expr.ref(left.handles.customer, "id") })
      }),
    ).not.toThrow()
  })

  test("a removed entry's handle is refused in references, updates and scopes", () => {
    const removed = a.extend("gone", (m) => m.remove(a.handles.customer))
    expect(() =>
      removed.extend("x", (m) => {
        m.entry("order", db.orders, { id: 5, customer_id: expr.ref(a.handles.customer, "id") })
      }),
    ).toThrow(refused)
    expect(() => removed.extend("y", (m) => m.update(a.handles.customer, { name: "B" }))).toThrow(
      refused,
    )
    expect(() =>
      removed.extend("z", (m) =>
        m.complete(db.orders, { customer_id: expr.ref(a.handles.customer, "id") }),
      ),
    ).toThrow(refused)
  })

  test("a copied or forged handle is refused", () => {
    const forged = { key: "customer", store: "db", resource: "customers" } as EntryHandle<
      typeof db.customers
    >
    const copied = { ...a.handles.customer }
    for (const handle of [forged, copied]) {
      expect(() =>
        a.extend("x", (m) => {
          m.entry("order", db.orders, { id: 5, customer_id: expr.ref(handle, "id") })
        }),
      ).toThrow(refused)
      expect(() => a.extend("y", (m) => m.update(handle, { name: "B" }))).toThrow(refused)
      expect(() => a.extend("z", (m) => m.remove(handle))).toThrow(refused)
    }
  })

  test("nested references and scope conditions are checked the same way", () => {
    expect(() =>
      b.extend("nested", (m) => {
        m.entry("order", db.orders, {
          id: 5,
          customer_id: expr.ref(b.handles.customer, "id"),
        })
        m.absent(db.orders, { customer_id: expr.ref(a.handles.customer, "id") })
      }),
    ).toThrow(refused)
  })

  test("inherited() names the parent's declaration", () => {
    const child = a.extend("child", (m) => ({ again: m.inherited("customer", db.customers) }))
    expect(child.handles.again).toBe(a.handles.customer)
    expect(() => a.extend("wrong", (m) => m.inherited("customer", db.people))).toThrow(
      /declared as/,
    )
  })

  test("within one manifest and down a chain, handles work", () => {
    const m1 = defineManifest("m1", (m) => {
      const customer = m.entry("customer", db.customers, { id: 1, name: "Alice" })
      const order = m.entry("order", db.orders, { id: 5, customer_id: expr.ref(customer, "id") })
      return { customer, order }
    })
    const m2 = m1.extend("m2", (m) => m.update(m1.handles.customer, { name: "A" }))
    const m3 = m2.extend("m3", (m) => {
      m.update(m1.handles.order, { customer_id: expr.ref(m1.handles.customer, "id") })
      m.remove(m1.handles.order)
    })
    expect(m3.layers).toEqual(["m1", "m2", "m3"])
  })
})

describe("published handles", () => {
  test("a definition with no published handles exposes a frozen map", () => {
    const empty = defineManifest("empty", () => {})
    expect(Object.isFrozen(empty.handles)).toBe(true)
    const concise = defineManifest("concise", (m) => m.entry("c", db.customers, { id: 1 }))
    expect(Object.isFrozen(concise.handles)).toBe(true)
  })

  test("a symbol-named handle is published and inherited", () => {
    const published = Symbol("customer")
    const parent = defineManifest("symbol", (m) => ({
      [published]: m.entry("c", db.customers, { id: 1 }),
    }))
    const child = parent.extend("updated", (m) => m.update(parent.handles[published], { id: 2 }))
    expect(child.handles[published]).toBe(parent.handles[published])
    expect(child.handles[published].key).toBe("c")
    expect(() =>
      parent.extend("clash", (m) => ({ [published]: m.entry("d", db.customers, { id: 3 }) })),
    ).toThrow(/already publishes/)
  })

  test("a child may not publish a different handle under a parent's name", () => {
    expect(() =>
      a.extend("clash", (m) => ({
        customer: m.entry("customer2", db.customers, { id: 3, name: "C" }),
      })),
    ).toThrow(/already publishes "customer"/)
  })

  test("a definition may not publish a handle it does not hold", () => {
    expect(() => b.extend("foreign", () => ({ alien: a.handles.customer }))).toThrow(refused)
  })

  test("the same handle under its parent's name is accepted", () => {
    expect(() => a.extend("same", () => ({ customer: a.handles.customer }))).not.toThrow()
  })
})

describe("review of #119", () => {
  test("an async definition is refused, never truncated", async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => unhandled.push(reason)
    process.on("unhandledRejection", onUnhandled)
    try {
      expect(() =>
        // @ts-expect-error a definition is synchronous
        defineManifest("async", async (m) => {
          m.entry("c", db.customers, { id: 1, name: "C" })
          await null
          m.entry("d", db.customers, { id: 2, name: "D" })
        }),
      ).toThrow(/synchronous.*promise/)
      await new Promise((resolve) => setTimeout(resolve, 10))
      expect(unhandled).toEqual([])
    } finally {
      process.off("unhandledRejection", onUnhandled)
    }
  })

  test("other non-plain return values are refused", () => {
    class Box {
      constructor(readonly customer: unknown) {}
    }
    expect(() =>
      defineManifest(
        "box",
        // @ts-expect-error not a plain object of handles
        (m) => new Box(m.entry("c", db.customers, { id: 1, name: "C" })),
      ),
    ).toThrow(/plain object/)
  })

  test("a handle published as __proto__ is an own property", () => {
    const m = defineManifest("proto", (m) => ({
      ["__proto__"]: m.entry("c", db.customers, { id: 1, name: "C" }),
    }))
    expect(Object.keys(m.handles)).toEqual(["__proto__"])
    expect(Object.getPrototypeOf(m.handles)).toBe(Object.prototype)
  })

  test("defineStore refuses values that are not resource types", () => {
    expect(() => defineStore("x", { a: { qty: 1 } })).toThrow(/not a resource type/)
    expect(() => defineStore("x", { a: "rows" })).toThrow(/not a resource type/)
    expect(() => defineStore("x", { a: { name: 3 } })).toThrow(/not a resource type/)
    expect(() => defineStore("x", { a: new Date() })).toThrow(/not a resource type/)
    expect(() => defineStore("x", { a: Object.create({ name: "inherited" }) })).toThrow(
      /not a resource type/,
    )
    expect(defineStore("x", { a: resourceType<{ id: number }>("t_a") }).a).toEqual({
      store: "x",
      resource: "t_a",
    })
  })

  test("an unannotated manifest or handle checks nothing silently: it has no fields", () => {
    const compileTimeOnly = (p: import("../index.js").Manifest, h: EntryHandle) => {
      // @ts-expect-error an unparameterized manifest publishes no handles
      void p.handles.customer
      // @ts-expect-error an unparameterized handle has no fields
      void expr.ref(h, "id")
      defineManifest("x", (m) => {
        // @ts-expect-error nor does an update through it accept any
        m.update(h, { name: "A" })
      })
    }
    void compileTimeOnly
  })
})
