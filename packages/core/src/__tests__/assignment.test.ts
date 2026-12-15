import { describe, expect, test } from "vitest"
import { seededRandom } from "../context.js"
import { solveAssignment, type AssignmentProblem } from "../assignment.js"

const problem = (edges: Record<string, string[]>, required: string[] = []): AssignmentProblem => ({
  edges: new Map(Object.entries(edges).map(([entry, rs]) => [entry, new Set(rs)])),
  required: new Set(required),
})

/** Every valid assignment, by enumeration: the specification. */
function bruteForce(p: AssignmentProblem) {
  const entries = [...p.edges.keys()].sort()
  const valid: Map<string, string>[] = []
  const walk = (i: number, used: Set<string>, current: Map<string, string>) => {
    if (i === entries.length) {
      if ([...p.required].every((r) => used.has(r))) valid.push(new Map(current))
      return
    }
    for (const r of p.edges.get(entries[i]!)!) {
      if (used.has(r)) continue
      used.add(r)
      current.set(entries[i]!, r)
      walk(i + 1, used, current)
      current.delete(entries[i]!)
      used.delete(r)
    }
  }
  walk(0, new Set(), new Map())
  if (valid.length === 0) return { valid: false as const }
  const bound = new Map<string, string>()
  for (const e of entries) {
    const choices = new Set(valid.map((m) => m.get(e)))
    if (choices.size === 1) bound.set(e, [...choices][0]!)
  }
  return { valid: true as const, bound, ambiguous: entries.filter((e) => !bound.has(e)) }
}

function randomProblem(seed: number): AssignmentProblem {
  const random = seededRandom(seed)
  const entryCount = Math.floor(random.next() * 5)
  const resourceCount = Math.floor(random.next() * 6)
  const resources = Array.from({ length: resourceCount }, (_, i) => `r${i}`)
  const edges: Record<string, string[]> = {}
  for (let e = 0; e < entryCount; e++) {
    edges[`e${e}`] = resources.filter(() => random.next() < 0.4)
  }
  return problem(
    edges,
    resources.filter(() => random.next() < 0.3),
  )
}

function shuffled<T>(items: T[], seed: number): T[] {
  const random = seededRandom(seed)
  const copy = [...items]
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(random.next() * (i + 1))
    ;[copy[i], copy[j]] = [copy[j]!, copy[i]!]
  }
  return copy
}

describe("identity is decided by every valid assignment (ADR 0004)", () => {
  test("agrees with exhaustive enumeration on random graphs", () => {
    for (let seed = 0; seed < 3000; seed++) {
      const p = randomProblem(seed)
      const expected = bruteForce(p)
      const actual = solveAssignment(p)
      expect(actual.valid, `seed ${seed}`).toBe(expected.valid)
      if (actual.valid && expected.valid) {
        expect(Object.fromEntries(actual.bound), `seed ${seed}`).toEqual(
          Object.fromEntries(expected.bound),
        )
        expect(actual.ambiguous, `seed ${seed}`).toEqual(expected.ambiguous)
      }
    }
  })

  test("does not depend on the order of entries, resources or edges", () => {
    for (let seed = 0; seed < 500; seed++) {
      const p = randomProblem(seed)
      const reordered: AssignmentProblem = {
        edges: new Map(
          shuffled([...p.edges], seed).map(([e, rs]) => [e, new Set(shuffled([...rs], seed + 1))]),
        ),
        required: new Set(shuffled([...p.required], seed + 2)),
      }
      expect(solveAssignment(reordered), `seed ${seed}`).toEqual(solveAssignment(p))
    }
  })

  test("one resource never satisfies two entries (#21)", () => {
    const result = solveAssignment(problem({ a: ["x"], b: ["x"] }))
    expect(result).toMatchObject({ valid: false, uncoveredEntries: ["b"] })
  })

  test("indistinguishable entries stay ambiguous instead of being guessed (#22)", () => {
    expect(solveAssignment(problem({ a: ["x", "y"], b: ["x", "y"] }))).toEqual({
      valid: true,
      bound: new Map(),
      ambiguous: ["a", "b"],
    })
  })

  test("an edge forced by another entry binds, beyond degree-one peeling (#11)", () => {
    // a can take x or y, b only y: every valid assignment gives a x.
    const result = solveAssignment(problem({ a: ["x", "y"], b: ["y"] }))
    expect(result.valid && Object.fromEntries(result.bound)).toEqual({ a: "x", b: "y" })
    // A cycle with no degree-one vertex where only completeness decides:
    // a: x|y, b: y|z, and x, z required -> a=x, b=z.
    const cycle = solveAssignment(problem({ a: ["x", "y"], b: ["y", "z"] }, ["x", "z"]))
    expect(cycle.valid && Object.fromEntries(cycle.bound)).toEqual({ a: "x", b: "z" })
  })

  test("completeness fails when a required resource cannot be covered (#20)", () => {
    // Two rows in a complete scope, one entry: the extra row fails completeness
    // even though the entry alone is satisfiable.
    const result = solveAssignment(problem({ a: ["x", "y"] }, ["x", "y"]))
    expect(result).toEqual({ valid: false, uncoveredEntries: [], uncoveredRequired: ["y"] })
  })

  test("completeness decides identity: the only valid assignment binds", () => {
    // Without completeness a is ambiguous; with x required, a must be x.
    expect(solveAssignment(problem({ a: ["x", "y"] })).valid).toBe(true)
    const result = solveAssignment(problem({ a: ["x", "y"] }, ["x"]))
    expect(result.valid && Object.fromEntries(result.bound)).toEqual({ a: "x" })
  })
})
