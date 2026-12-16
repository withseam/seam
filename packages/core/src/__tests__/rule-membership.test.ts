/**
 * Membership through verification, not only in isolation: a stored value
 * outside a field's rule, or of the wrong shape for a structure, fails the
 * verification. Mutation testing showed that turning every membership
 * failure into a pass survived the suite, because rules were tested only in
 * isolation (rules.test.ts).
 */

import { describe, expect, test } from "vitest"
import {
  Instant,
  createSeam,
  defineManifest,
  expr,
  fixedClock,
  memoryStore,
  rule,
  seededRandom,
  resource,
  type Expr,
} from "../index.js"
import type { SeamValue } from "../values.js"

const clock = fixedClock(Instant.parse("2026-06-01T10:00:00Z"))
const window = {
  start: Instant.parse("2026-06-01T10:00:00Z"),
  end: Instant.parse("2026-06-01T10:00:05Z"),
}

/** Verifies one row holding `stored` against a field declared as `declared`. */
async function verdict(declared: Expr | SeamValue, stored: SeamValue) {
  const db = memoryStore({ rows: { key: ["id"] } })
  db.insert("rows", { id: 1, v: stored })
  const m = defineManifest("m", (s) => s.entry("r", resource("db", "rows"), { id: 1, v: declared }))
  return (
    await createSeam({ stores: { db }, clock, random: seededRandom(1) }).verify(m, { window })
  ).passed
}

describe("a value outside its rule fails verification", () => {
  const cases: [string, Expr, SeamValue, SeamValue][] = [
    ["integer range", rule.integer({ min: 1, max: 3 }), 2, 4],
    ["one of", rule.oneOf(["a", "b"]), "a", "c"],
    ["pattern", rule.matches(/^x+$/, { sample: "x" }), "xx", "xy"],
    ["token length", rule.token({ length: 4 }), "abcd", "abc"],
    ["uuid", rule.uuid(), "123e4567-e89b-42d3-a456-426614174000", "not-a-uuid"],
    [
      "instant in the window",
      rule.instantInWindow(),
      Instant.parse("2026-06-01T10:00:01Z"),
      Instant.parse("2026-06-01T09:59:59Z"),
    ],
  ]
  for (const [name, declared, member, outsider] of cases) {
    test(name, async () => {
      expect(await verdict(declared, member)).toBe(true)
      expect(await verdict(declared, outsider)).toBe(false)
    })
  }

  test("inside a structure", async () => {
    const declared = expr.object({ n: rule.integer({ min: 1, max: 3 }) })
    expect(await verdict(declared, { n: 2 })).toBe(true)
    expect(await verdict(declared, { n: 9 })).toBe(false)
  })
})

describe("a structure never matches a value of another shape", () => {
  test("an array declaration and a string of the same length", async () => {
    expect(await verdict(expr.array(["a", "b"]), ["a", "b"])).toBe(true)
    expect(await verdict(expr.array(["a", "b"]), "ab")).toBe(false)
  })

  test("an empty object declaration and a number", async () => {
    expect(await verdict(expr.object({}), {})).toBe(true)
    expect(await verdict(expr.object({}), 5)).toBe(false)
  })
})
