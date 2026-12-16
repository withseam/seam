/**
 * Differential testing (ADR 0011): the engine against the reference oracle on
 * generated small worlds and manifests. Covers references across types and
 * stores, references between siblings and inside structures, rules, complete
 * scopes and absences with references, and pins from a `before` snapshot.
 *
 * fast-check prints the seed and the shrunk counterexample on failure.
 */

import fc from "fast-check"
import { describe, expect, test } from "vitest"
import {
  Instant,
  createSandbox,
  createSeam,
  defineManifest,
  expr,
  fixedClock,
  memoryStore,
  resource,
  rule,
  seededRandom,
  type EntryHandle,
  type Expr,
  type Manifest,
  type ManifestBuilder,
  type Snapshot,
} from "../index.js"
import { oracle } from "./support/oracle.js"

const now = Instant.parse("2026-06-01T10:00:00Z")
const TYPES = [
  ["db", "a"],
  ["db", "b"],
  ["cache", "c"],
] as const
const HANDLES = TYPES.map(([store, name]) => resource(store, name))

type Value =
  | { kind: "lit"; v: string | number }
  | { kind: "rule" }
  | { kind: "ref"; to: number; field: "id" | "label" | "n" }
interface EntrySpec {
  readonly type: number
  readonly label: Value
  readonly n: Value
  readonly nested: Value | null
}
interface ScopeSpec {
  readonly kind: "complete" | "absent"
  readonly type: number
  readonly field: "label" | "n"
  readonly value: Value
}
interface Row {
  readonly type: number
  readonly label: string
  readonly n: number
  readonly nested: string | number | null
}
interface World {
  readonly rows: readonly Row[]
  readonly entries: readonly EntrySpec[]
  readonly scopes: readonly ScopeSpec[]
  readonly order: readonly number[]
  /** `setup`: the world starts from setting up the manifest, then gets noise and twins. */
  readonly mode: "random" | "setup"
  /** Indices (mod the row count) of written rows to duplicate as twins. */
  readonly twins: readonly number[]
}

const literal = (field: "label" | "n") =>
  field === "label" ? fc.constantFrom("x", "y") : fc.constantFrom(1, 2)

const value = (index: number, field: "label" | "n"): fc.Arbitrary<Value> =>
  fc.oneof(
    literal(field).map((v) => ({ kind: "lit" as const, v })),
    ...(field === "n" ? [fc.constant({ kind: "rule" as const })] : []),
    ...(index > 0
      ? [
          fc
            .record({ to: fc.nat({ max: index - 1 }), field: fc.constantFrom("id", "label", "n") })
            .map((r) => ({ kind: "ref" as const, ...r }) as Value),
        ]
      : []),
  )

const world: fc.Arbitrary<World> = fc.integer({ min: 1, max: 4 }).chain((count) =>
  fc.record({
    rows: fc.array(
      fc.record({
        type: fc.nat({ max: 2 }),
        label: fc.constantFrom("x", "y"),
        n: fc.constantFrom(1, 2),
        nested: fc.oneof(fc.constant(null), fc.constantFrom("x", 1, 2)),
      }),
      { maxLength: 7 },
    ),
    entries: fc.tuple(
      ...Array.from({ length: count }, (_, i) =>
        fc.record({
          type: fc.nat({ max: 2 }),
          label: value(i, "label"),
          n: value(i, "n"),
          nested: fc.oneof(fc.constant(null), value(i, "label")),
        }),
      ),
    ),
    scopes: fc.array(
      fc.record({
        kind: fc.constantFrom("complete" as const, "absent" as const),
        type: fc.nat({ max: 2 }),
        field: fc.constantFrom("label" as const, "n" as const),
        value: fc.oneof(
          literal("label").map((v) => ({ kind: "lit" as const, v }) as Value),
          fc
            .record({ to: fc.nat({ max: count - 1 }), field: fc.constantFrom("id", "label", "n") })
            .map((r) => ({ kind: "ref" as const, ...r }) as Value),
        ),
      }),
      { maxLength: 2 },
    ),
    mode: fc.constantFrom("random" as const, "setup" as const),
    twins: fc.array(fc.nat(), { maxLength: 3 }),
    order: fc.shuffledSubarray(
      Array.from({ length: count }, (_, i) => i),
      { minLength: count, maxLength: count },
    ),
  }),
)

