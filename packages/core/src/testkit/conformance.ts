/**
 * The adapter conformance kit (#34): the guarantees of DESIGN.md §3 as
 * generator-driven tests that run against any store adapter. An adapter
 * provides three resource types with the same logical shape and a way to
 * play the application; the kit does the rest.
 *
 * Resource types `kit_a`, `kit_b` and `kit_c` each have:
 * - `id`: an integer key the store generates (a `number`);
 * - `label`: a string;
 * - `code`: a nullable string;
 * - `parent`: a nullable integer (`number`).
 */

import { cryptoRandom, fixedClock, seededRandom, type Random } from "../context.js"
import { RuleExpr, expr, type Expr } from "../expr.js"
import { rules } from "../rules.js"
import { createSandbox, type Sandbox } from "../sandbox.js"
import { createSeam, type Seam } from "../seam.js"
import { defineManifest, type ManifestBuilder } from "../manifest.js"
import { resource, type EntryHandle } from "../schema.js"
import type { StoreRecord, StoreAdapter } from "../store.js"
import { Instant, valueEquals, type SeamValue } from "../values.js"

export const KIT_RESOURCES = ["kit_a", "kit_b", "kit_c"] as const

type KitResource = (typeof KIT_RESOURCES)[number]

/** Untyped handles: the kit runs against any adapter, which checks the fields at bind time. */
const kit = {
  kit_a: resource("db", "kit_a"),
  kit_b: resource("db", "kit_b"),
  kit_c: resource("db", "kit_c"),
}
type KitHandle = EntryHandle<(typeof kit)[KitResource]>

export interface ConformanceHarness {
  readonly store: StoreAdapter
  /** Empties the kit's resource types. */
  reset(): Promise<void>
  /** Plays the application: writes a resource directly, bypassing Seam. */
  insert(resource: string, values: Record<string, SeamValue>): Promise<void>
  update(resource: string, location: StoreRecord, changes: Record<string, SeamValue>): Promise<void>
  remove(resource: string, location: StoreRecord): Promise<void>
}

/** The parts of a test runner the kit uses (Vitest, Jest and node:test fit). */
export interface TestApi {
  describe(name: string, body: () => void): void
  test(name: string, body: () => Promise<void>, timeout?: number): void
}

export interface ConformanceOptions {
  /** Random cases per property (default 100). */
  readonly cases?: number
  /** Per-test timeout in milliseconds. */
  readonly timeout?: number
}

/** The adapter's members as own properties, bound to it (getters and methods included). */
function forwarded(store: StoreAdapter): StoreAdapter {
  return {
    resources: store.resources,
    target: () => store.target(),
    materialize: (resource, values, recordOwnership) =>
      store.materialize(resource, values, recordOwnership),
    discover: (resource, filters) => store.discover(resource, filters),
    ...(store.checkSecret && {
      checkSecret: (resource, location, field, value) =>
        store.checkSecret!(resource, location, field, value),
    }),
    ...(store.cleanup && { cleanup: (resource, token) => store.cleanup!(resource, token) }),
  }
}

/**
 * One declaration of a generated manifest. A reference names the handle its
 * target's declaration returned, so a declaration runs after the entries it
 * `needs`; `handles` holds the handles declared so far, by key.
 */
interface Decl {
  /** The key an entry's declaration declares. */
  readonly declares?: string
  readonly needs: readonly string[]
  readonly run: (s: ManifestBuilder, handles: Map<string, KitHandle>) => void
}

interface Generated {
  readonly decls: Decl[]
  readonly entries: { key: string; resource: KitResource }[]
}

function generate(random: Random): Generated {
  const pick = <T>(items: readonly T[]): T => items[Math.floor(random.next() * items.length)]!
  const decls: Decl[] = []
  const entries: { key: string; resource: KitResource }[] = []
  const count = 1 + Math.floor(random.next() * 5)
  for (let i = 0; i < count; i++) {
    const key = `e${i}`
    const resource = pick(KIT_RESOURCES)
    const label = `${key}-${Math.floor(random.next() * 3)}`
    const code = random.next() < 0.5 ? new RuleExpr(rules.token({ length: 6 })) : undefined
    let parent: string | undefined
    if (entries.length > 0 && random.next() < 0.6) {
      const target = pick(entries).key
      parent = target
      if (random.next() < 0.5) {
        decls.push({
          needs: [target],
          run: (s, handles) =>
            s.complete(kit[resource], { parent: expr.ref(handles.get(target)!, "id") }),
        })
      }
    }
    decls.push({
      declares: key,
      needs: parent === undefined ? [] : [parent],
      run: (s, handles) => {
        const fields: { [field: string]: Expr | SeamValue } = { id: expr.generated(), label }
        if (code) fields.code = code
        if (parent !== undefined) fields.parent = expr.ref(handles.get(parent)!, "id")
        handles.set(key, s.entry(key, kit[resource], fields))
      },
    })
    entries.push({ key, resource })
  }
  return { decls, entries }
}

