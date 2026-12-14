import { describe, expect, test } from "vitest"
import {
  Expr,
  Literal,
  RefExpr,
  RuleExpr,
  expr,
  refsOf,
  rule,
  toExpr,
  valueEquals,
  toSeamValue,
} from "../index.js"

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
    expect(toExpr(expr.ref("a", "id"))).toBeInstanceOf(RefExpr)
  })

  test("a spread copy of an expression is not an expression", () => {
    const copy = { ...expr.ref("a", "id") }
    expect(copy).not.toBeInstanceOf(Expr)
    expect(toExpr(copy)).toBeInstanceOf(Literal)
  })

  test("an expression nested in plain data is rejected, not silently copied", () => {
    expect(() => toExpr({ author: expr.ref("a", "id") })).toThrow(/seam.object/)
  })

  test("structures with expressions are explicit and expose their references", () => {
    const e = expr.object({
      author: expr.ref("a", "id"),
      tags: expr.array(["x", expr.ref("b", "name")]),
    })
    expect(refsOf(e).map((r) => `${r.entry}.${r.field}`)).toEqual(["a.id", "b.name"])
  })

  test("a literal does not change when the caller mutates its input", () => {
    const input = { list: [1] }
    const e = toExpr(input) as Literal
    input.list.push(2)
    expect(valueEquals(e.value, toSeamValue({ list: [1] }))).toBe(true)
  })
})

// Type-level: the nominal type agrees with `instanceof`.
// eslint-disable-next-line no-constant-condition
if (false) {
  const ref = expr.ref("a", "id")
  // @ts-expect-error a spread copy is not an expression
  const copy: RefExpr = { ...ref }
  // @ts-expect-error a hand-written object is not an expression
  const handWritten: Expr = { entry: "a", field: "id" }
  const real: Expr = ref
  void [copy, handWritten, real]
}