const key = (i: number) => `e${i}`
/** Entry handles by index: a reference resolves to the handle of the entry it names. */
type Handles = ReadonlyMap<number, EntryHandle<(typeof HANDLES)[number]>>
const toExpr = (v: Value, field: "label" | "n", handles: Handles): Expr | string | number =>
  v.kind === "lit"
    ? field === "n" && typeof v.v === "string"
      ? 1
      : v.v
    : v.kind === "rule"
      ? rule.integer({ min: 1, max: 2 })
      : expr.ref(handles.get(v.to)!, v.field)

/** The entries an entry references. */
const dependencies = (e: EntrySpec): number[] =>
  [e.label, e.n, e.nested].flatMap((v) => (v?.kind === "ref" ? [v.to] : []))

/**
 * `order` as a declaration order: an entry is declared once every entry it
 * references is, otherwise in the order given. A handle exists only once its
 * entry is declared, so a reference names an earlier declaration (or an
 * inherited one); references point to lower indices, so this always exists.
 */
function declarationOrder(w: World, order: readonly number[]): number[] {
  const declared = new Set<number>()
  const result: number[] = []
  while (result.length < order.length) {
    const next = order.find(
      (i) => !declared.has(i) && dependencies(w.entries[i]!).every((d) => declared.has(d)),
    )!
    declared.add(next)
    result.push(next)
  }
  return result
}

function manifestOf(w: World, order: readonly number[], name = "m"): Manifest {
  return defineManifest(name, (m: ManifestBuilder) => {
    const handles = new Map<number, EntryHandle<(typeof HANDLES)[number]>>()
    for (const i of declarationOrder(w, order)) {
      const e = w.entries[i]!
      handles.set(
        i,
        m.entry(key(i), HANDLES[e.type]!, {
          id: expr.generated(),
          label: toExpr(e.label, "label", handles),
          n: toExpr(e.n, "n", handles),
          ...(e.nested ? { nested: expr.object({ v: toExpr(e.nested, "label", handles) }) } : {}),
        }),
      )
    }
    for (const s of w.scopes) {
      const where = { [s.field]: toExpr(s.value, s.field, handles) }
      if (s.kind === "complete") m.complete(HANDLES[s.type]!, where)
      else m.absent(HANDLES[s.type]!, where)
    }
  })
}

async function build(w: World) {
  const spec = { key: ["id"], generated: ["id"] }
  const db = memoryStore({ a: spec, b: spec })
  const cache = memoryStore({ c: spec })
  const sandbox = createSandbox({ stores: { db, cache } })
  const seam = createSeam({ sandbox, clock: fixedClock(now), random: seededRandom(1) })
  if (w.mode === "setup") {
    await seam.setup(manifestOf(w, w.order, "seed")).catch(() => undefined)
    const written = TYPES.flatMap(([store, resource]) =>
      (store === "db" ? db : cache).all(resource).map((row) => ({ store, resource, row })),
    )
    for (const t of w.twins) {
      if (written.length === 0) break
      const { store, resource, row } = written[t % written.length]!
      const { id: _, ...copy } = row
      ;(store === "db" ? db : cache).insert(resource, copy)
    }
  }
  for (const r of w.rows.slice(0, w.mode === "setup" ? 2 : undefined)) {
    const [store, resource] = TYPES[r.type]!
    ;(store === "db" ? db : cache).insert(resource, {
      label: r.label,
      n: r.n,
      ...(r.nested === null ? {} : { nested: { v: r.nested } }),
    })
  }
  return { sandbox, seam }
}

