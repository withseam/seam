import { describe, expect, test } from "vitest"
import {
  Instant,
  defineManifest,
  defineStore,
  expr,
  resourceType,
  rule,
  seededRandom,
  type Bytes,
  type Rule,
  type SeamValue,
} from "../index.js"
import { toSeamValue, valueEquals } from "../adapter.js"
import { Expr, Literal, RefExpr, RuleExpr, refsOf, toExpr } from "../expr.js"

const db = defineStore("db", {
  rows: resourceType<{ id: number; name: string; n: number }>(),
})
const { a, b } = defineManifest("handles", (m) => ({
  a: m.entry("a", db.rows, { id: 1 }),
  b: m.entry("b", db.rows, { id: 2 }),
})).handles

const ctx = { now: Instant.parse("2026-01-01T00:00:00Z"), random: seededRandom(0) }

describe("expressions are not data (ADR 0001)", () => {
  test("JSON shaped like a rule or a reference is a literal (#24)", () => {
    for (const shaped of [
      { kind: "generated_token" },
      { kind: "ref", key: "a", column: "b" },
      { kind: "deferred_ref", key: "x", column: "y" },
      { id: "token", valueType: "string" },
    ]) {
      const e = toExpr(shaped)
      expect(e).toBeInstanceOf(Literal)
      expect(valueEquals((e as Literal).value, toSeamValue(shaped))).toBe(true)
    }
  })

  test("builders return expressions, recognized by class", () => {
    expect(toExpr(rule.token())).toBeInstanceOf(RuleExpr)
    expect(toExpr(expr.ref(a, "id"))).toBeInstanceOf(RefExpr)
  })

  test("a spread copy of an expression is not an expression", () => {
    const copy = { ...expr.ref(a, "id") }
    expect(copy).not.toBeInstanceOf(Expr)
    expect(toExpr(copy)).toBeInstanceOf(Literal)
  })

  test("an expression nested in plain data is rejected, not silently copied", () => {
    expect(() => toExpr({ author: expr.ref(a, "id") })).toThrow(
      /expr\.object\(\) or expr\.array\(\)/,
    )
  })

  test("structures with expressions are explicit and expose their references", () => {
    const e = expr.object({
      author: expr.ref(a, "id"),
      tags: expr.array(["x", expr.ref(b, "name")]),
    })
    expect(refsOf(e).map((r) => `${r.entry}.${r.field}`)).toEqual(["a.id", "b.name"])
    // A reference keeps the handle of the declaration it names (ADR 0018).
    expect(refsOf(e).map((r) => r.declaration)).toEqual([a, b])
    expect(refsOf(e)[0]!.declaration).toBe(a)
  })

  test("a literal does not change when the caller mutates its input", () => {
    const input = { list: [1] }
    const e = toExpr(input) as Literal
    input.list.push(2)
    expect(valueEquals(e.value, toSeamValue({ list: [1] }))).toBe(true)
  })

  test("an ObjectExpr keeps a __proto__ field", () => {
    const e = expr.object(JSON.parse('{"__proto__": 1, "a": 2}') as Record<string, unknown>)
    expect(Object.keys(e.fields).sort()).toEqual(["__proto__", "a"])
    expect(Object.getPrototypeOf(e.fields)).toBe(Object.prototype)
  })

  test("expressions cannot be changed after the manifest is defined", () => {
    const input = { list: [1] }
    const literal = new Literal(input)
    input.list.push(2)
    expect(valueEquals(literal.value, toSeamValue({ list: [1] }))).toBe(true)
    expect(() => {
      ;(literal as { value: unknown }).value = 3
    }).toThrow(TypeError)

    const custom = {
      id: "even",
      valueType: "number" as const,
      sample: () => 2,
      member: (v: SeamValue) =>
        (v as number) % 2 === 0 ? { ok: true as const } : { ok: false as const, reason: "odd" },
    }
    const ruled = expr.rule(custom)
    custom.member = () => ({ ok: true })
    expect(ruled.rule.member(3, ctx)).toEqual({ ok: false, reason: "odd" })
    expect(() => {
      ;(ruled.rule as { member: unknown }).member = () => ({ ok: true })
    }).toThrow(TypeError)
    expect(Object.isFrozen(rule.token().rule)).toBe(true)

    const object = expr.object({ a: 1 })
    expect(() => {
      ;(object.fields as Record<string, unknown>).b = toExpr(2)
    }).toThrow(TypeError)
    const array = expr.array([1])
    expect(() => {
      ;(array.items as unknown[]).push(toExpr(2))
    }).toThrow(TypeError)
  })

  test("a class-based custom rule keeps its prototype methods and receiver", () => {
    class Between implements Rule<number> {
      readonly id = "between"
      readonly valueType = "number" as const
      constructor(
        private readonly min: number,
        private readonly max: number,
      ) {}
      sample() {
        return this.min
      }
      member(value: SeamValue) {
        return (value as number) >= this.min && (value as number) <= this.max
          ? { ok: true as const }
          : { ok: false as const, reason: "out of range" }
      }
    }
    const ruled = expr.rule(new Between(2, 4))
    expect(ruled.rule.sample?.(ctx)).toBe(2)
    expect(ruled.rule.member(3, ctx)).toEqual({ ok: true })
    expect(ruled.rule.member(5, ctx)).toEqual({ ok: false, reason: "out of range" })
    expect(Object.isFrozen(ruled.rule)).toBe(true)
  })

  test("an ArrayExpr rejects holes, as literal arrays do", () => {
    // eslint-disable-next-line no-sparse-arrays
    expect(() => expr.array([1, , expr.ref(a, "id")])).toThrow(/\[1\]: a sparse array/)
    expect(() => expr.array(new Array(2))).toThrow(/sparse array/)
  })
})

// Type-level: the nominal type agrees with `instanceof`.
// eslint-disable-next-line no-constant-condition
if (false) {
  const ref = expr.ref(a, "id")
  // @ts-expect-error a spread copy is not an expression
  const copy: RefExpr = { ...ref }
  // @ts-expect-error a hand-written object is not an expression
  const handWritten: Expr = { entry: "a", field: "id", declaration: a }
  const real: Expr = ref
  void [copy, handWritten, real]

  // Structures keep their members' value types (one level, no deep types).
  const typed: Expr<{ readonly name: string; readonly n: number }> = expr.object({
    name: expr.ref(a, "name"),
    n: 1,
  })
  const list: Expr<readonly number[]> = expr.array([1, expr.ref(b, "n")])
  // @ts-expect-error a member of another type is rejected
  const wrong: Expr<{ readonly name: number }> = expr.object({
    name: expr.ref(a, "name"),
  })
  // Members normalize: a Date is an Instant, a Uint8Array is Bytes.
  const normalized: Expr<{ readonly at: Instant; readonly blob: Bytes }> = expr.object({
    at: new Date(0),
    blob: new Uint8Array([1]),
  })
  refsOf(expr.object({ at: new Date(0) }))
  refsOf(expr.array([new Uint8Array([1])]))
  void [typed, list, wrong, normalized]
}
