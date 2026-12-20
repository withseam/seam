import { expect, test } from "vitest"
import {
  defineStore,
  resourceType,
  createSandbox,
  createSeam,
  defineManifest,
  expr,
  memoryStore,
  resource,
  Instant,
} from "../index.js"
import { oracle } from "./support/oracle.js"

const spec = { key: ["id"], generated: ["id"] }
const n = resource("db", "nodes"),
  l = resource("db", "labels"),
  f = resource("db", "files")
function fresh() {
  const db = memoryStore({ nodes: spec, labels: spec, files: spec })
  const sandbox = createSandbox({ stores: { db } })
  return { db, sandbox, seam: createSeam({ sandbox }) }
}

test("agrees with exhaustive assignment on acyclic graphs, including rendering collisions", async () => {
  const now = Instant.parse("2026-01-01T00:00:00Z")
  for (const flip of [false, true])
    for (const a of ["1", "12"])
      for (const b of ["23", "3"])
        for (const path of ["x123", "x13", "x1223", "x999"])
          for (const owner of [0, 1, 2]) {
            const { seam, db, sandbox } = fresh()
            const ns = [
                { id: 1, k: a },
                { id: 2, k: "12" },
              ],
              ls = [
                { id: 3, k: b },
                { id: 4, k: "3" },
              ]
            if (flip) {
              ns.reverse()
              ls.reverse()
            }
            for (const row of ns) db.insert("nodes", { ...row, tag: "x" })
            for (const row of ls) db.insert("labels", { ...row, tag: "y" })
            db.insert("files", { id: 5, path, owner })
            const m = defineManifest("trial", (m) => {
              const node = () => m.entry("node", n, { id: expr.generated(), tag: "x" })
              const label = () => m.entry("label", l, { id: expr.generated(), tag: "y" })
              const pair = flip ? { y: label(), x: node() } : { x: node(), y: label() }
              const { x, y } = pair
              m.entry("file", f, {
                path: expr.concat("x", expr.ref(x, "k"), expr.ref(y, "k")),
                ...(owner ? { owner: expr.ref(x, "id") } : {}),
              })
            })
            const truth = await oracle(sandbox, m, { now })
            const r = await seam.verify(m)
            expect(r.coverage.verdict).toBe(truth.holds ? "satisfied" : "violated")
            if (truth.holds) {
              for (const [key, id] of truth.bound)
                expect(r.snapshot.entries[key]!.location).toEqual(truth.locationOf(key, id))
              for (const key of truth.ambiguous)
                expect(r.snapshot.entries[key]!.identity).toBe("ambiguous")
            }
          }
})

test("setup orders writes by references and reads the new generated ID on each target", async () => {
  const contract = defineManifest("objects", (m) => {
    const parent = m.entry("z", n, { id: expr.generated(), tag: "x" })
    const path = expr.concat("obj/", expr.ref(parent, "id"), ".png")
    m.entry("a", f, { path })
    m.complete(f, { path })
    m.absent(f, { path: expr.concat("old/", expr.ref(parent, "id")) })
  })
  for (const shift of [0, 1]) {
    const { db, seam } = fresh()
    if (shift) db.insert("nodes", { tag: "spare" })
    const before = await seam.setup(contract)
    const path = `obj/${1 + shift}.png`
    expect(db.all("files")[0]!.path).toBe(path)
    await seam.assert(contract, { before })
    db.insert("files", { path })
    expect((await seam.verify(contract)).coverage.verdict).toBe("violated")
  }
})

test("live references follow changes with before, even inside a carried structure", async () => {
  const { db, seam } = fresh()
  const start = defineManifest("initial", (m) => {
    const source = m.entry("source", n, { code: "old" })
    const path = expr.concat("p/", expr.ref(source, "code"))
    m.entry("file", f, { path, data: expr.object({ path, other: "same" }) })
    return { source }
  })
  const changed = start.extend("changed", (m) => m.update(start.handles.source, { code: "new" }))
  const before = await seam.setup(start)
  db.update("nodes", { code: "old" }, { code: "new" })
  expect((await seam.verify(changed, { before })).passed).toBe(false)
  db.update("files", { path: "p/old" }, { path: "p/new" })
  expect((await seam.verify(changed, { before })).passed).toBe(false)
  db.update("files", { path: "p/new" }, { data: { path: "p/new", other: "same" } })
  const r = await seam.verify(changed, { before })
  expect(r.passed).toBe(true)
  expect(r.coverage.entries.file!.fields.path).toMatchObject({
    expression: "reference",
    references: ["source"],
    against: "expression",
  })
})

