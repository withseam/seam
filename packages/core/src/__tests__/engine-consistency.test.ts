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
  rule,
  seededRandom,
  resource,
  type MemoryStore,
  type RoundingMode,
  type Sandbox,
  type StoreAdapter,
} from "../index.js"

const resources = {
  authors: { key: ["id"], generated: ["id"] },
  posts: { key: ["id"], generated: ["id"] },
}
const clock = fixedClock(Instant.parse("2026-06-01T10:00:00.600Z"))

function world(db: MemoryStore = memoryStore(resources), sandbox?: Sandbox, store?: StoreAdapter) {
  return {
    db,
    seam: sandbox
      ? createSeam({ sandbox, clock, random: seededRandom(1) })
      : createSeam({ stores: { db: store ?? db }, clock, random: seededRandom(1) }),
  }
}

describe("setup satisfies its own contract", () => {
  test("a store that keeps a different value than declared fails setup", async () => {
    const db = memoryStore(resources)
    const lossy: StoreAdapter = {
      target: async () => ({ kind: "memory" as const }),
      resources: db.resources,
      discover: (resource, filters) => db.discover(resource, filters),
      async materialize(resource, values) {
        const name = values.name
        return db.insert(resource, {
          ...values,
          ...(typeof name === "string" ? { name: name.toLowerCase() } : {}),
        })
      },
    }
    const { seam } = world(db, undefined, lossy)
    const manifest = defineManifest("s", (s) =>
      s.entry("a", resource("db", "authors"), { id: expr.generated(), name: "Alice" }),
    )
    const error = await seam.setup(manifest).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(SetupError)
    expect((error as SetupError).failures.map((f) => f.kind)).toContain("cell_mismatch")
  })

  test("existing data inside a complete scope fails setup", async () => {
    const { db, seam } = world()
    db.insert("posts", { author_id: 1, title: "old" })
    const manifest = defineManifest("s", (s) => {
      s.entry("a", resource("db", "authors"), { id: 1, name: "alice" })
      s.entry("p", resource("db", "posts"), { id: expr.generated(), author_id: 1, title: "new" })
      s.complete(resource("db", "posts"), { author_id: 1 })
    })
    const error = await seam.setup(manifest).catch((e: unknown) => e)
    expect((error as SetupError).failures.map((f) => f.kind)).toEqual(["unexpected"])
  })

  test("existing data matching an absence constraint fails setup", async () => {
    const { db, seam } = world()
    db.insert("posts", { status: "deleted" })
    const manifest = defineManifest("s", (s) => {
      s.entry("a", resource("db", "authors"), { id: expr.generated(), name: "alice" })
      s.absent(resource("db", "posts"), { status: "deleted" })
    })
    await expect(seam.setup(manifest)).rejects.toBeInstanceOf(SetupError)
  })

  test("setup samples with the store's precision and rounding mode", async () => {
    for (const mode of ["round", "truncate"] as RoundingMode[]) {
      const db = memoryStore({
        events: {
          key: ["id"],
          generated: ["id"],
          precision: { at: { nanos: 1_000_000_000n, mode } },
        },
      })
      // A store that keeps seconds, as MySQL DATETIME(0) does.
      const seconds: StoreAdapter = {
        target: async () => ({ kind: "memory" as const }),
        resources: db.resources,
        discover: (resource, filters) => db.discover(resource, filters),
        async materialize(resource, values) {
          const at =
            values.at instanceof Instant ? values.at.quantize(1_000_000_000n, mode) : values.at
          return db.insert(resource, { ...values, at })
        },
      }
      const { seam } = world(db, undefined, seconds)
      const manifest = defineManifest("s", (s) =>
        s.entry("e", resource("db", "events"), {
          id: expr.generated(),
          at: rule.instantInWindow(),
        }),
      )
      const fixture = await seam.setup(manifest)
      const expected = mode === "round" ? "2026-06-01T10:00:01Z" : "2026-06-01T10:00:00Z"
      expect(String(fixture.entries.e!.fields.at!.value), mode).toBe(expected)
      const window = {
        start: Instant.parse("2026-06-01T10:00:00.600Z"),
        end: Instant.parse("2026-06-01T10:00:00.700Z"),
      }
      expect((await seam.verify(manifest, { window })).passed, mode).toBe(true)
    }
  })
})