/** The engine's decision in the oracle's terms. */
async function compare(w: World, before?: Snapshot, manifest = manifestOf(w, w.order)) {
  const { sandbox, seam } = await build(w)
  const truth = await oracle(sandbox, manifest, { now, before })
  const result = await seam.verify(manifest, { before, explain: false })
  const verdict = result.snapshot.verdict
  expect(verdict, "the engine is inconclusive on a small input").not.toBe("inconclusive")
  expect(verdict === "satisfied", "the verdict").toBe(truth.holds)
  expect(result.passed).toBe(truth.holds)
  if (!truth.holds) return { result, truth }
  expect(Object.keys(result.snapshot.entries).sort(), "every entry is reported").toEqual(
    [...truth.bound.keys(), ...truth.ambiguous].sort(),
  )
  for (const [entry, observation] of Object.entries(result.snapshot.entries)) {
    if (truth.ambiguous.has(entry)) {
      expect(observation.identity, `${entry} is ambiguous`).toBe("ambiguous")
    } else {
      expect(observation.identity, `${entry} is bound`).toBe("bound")
      expect(observation.location).toEqual(truth.locationOf(entry, truth.bound.get(entry)!))
    }
  }
  return { result, truth }
}

describe("the engine agrees with the reference oracle (ADR 0011)", () => {
  test("verdict and backbone on generated worlds", async () => {
    await fc.assert(
      fc.asyncProperty(world, async (w) => {
        await compare(w)
      }),
      { numRuns: 400, seed: 20261215 },
    )
  })

  test("declaration order never changes a decided result", async () => {
    await fc.assert(
      fc.asyncProperty(
        world,
        fc.infiniteStream(fc.nat()).map((s) => s),
        async (w, stream) => {
          const { result } = await compare(w)
          const shuffled = [...w.order].sort(() => (stream.next().value % 3) - 1)
          const again = await compare(w, undefined, manifestOf(w, shuffled))
          const summary = (r: typeof result) =>
            JSON.stringify([
              r.snapshot.verdict,
              Object.entries(r.snapshot.entries)
                .map(([k, e]) => [k, e.identity, e.location ?? null])
                .sort(),
            ])
          expect(summary(again.result)).toBe(summary(result))
        },
      ),
      { numRuns: 200, seed: 20261216 },
    )
  })

  test("with a before snapshot: pins and carried values agree", async () => {
    await fc.assert(
      fc.asyncProperty(world, fc.nat({ max: 6 }), async (w, extra) => {
        const { sandbox, seam } = await build(w)
        const root = manifestOf(w, w.order, "root")
        const first = await seam.verify(root, { explain: false })
        if (first.snapshot.verdict !== "satisfied") return
        // A newer layer adds one entry referencing an inherited one.
        const child = root.extend("child", (m) =>
          m.entry("late", resource("db", "b"), {
            id: expr.generated(),
            label: expr.ref(
              m.inherited(
                key(extra % w.entries.length),
                HANDLES[w.entries[extra % w.entries.length]!.type]!,
              ),
              "label",
            ),
            n: rule.integer({ min: 1, max: 2 }),
          }),
        )
        const truth = await oracle(sandbox, child, { now, before: first.snapshot })
        const result = await seam.verify(child, { before: first.snapshot, explain: false })
        expect(result.snapshot.verdict === "satisfied").toBe(truth.holds)
        if (!truth.holds) return
        expect(Object.keys(result.snapshot.entries).sort()).toEqual(
          [...truth.bound.keys(), ...truth.ambiguous].sort(),
        )
        for (const [entry, o] of Object.entries(result.snapshot.entries)) {
          expect(o.identity).toBe(truth.ambiguous.has(entry) ? "ambiguous" : "bound")
          if (o.identity === "bound")
            expect(o.location).toEqual(truth.locationOf(entry, truth.bound.get(entry)!))
        }
      }),
      { numRuns: 300, seed: 20261217 },
    )
  })
})
