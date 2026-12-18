import { describe, expect, test } from "vitest"
import {
  Instant,
  SetupError,
  createSandbox,
  createSeam,
  defineManifest,
  expr,
  fixedClock,
  memoryStore,
  resource,
  rule,
  seededRandom,
  type Clock,
  type ManifestBuilder,
  type StoreAdapter,
  type Snapshot,
} from "../index.js"

const rows = (name: string) => resource("db", name)
const clock = fixedClock(Instant.parse("2026-06-01T10:00:00Z"))
const specs = {
  people: { key: ["id"], generated: ["id"] },
  things: { key: ["id"], generated: ["id"] },
}

function world(store?: (db: ReturnType<typeof memoryStore>) => StoreAdapter) {
  const db = memoryStore(specs)
  const sandbox = createSandbox({ name: "review", stores: { db: store ? store(db) : db } })
  const seam = createSeam({ sandbox, clock, random: seededRandom(1) })
  return { db, seam }
}

describe("setup is checked against what it wrote", () => {
  test("a store that keeps another member of the same rule fails setup", async () => {
    const { seam } = world((db) => ({
      target: async () => ({ kind: "memory" as const }),
      resources: db.resources,
      discover: (r, f) => db.discover(r, f),
      // Writes the other member of oneOf(["a", "b"]).
      materialize: async (r, v) => db.insert(r, { ...v, kind: v.kind === "a" ? "b" : "a" }),
    }))
    const manifest = defineManifest("s", (s) =>
      s.entry("p", rows("people"), { id: expr.generated(), kind: rule.oneOf(["a", "b"]) }),
    )
    const error = (await seam.setup(manifest).catch((e: unknown) => e)) as SetupError
    expect(error).toBeInstanceOf(SetupError)
    expect(error.message).not.toMatch(/setup wrote|"[ab]"/)
    expect(error.failures[0]!.message).toMatch(/setup wrote "[ab]", but the store kept "[ab]"/)
  })

  test("an existing look-alike never stands in for the row setup wrote", async () => {
    const { db, seam } = world((db) => ({
      target: async () => ({ kind: "memory" as const }),
      resources: db.resources,
      discover: (r, f) => db.discover(r, f),
      // Reports what it was given, but stores something else.
      async materialize(r, v) {
        const row = db.insert(r, { ...v, name: "someone else" })
        return { ...row, name: v.name! }
      },
    }))
    db.insert("people", { name: "Alice" })
    const manifest = defineManifest("s", (s) =>
      s.entry("p", rows("people"), { id: expr.generated(), name: "Alice" }),
    )
    await expect(seam.setup(manifest)).rejects.toBeInstanceOf(SetupError)
  })

  test("a failed setup keeps a write receipt, which is never a before snapshot", async () => {
    const { db, seam } = world()
    db.insert("things", { label: "old", owner: 1 })
    const manifest = defineManifest("s", (s) => {
      s.entry("p", rows("people"), { id: 1, name: "x" })
      s.complete(rows("things"), { owner: 1 })
    })
    const error = (await seam.setup(manifest).catch((e: unknown) => e)) as SetupError
    // The receipt keeps where setup wrote, for cleanup.
    expect(error.materialized.p!.location).toEqual({ id: 1 })
    await expect(
      seam.verify(
        manifest.extend("next", () => {}),
        { before: error.materialized as unknown as Snapshot },
      ),
    ).rejects.toThrow(/not a snapshot Seam returned/)
  })

  test("a pattern rule needs a sample that setup can write", () => {
    expect(() => rule.matches(/x/, { sample: "y" })).toThrow(/does not match/)
  })

  test("a manifest with a removal can be set up: the removed entry is simply not created", async () => {
    const { db, seam } = world()
    const root = defineManifest("root", (s) => ({
      a: s.entry("a", rows("people"), { id: 1, name: "a" }),
      b: s.entry("b", rows("people"), { id: 2, name: "b" }),
    }))
    await seam.setup(root.extend("gone", (s) => s.remove(root.handles.a)))
    expect(db.all("people").map((r) => r.name)).toEqual(["b"])
  })

  test("setup's check judges the instant setup sampled, even if the clock moved on", async () => {
    let tick = 0
    const moving: Clock = { now: () => Instant.fromEpochMilliseconds(1_000_000 + tick++ * 1000) }
    const db = memoryStore(specs)
    const seam = createSeam({ stores: { db }, clock: moving, random: seededRandom(1) })
    const exactlyNow = {
      id: "exactlyNow",
      valueType: "instant" as const,
      sample: (ctx: { now: Instant }) => ctx.now,
      member: (v: unknown, ctx: { now: Instant }) =>
        v instanceof Instant && v.equals(ctx.now)
          ? { ok: true as const }
          : { ok: false as const, reason: "moved" },
    }
    const manifest = defineManifest("s", (s) =>
      s.entry("p", rows("people"), { id: 1, at: expr.rule(exactlyNow) }),
    )
    await expect(seam.setup(manifest)).resolves.toMatchObject({ verdict: "satisfied" })
  })
})