describe("preconditions are matched by identity", () => {
  test("a sibling manifest with the same name as an ancestor is not that ancestor", async () => {
    const root = defineManifest("root", (s) => ({
      a: s.entry("a", resource("db", "authors"), { id: expr.generated(), name: "alice" }),
    }))
    const left = root.extend("left", (s) => s.update(root.handles.a, { name: "left" }))
    const right = root.extend("right", (s) => s.update(root.handles.a, { name: "right" }))
    const leftX = left.extend("x", () => {})
    const rightX = right.extend("x", () => {})
    const leftLeaf = leftX.extend("leaf", () => {})
    const { seam } = world()
    const fixture = await seam.setup(rightX)
    expect(fixture.manifest).toBe("x")
    await expect(seam.verify(leftLeaf, { before: fixture })).rejects.toThrow(
      /not "leaf" or one of its ancestors/,
    )
  })

  test("a snapshot from another sandbox is rejected; a shared sandbox name accepts it", async () => {
    const manifest = defineManifest("s", (s) =>
      s.entry("a", resource("db", "authors"), { id: expr.generated(), name: "alice" }),
    )
    const next = manifest.extend("next", () => {})
    const db = memoryStore(resources)
    const fixture = await world(db).seam.setup(manifest)
    await expect(world(db).seam.verify(next, { before: fixture })).rejects.toThrow(
      /another sandbox/,
    )

    const shared = memoryStore(resources)
    // Instances on the same stores share the sandbox object, not just a name.
    const sandbox = createSandbox({ name: "staging-1", stores: { db: shared } })
    const one = world(shared, sandbox)
    const two = world(shared, sandbox)
    const sharedFixture = await one.seam.setup(manifest)
    expect((await two.seam.verify(next, { before: sharedFixture })).passed).toBe(true)
  })
})

describe("removals are never verified silently", () => {
  const root = defineManifest("root", (s) => {
    const a = s.entry("a", resource("db", "authors"), { id: expr.generated(), name: "alice" })
    s.entry("b", resource("db", "authors"), { id: expr.generated(), name: "alice" })
    return { a }
  })
  const gone = root.extend("gone", (s) => s.remove(root.handles.a))

  test("without a precondition, a removal is refused", async () => {
    const { seam } = world()
    await expect(seam.verify(gone)).rejects.toThrow(/no before snapshot located it/)
  })

  test("when the precondition did not locate the entry, a removal is refused", async () => {
    const { db, seam } = world()
    db.insert("authors", { name: "alice" })
    db.insert("authors", { name: "alice" })
    const step1 = await seam.verify(root)
    expect(step1.snapshot.entries.a!.identity).toBe("ambiguous")
    await expect(seam.verify(gone, { before: step1.snapshot })).rejects.toThrow(
      /no before snapshot located it/,
    )
  })

  test("a removal verified by the precondition's own run is not re-checked", async () => {
    const { db, seam } = world()
    const root2 = defineManifest("root", (s) => ({
      a: s.entry("a", resource("db", "authors"), { id: 1, name: "alice" }),
    }))
    const gone2 = root2.extend("gone", (s) => s.remove(root2.handles.a))
    const later = gone2.extend("later", (s) =>
      s.entry("c", resource("db", "posts"), { id: expr.generated(), title: "t" }),
    )
    const fixture = await seam.setup(root2)
    db.delete("authors", {})
    const step = await seam.verify(gone2, { before: fixture })
    expect(step.passed).toBe(true)
    db.insert("posts", { title: "t" })
    expect((await seam.verify(later, { before: step.snapshot })).passed).toBe(true)
  })
})