/**
 * A random order of the declarations in which every reference follows its
 * target: a handle exists only once its entry is declared, so these are all
 * the orders a manifest can be written in.
 */
function shuffled(decls: readonly Decl[], random: Random): Decl[] {
  const pending = [...decls]
  const declared = new Set<string>()
  const order: Decl[] = []
  while (pending.length > 0) {
    const ready = pending.filter((d) => d.needs.every((key) => declared.has(key)))
    const next = ready[Math.floor(random.next() * ready.length)]!
    pending.splice(pending.indexOf(next), 1)
    order.push(next)
    if (next.declares !== undefined) declared.add(next.declares)
  }
  return order
}

const manifestOf = (decls: readonly Decl[]) =>
  defineManifest("kit", (s) => {
    const handles = new Map<string, KitHandle>()
    decls.forEach((d) => d.run(s, handles))
  })

class PropertyFailure extends Error {}

function check(condition: boolean, message: string): void {
  if (!condition) throw new PropertyFailure(message)
}

export function conformanceSuite(
  name: string,
  harness: ConformanceHarness,
  api: TestApi,
  options: ConformanceOptions = {},
): void {
  const cases = options.cases ?? 100
  // Sandboxes by name within this suite: instances on one sandbox share it,
  // and it owns the store registration.
  const sandboxes = new Map<string, Sandbox>()
  const sandboxFor = (name: string) => {
    if (!sandboxes.has(name))
      sandboxes.set(name, createSandbox({ name, stores: { db: harness.store } }))
    return sandboxes.get(name)!
  }
  const seamFor = (sandbox = "kit"): Seam =>
    createSeam({
      sandbox: sandboxFor(sandbox),
      clock: fixedClock(Instant.parse("2026-06-01T10:00:00Z")),
      random: cryptoRandom,
    })
  const forEachCase = async (body: (random: Random, seed: number) => Promise<void>) => {
    for (let seed = 0; seed < cases; seed++) {
      await harness.reset()
      try {
        await body(seededRandom(seed), seed)
      } catch (error) {
        if (error instanceof Error) error.message = `[seed ${seed}] ${error.message}`
        throw error
      }
    }
  }
  const test = (title: string, body: () => Promise<void>) => api.test(title, body, options.timeout)

  api.describe(`${name}: Seam conformance`, () => {
    test("a state that was set up verifies (round trip)", () =>
      forEachCase(async (random) => {
        const s = manifestOf(generate(random).decls)
        const seam = seamFor()
        await seam.setup(s)
        const result = await seam.verify(s)
        check(result.passed, `round trip failed: ${JSON.stringify(result.failures)}`)
      }))

    test("changing a declared value fails verification (mutation detection)", () =>
      forEachCase(async (random) => {
        const { decls, entries } = generate(random)
        const seam = seamFor()
        const fixture = await seam.setup(manifestOf(decls))
        const target = entries[Math.floor(random.next() * entries.length)]!
        await harness.update(target.resource, fixture.entries[target.key]!.location!, {
          label: "mutated",
        })
        check(
          !(await seam.verify(manifestOf(decls))).passed,
          `a changed label of ${target.key} passed`,
        )
      }))

    test("removing a declared resource fails verification", () =>
      forEachCase(async (random) => {
        const { decls, entries } = generate(random)
        const seam = seamFor()
        const fixture = await seam.setup(manifestOf(decls))
        // Remove a leaf (nothing references it), so the store's constraints allow it.
        const target = entries[entries.length - 1]!
        await harness.remove(target.resource, fixture.entries[target.key]!.location!)
        check(!(await seam.verify(manifestOf(decls))).passed, `a removed ${target.key} passed`)
      }))

    test("cleanup honors the declaration and preserves resources the application created", async () => {
      await harness.reset()
      const seam = seamFor()
      for (const resource of KIT_RESOURCES) {
        await harness.insert(resource, { label: "application" })
        const application = defineManifest("application", (m) =>
          m.entry("keep", kit[resource], { label: "application" }),
        )
        const owned = defineManifest("owned", (m) =>
          m.entry("remove", kit[resource], { id: expr.generated(), label: "fixture" }),
        )
        const fixture = await seam.setup(owned)
        const result = await seam.cleanup(fixture)
        const supported = harness.store.resources[resource]!.capabilities.cleanup === true
        if (supported) {
          check(result.complete, `${resource} did not clean its fixture`)
          check(!(await seam.verify(owned)).passed, `${resource} retained its fixture`)
          check((await seam.cleanup(fixture)).complete, `${resource} cleanup could not be retried`)
        } else {
          check(
            !result.complete && result.items[0]?.status === "unsupported",
            `${resource} did not report unsupported cleanup`,
          )
          check(
            (await seam.verify(owned)).passed,
            `${resource} removed a fixture without declaring cleanup`,
          )
        }
        check((await seam.verify(application)).passed, `${resource} removed application data`)
      }
    })

    test("the verdict and identities do not depend on declaration order", () =>
      forEachCase(async (random) => {
        const { decls } = generate(random)
        const seam = seamFor()
        await seam.setup(manifestOf(decls))
        for (const resource of KIT_RESOURCES) {
          if (random.next() < 0.5) await harness.insert(resource, { label: "noise", parent: 1 })
        }
        const summary = async (order: readonly Decl[]) => {
          const result = await seam.verify(manifestOf(order))
          return JSON.stringify({
            verdict: result.snapshot.verdict,
            kinds: result.failures.map((f) => f.kind).sort(),
            identities: Object.entries(result.snapshot.entries)
              .map(
                ([key, entry]) =>
                  `${key}:${entry.identity}:${JSON.stringify(entry.location ?? null)}`,
              )
              .sort(),
          })
        }
        const first = await summary(decls)
        for (let k = 0; k < 2; k++) {
          const again = await summary(shuffled(decls, random))
          check(again === first, `order changed the result: ${first} vs ${again}`)
        }
      }))

    test("observations are facts: bound entries hold what the store holds, others hold nothing", () =>
      forEachCase(async (random) => {
        const { decls, entries } = generate(random)
        const seam = seamFor()
        await seam.setup(manifestOf(decls))
        if (random.next() < 0.5) {
          const target = entries[Math.floor(random.next() * entries.length)]!
          const located = (await seam.verify(manifestOf(decls))).snapshot.entries[target.key]!
            .location
          if (located) await harness.update(target.resource, located, { label: "broken" })
        }
        const result = await seam.verify(manifestOf(decls))
        if (result.snapshot.verdict !== "satisfied") {
          check(
            Object.keys(result.snapshot.entries).length === 0,
            `a ${result.snapshot.verdict} snapshot carries entries`,
          )
        }
        for (const [key, entry] of Object.entries(result.snapshot.entries)) {
          if (entry.identity !== "bound") {
            check(
              Object.keys(entry.fields).length === 0 && entry.location === undefined,
              `${key} is ambiguous but carries values`,
            )
            continue
          }
          const [stored] = (await harness.store.discover(entry.resource, [entry.location!])).filter(
            (r) => Object.entries(entry.location!).every(([f, v]) => valueEquals(r[f]!, v)),
          )
          check(stored !== undefined, `${key} was verified, but its resource is gone`)
          for (const [field, observation] of Object.entries(entry.fields)) {
            check(
              observation.provenance === "observed" &&
                valueEquals(observation.value, stored![field]!),
              `${key}.${field}: the observation differs from the store`,
            )
          }
        }
      }))

    test("one resource never satisfies two entries, and twins stay ambiguous", async () => {
      await harness.reset()
      const twins = defineManifest("kit", (s) => {
        s.entry("x", kit.kit_a, { id: expr.generated(), label: "twin" })
        s.entry("y", kit.kit_a, { id: expr.generated(), label: "twin" })
      })
      const seam = seamFor()
      await harness.insert("kit_a", { label: "twin" })
      check(!(await seam.verify(twins)).passed, "two entries passed against one resource")
      await harness.insert("kit_a", { label: "twin" })
      const result = await seam.verify(twins)
      check(result.passed, `twins failed: ${JSON.stringify(result.failures)}`)
      check(
        result.snapshot.entries.x!.identity === "ambiguous" &&
          result.snapshot.entries.y!.identity === "ambiguous",
        "an indistinguishable entry was bound by guessing",
      )
    })

    test("a reference decides an identity only when every solution agrees (ADR 0011)", async () => {
      await harness.reset()
      await harness.insert("kit_a", { label: "twin" })
      await harness.insert("kit_a", { label: "twin" })
      // A store may return a record more than once: take two distinct ids.
      const twins = await harness.store.discover("kit_a", [{ label: "twin" }])
      const first = twins[0]
      const second = twins.find((r) => !valueEquals(r.id!, first!.id!))
      const s = defineManifest("kit", (s) => {
        const x = s.entry("x", kit.kit_a, { id: expr.generated(), label: "twin" })
        s.entry("y", kit.kit_a, { id: expr.generated(), label: "twin" })
        s.entry("child", kit.kit_b, {
          id: expr.generated(),
          label: "c",
          parent: expr.ref(x, "id"),
        })
      })
      const seam = seamFor()
      await harness.insert("kit_b", { label: "c", parent: null })
      check(!(await seam.verify(s)).passed, "a child referencing no twin passed")
      const [orphan] = await harness.store.discover("kit_b", [{ label: "c" }])
      await harness.update("kit_b", { id: orphan!.id! }, { parent: first!.id! })
      const result = await seam.verify(s)
      check(result.passed, `the child decides x: ${JSON.stringify(result.failures)}`)
      check(
        result.snapshot.entries.x!.identity === "bound" &&
          valueEquals(result.snapshot.entries.x!.location!.id!, first!.id!) &&
          result.snapshot.entries.y!.identity === "bound" &&
          valueEquals(result.snapshot.entries.y!.location!.id!, second!.id!),
        "the reference did not decide both twins",
      )
    })

    test("every page is read: a match after many resources still fails an absence", async () => {
      await harness.reset()
      for (let i = 0; i < 650; i++) await harness.insert("kit_a", { label: "page" })
      await harness.insert("kit_a", { label: "page", code: "needle" })
      // The rule is not pushed down, so the read returns every "page" resource:
      // a store that stops after one page misses the needle.
      const s = defineManifest("kit", (s) =>
        s.absent(kit.kit_a, { label: "page", code: new RuleExpr(rules.oneOf(["needle"])) }),
      )
      check(
        !(await seamFor().verify(s)).passed,
        "an absence passed on a resource beyond the first page",
      )
    })

    test("a read that fails is an error, never a verdict", async () => {
      await harness.reset()
      await harness.insert("kit_a", { label: "x" })
      const failing: StoreAdapter = {
        ...forwarded(harness.store),
        discover: async () => {
          throw new Error("connection lost")
        },
      }
      const seam = createSeam({
        stores: { db: failing },
        clock: fixedClock(Instant.parse("2026-06-01T10:00:00Z")),
      })
      const s = defineManifest("kit", (s) => s.absent(kit.kit_a, { label: "x" }))
      let error: unknown
      try {
        await seam.verify(s)
      } catch (e) {
        error = e
      }
      check(error !== undefined, "a failed read produced a verdict")
      const chain = (e: unknown): boolean =>
        e instanceof Error && (e.message.includes("connection lost") || chain(e.cause))
      check(chain(error), `a failed read surfaced as an unrelated error: ${String(error)}`)
    })

    test("a resource returned twice changes nothing", async () => {
      await harness.reset()
      await harness.insert("kit_a", { label: "twin" })
      const doubled: StoreAdapter = {
        ...forwarded(harness.store),
        discover: async (resource, filters) => {
          const rows = await harness.store.discover(resource, filters)
          return [...rows, ...rows]
        },
      }
      const s = defineManifest("kit", (s) =>
        s.entry("x", kit.kit_a, { id: expr.generated(), label: "twin" }),
      )
      const clock = fixedClock(Instant.parse("2026-06-01T10:00:00Z"))
      const once = await createSeam({ stores: { db: harness.store }, clock }).verify(s)
      const twice = await createSeam({ stores: { db: doubled }, clock }).verify(s)
      check(
        once.passed &&
          twice.passed &&
          valueEquals(
            once.snapshot.entries.x!.location!.id!,
            twice.snapshot.entries.x!.location!.id!,
          ),
        "duplicate results changed the verdict or the identity",
      )
    })

    test("a complete scope detects an extra resource", async () => {
      await harness.reset()
      const s = defineManifest("kit", (s) => {
        const p = s.entry("p", kit.kit_a, { id: expr.generated(), label: "parent" })
        s.entry("c", kit.kit_b, {
          id: expr.generated(),
          label: "child",
          parent: expr.ref(p, "id"),
        })
        s.complete(kit.kit_b, { parent: expr.ref(p, "id") })
      })
      const seam = seamFor()
      const fixture = await seam.setup(s)
      await harness.insert("kit_b", { label: "extra", parent: fixture.entries.p!.fields.id!.value })
      const result = await seam.verify(s)
      check(
        result.failures.some((f) => f.kind === "unexpected"),
        "an extra resource in a complete scope passed",
      )
    })

    test("snapshots do not cross sandboxes", async () => {
      await harness.reset()
      const s = defineManifest("kit", (s) =>
        s.entry("p", kit.kit_a, { id: expr.generated(), label: "p" }),
      )
      const next = s.extend("next", () => {})
      const fixture = await seamFor("one").setup(s)
      let refused = false
      try {
        await seamFor("two").verify(next, { before: fixture })
      } catch {
        refused = true
      }
      check(refused, "a snapshot from another sandbox was accepted")
      check(
        (await seamFor("one").verify(next, { before: fixture })).passed,
        "the same sandbox failed",
      )
    })
  })
}