describe("names and order never change a verdict", () => {
  test("store and resource names that join the same way stay apart", async () => {
    const one = memoryStore({ c: { key: ["id"], generated: ["id"] } })
    const two = memoryStore({ "b/c": { key: ["id"], generated: ["id"] } })
    const seam = createSeam({ stores: { "a/b": one, a: two }, clock, random: seededRandom(1) })
    one.insert("c", { label: "one" })
    two.insert("b/c", { label: "two" })
    const manifest = defineManifest("s", (s) => {
      s.entry("x", resource("a/b", "c"), { id: expr.generated(), label: "one" })
      s.entry("y", resource("a", "b/c"), { id: expr.generated(), label: "two" })
    })
    expect((await seam.verify(manifest)).failures).toEqual([])
  })

  test("a final-pass scope reference does not depend on type names", async () => {
    const run = async (t1: string, t2: string) => {
      const db = memoryStore(
        Object.fromEntries(
          ["p", "r", "q", t1, t2].map((n) => [n, { key: ["id"], generated: ["id"] }]),
        ),
      )
      const seam = createSeam({ stores: { db }, clock, random: seededRandom(1) })
      const p = db.insert("p", { name: "p" })
      const r = db.insert("r", { parent: p.id! })
      db.insert("q", { r: r.id!, kind: "req" })
      const x1 = db.insert(t1, { label: "x", parent: p.id!, kind: "req" })
      db.insert(t1, { label: "x", parent: p.id!, kind: "other" })
      db.insert(t2, { label: "y", owner: x1.id! })
      const manifest = defineManifest("s", (s: ManifestBuilder) => {
        const P = s.entry("P", rows("p"), { id: expr.generated(), name: "p" })
        const R = s.entry("R", rows("r"), { id: expr.generated(), parent: expr.ref(P, "id") })
        const Q = s.entry("Q", rows("q"), {
          id: expr.generated(),
          r: expr.ref(R, "id"),
          kind: "req",
        })
        // X matches two rows; only its type's completeness, decided in the
        // final pass, would pick one.
        const X = s.entry("X", rows(t1), {
          id: expr.generated(),
          label: "x",
          parent: expr.ref(P, "id"),
        })
        s.complete(rows(t1), { kind: expr.ref(Q, "kind") })
        s.entry("Y", rows(t2), { id: expr.generated(), label: "y" })
        s.complete(rows(t2), { owner: expr.ref(X, "id") })
      })
      const result = await seam.verify(manifest)
      return { passed: result.passed, kinds: result.failures.map((f) => f.kind).sort() }
    }
    const ab = await run("a", "b")
    const ba = await run("b", "a")
    expect(ab).toEqual(ba)
    // The scopes decide X and Y over the whole manifest (ADR 0011).
    expect(ab).toEqual({ passed: true, kinds: [] })
  })
})

describe("definitions and records are immutable", () => {
  test("a builder kept after definition cannot change the manifest", () => {
    let kept: ManifestBuilder | undefined
    const root = defineManifest("root", (s) => ({
      a: s.entry("a", rows("people"), { id: 1, name: "a" }),
    }))
    root.extend("next", (s) => {
      kept = s
    })
    expect(() => kept!.update(root.handles.a, { name: "changed" })).toThrow(/already defined/)
  })

  test("update and remove need an inherited entry, not one from the same layer", () => {
    expect(() =>
      defineManifest("s", (s) => {
        const a = s.entry("a", rows("people"), { id: 1 })
        s.remove(a)
      }),
    ).toThrow(/remove\(\) needs an entry inherited/)
    expect(() =>
      defineManifest("s", (s) => {
        const a = s.entry("a", rows("people"), { id: 1 })
        s.update(a, { id: 2 })
      }),
    ).toThrow(/update\(\) needs an entry inherited/)
  })

  test("generated() inside a structure is refused when binding", async () => {
    const { seam } = world()
    const manifest = defineManifest("s", (s) =>
      s.entry("a", rows("people"), { id: 1, payload: expr.object({ x: expr.generated() }) }),
    )
    await expect(seam.verify(manifest)).rejects.toThrow(
      /a.payload.x: generated\(\) is only allowed for a whole field/,
    )
  })

  test("snapshots do not share values the adapter changes later", async () => {
    const tags = ["a"]
    const { seam } = world((db) => ({
      target: async () => ({ kind: "memory" as const }),
      resources: db.resources,
      discover: async (r, f) => (await db.discover(r, f)).map((row) => ({ ...row, tags })),
      materialize: async (r, v) => ({ ...db.insert(r, v), tags }),
    }))
    const manifest = defineManifest("s", (s) => s.entry("p", rows("people"), { id: 1 }))
    const fixture = await seam.setup(manifest)
    const verified = await seam.verify(manifest)
    tags.push("b")
    expect(fixture.entries.p!.fields.tags!.value).toEqual(["a"])
    expect(verified.snapshot.entries.p!.fields.tags!.value).toEqual(["a"])
  })

  test("an entry named __proto__ is recorded as an own entry", async () => {
    const { seam } = world()
    const manifest = defineManifest("s", (s) =>
      s.entry("__proto__", rows("people"), { id: 1, name: "x" }),
    )
    const fixture = await seam.setup(manifest)
    expect(Object.hasOwn(fixture.entries, "__proto__")).toBe(true)
    expect(Object.hasOwn((await seam.verify(manifest)).snapshot.entries, "__proto__")).toBe(true)
  })
})

describe("memory store", () => {
  test("an update that would duplicate a key is refused and changes nothing", () => {
    const db = memoryStore(specs)
    db.insert("people", { name: "a" })
    db.insert("people", { name: "b" })
    expect(() => db.update("people", { id: 2 }, { id: 1 })).toThrow(/duplicate a key/)
    expect(db.all("people").map((r) => r.id)).toEqual([1, 2])
  })

  test("deleting from a large table works", () => {
    const db = memoryStore(specs)
    for (let i = 0; i < 200_000; i++) db.insert("people", {})
    expect(db.delete("people", { id: 1 })).toBe(1)
    expect(db.all("people")).toHaveLength(199_999)
  })
})