test("invalid source candidates are refused before a successful branch can hide them", async () => {
  const m = defineManifest("bad", (m) => {
    const a = m.entry("a", n, { tag: "x" })
    m.entry("b", f, { path: expr.concat("/", expr.ref(a, "v")) })
  })
  for (const v of [true, null, 0.5, 2 ** 53, {}]) {
    const { db, seam } = fresh()
    db.insert("nodes", { tag: "x", v: 1 })
    db.insert("nodes", { tag: "x", v })
    db.insert("files", { path: "/1" })
    await expect(seam.verify(m)).rejects.toThrow(/expr.concat.*a.v/)
  }
})

test("binding refuses secret sources and cycles before writing", async () => {
  const db = memoryStore({ nodes: { ...spec, secrets: ["private"] }, files: spec })
  const seam = createSeam({ stores: { db: { ...db, checkSecret: async () => false } } })
  const root = defineManifest("root", (m) => ({ a: m.entry("a", n, { tag: "x" }) }))
  const secret = root.extend("secret", (m) =>
    m.entry("b", f, { path: expr.concat("/", expr.ref(root.handles.a, "private")) }),
  )
  const cycle = root.extend("cycle", (m) =>
    m.update(root.handles.a, { tag: expr.concat("/", expr.ref(root.handles.a, "id")) }),
  )
  await expect(seam.setup(secret)).rejects.toThrow(/cannot reference the secret field/)
  await expect(seam.setup(cycle)).rejects.toThrow(/reference cycle/)
  expect(db.all("nodes")).toEqual([])
})

test("typed refs accept only renderable inputs", () => {
  const { items } = defineStore("db", {
    items: resourceType<{ id: bigint; extra: string | null; flag: boolean; path: string }>(),
  })
  defineManifest("typed", (m) => {
    const a = m.entry("a", items, { id: 1n })
    const path = expr.concat("/", expr.ref(a, "id"))
    m.entry("b", items, { path })
    if (false) {
      // @ts-expect-error nullable input
      expr.concat("/", expr.ref(a, "extra"))
      // @ts-expect-error boolean input
      expr.concat("/", expr.ref(a, "flag"))
      const mixed = ["prefix", expr.ref(a, "flag")]
      // @ts-expect-error spreading cannot hide a boolean reference
      expr.concat(...mixed)
      // @ts-expect-error string output
      m.entry("c", items, { id: path })
    }
  })
  // @ts-expect-error expressions other than references cannot be interpolated
  expect(() => expr.concat("prefix", expr.generated())).toThrow(/only strings/)
})

test("a derived scope cannot silently narrow partitioned discovery", async () => {
  const db = memoryStore({ nodes: spec, files: { key: ["bucket", "id"] } })
  const store = {
    ...db,
    resources: {
      ...db.resources,
      files: {
        ...db.resources.files!,
        capabilities: { setup: true, discover: { partition: ["bucket"] } },
      },
    },
  }
  const seam = createSeam({ stores: { db: store } })
  const literal = defineManifest("literal", (m) => {
    m.absent(f, { bucket: expr.concat("bucket", "-one") })
  })
  await seam.setup(literal)
  await seam.assert(literal)
  const m = defineManifest("partition", (m) => {
    const source = m.entry("source", n, { id: expr.generated(), tag: "x" })
    m.absent(f, { bucket: expr.concat("bucket-", expr.ref(source, "id")) })
  })
  await expect(seam.setup(m)).rejects.toThrow(/requires a concrete value for bucket/)
  await expect(seam.verify(m)).rejects.toThrow(/requires a concrete value for bucket/)
  expect(db.all("nodes")).toEqual([])
})

test("a missing field cannot render the text undefined", async () => {
  const m = defineManifest("missing", (m) => {
    const source = m.entry("source", n, { tag: "x" })
    m.entry("file", f, { path: expr.concat("/", expr.ref(source, "code")) })
  })
  const { db, seam } = fresh()
  await expect(seam.setup(m)).rejects.toMatchObject({
    cause: expect.objectContaining({ message: expect.stringMatching(/not available/) }),
  })
  db.insert("files", { path: "/undefined" })
  expect((await seam.verify(m)).coverage.verdict).toBe("violated")
})

test("an inherited event and a new row can both contribute parts", async () => {
  const db = memoryStore({
    nodes: spec,
    labels: { ...spec, kind: "event", occurredAt: "at" },
    files: spec,
  })
  const seam = createSeam({ stores: { db } })
  const date = Instant.parse("2026-01-01T00:00:00Z")
  db.insert("labels", { id: 2, at: date, code: "ok" })
  const event = defineManifest("label", (m) => ({ label: m.entry("label", l, { code: "ok" }) }))
  const before = await seam.assert(event, { window: { start: date, end: date } })
  const doc = event.extend("doc", (m) => {
    const node = m.entry("node", n, { key: 9007199254740993n })
    m.entry("file", f, {
      path: expr.concat(expr.ref(event.handles.label, "code"), "/", expr.ref(node, "key")),
    })
  })
  db.insert("nodes", { key: 9007199254740993n })
  db.insert("files", { path: "ok/9007199254740993" })
  await seam.assert(doc, { before })
})
