import { describe, expect, test } from "vitest"
import {
  Instant,
  createSeam,
  defineState,
  expr,
  fixedClock,
  memoryStore,
  rule,
  seededRandom,
  type Random,
  type StateBuilder,
} from "../index.js"

/**
 * Generator-driven properties on the memory store (a first version of the
 * conformance kit, #34). Each case builds a random state: entries over three
 * resource types, literals, rules, references to earlier entries and
 * complete scopes over references.
 */

type Decl = (s: StateBuilder) => void

function randomDecls(random: Random): {
  decls: Decl[]
  literals: { entry: string; field: string; resource: string }[]
} {
  const pick = <T>(items: readonly T[]): T => items[Math.floor(random.next() * items.length)]!
  const decls: Decl[] = []
  const literals: { entry: string; field: string; resource: string }[] = []
  const keys: string[] = []
  const count = 1 + Math.floor(random.next() * 5)
  for (let i = 0; i < count; i++) {
    const key = `e${i}`
    const resource = pick(["a", "b", "c"])
    const fields: Record<string, unknown> = {
      id: expr.generated(),
      label: `${key}-${Math.floor(random.next() * 3)}`,
    }
    literals.push({ entry: key, field: "label", resource })
    if (random.next() < 0.5) fields.code = rule.token({ length: 6 })
    if (keys.length > 0 && random.next() < 0.6) fields.parent = expr.ref(pick(keys), "id")
    decls.push((s) => s.entry(key, "db", resource, fields))
    if (fields.parent instanceof Object && random.next() < 0.5) {
      const parent = (fields.parent as { entry: string }).entry
      decls.push((s) => s.complete("db", resource, { parent: expr.ref(parent, "id") }))
    }
    keys.push(key)
  }
  return { decls, literals }
}

function shuffled<T>(items: readonly T[], random: Random): T[] {
  const copy = [...items]
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(random.next() * (i + 1))
    ;[copy[i], copy[j]] = [copy[j]!, copy[i]!]
  }
  return copy
}

function world() {
  const db = memoryStore({
    a: { key: ["id"], generated: ["id"] },
    b: { key: ["id"], generated: ["id"] },
    c: { key: ["id"], generated: ["id"] },
  })
  const seam = createSeam({
    stores: { db },
    clock: fixedClock(Instant.parse("2026-06-01T10:00:00Z")),
    random: seededRandom(3),
  })
  return { db, seam }
}

const summary = (result: Awaited<ReturnType<ReturnType<typeof world>["seam"]["verify"]>>) => ({
  passed: result.passed,
  kinds: result.failures.map((f) => f.kind).sort(),
  outcomes: Object.fromEntries(
    Object.entries(result.snapshot.entries)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, entry]) => [key, entry.outcome]),
  ),
})

describe("engine properties on random states", () => {
  test("a state that was set up verifies (round trip)", async () => {
    for (let seed = 0; seed < 300; seed++) {
      const { decls } = randomDecls(seededRandom(seed))
      const state = defineState("s", (s) => decls.forEach((d) => d(s)))
      const { seam } = world()
      await seam.setup(state)
      const result = await seam.verify(state)
      expect(result.failures, `seed ${seed}`).toEqual([])
    }
  })

  test("breaking a declared literal fails the verification (mutation detection)", async () => {
    for (let seed = 0; seed < 300; seed++) {
      const random = seededRandom(seed)
      const { decls, literals } = randomDecls(random)
      const state = defineState("s", (s) => decls.forEach((d) => d(s)))
      const { db, seam } = world()
      const fixture = await seam.setup(state)
      const target = literals[Math.floor(random.next() * literals.length)]!
      const location = fixture.entries[target.entry]!.location!
      db.update(target.resource, location, { [target.field]: "mutated" })
      expect((await seam.verify(state)).passed, `seed ${seed}`).toBe(false)
    }
  })

  test("the verdict does not depend on declaration order", async () => {
    for (let seed = 0; seed < 300; seed++) {
      const random = seededRandom(seed)
      const { decls } = randomDecls(random)
      const { db, seam } = world()
      await seam.setup(defineState("s", (s) => decls.forEach((d) => d(s))))
      // Noise: extra resources that may or may not fall into scopes.
      for (const resource of ["a", "b", "c"]) {
        if (random.next() < 0.5) db.insert(resource, { label: "noise", parent: 1 })
      }
      const first = summary(await seam.verify(defineState("s", (s) => decls.forEach((d) => d(s)))))
      for (let k = 0; k < 3; k++) {
        const order = shuffled(decls, random)
        const again = summary(
          await seam.verify(defineState("s", (s) => order.forEach((d) => d(s)))),
        )
        expect(again, `seed ${seed}`).toEqual(first)
      }
    }
  })
})
