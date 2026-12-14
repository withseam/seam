/**
 * The manifest IR (ADR 0001). A declared field holds an `Expr`. Builders
 * return `Expr` instances; any other input becomes a `Literal` once, at the
 * DSL boundary, and is never reinterpreted. An expression is recognized by
 * class, and its TypeScript type is the same class, so the runtime and the
 * type level agree.
 */

import type { Rule } from "./rules.js"
import { toSeamValue, type SeamValue } from "./values.js"

export abstract class Expr<T = SeamValue> {
  /** Phantom: the value type the expression evaluates to. */
  declare readonly __value?: T
  /** Makes the type nominal: a structurally similar object is not an `Expr`. */
  declare private readonly __expr: never
}

/** Concrete data. Whatever its shape, it is compared as data. */
export class Literal<T extends SeamValue = SeamValue> extends Expr<T> {
  readonly value: T

  /** Copies and freezes the value, so later changes to the input never leak in. */
  constructor(value: T) {
    super()
    this.value = toSeamValue(value) as T
    Object.freeze(this)
  }
}

/** A value rule: setup samples a member, verification checks membership. */
export class RuleExpr<T extends SeamValue = SeamValue> extends Expr<T> {
  readonly rule: Rule<T>

  /** Freezes a copy of the rule definition: its methods cannot be replaced. */
  constructor(rule: Rule<T>) {
    super()
    this.rule = Object.freeze({ ...rule })
    Object.freeze(this)
  }
}

/** The observed value of another entry's field. */
export class RefExpr<T = SeamValue> extends Expr<T> {
  constructor(
    readonly entry: string,
    readonly field: string,
  ) {
    super()
    Object.freeze(this)
  }
}

/**
 * A value the store assigns at setup (an auto-increment key, a server
 * timestamp). Verification accepts any value and observes it.
 */
export class GeneratedExpr<T = SeamValue> extends Expr<T> {
  constructor() {
    super()
    Object.freeze(this)
  }
}

/** An object whose members are expressions. */
export class ObjectExpr extends Expr<{ readonly [key: string]: SeamValue }> {
  readonly fields: Readonly<Record<string, Expr>>

  constructor(fields: Record<string, unknown>) {
    super()
    // Own properties only: a "__proto__" key is a field, not a prototype.
    this.fields = Object.freeze(
      Object.fromEntries(Object.entries(fields).map(([key, item]) => [key, toExpr(item, key)])),
    )
    Object.freeze(this)
  }
}

/** An array whose items are expressions. */
export class ArrayExpr extends Expr<readonly SeamValue[]> {
  readonly items: readonly Expr[]

  constructor(items: readonly unknown[]) {
    super()
    this.items = Object.freeze(items.map((item, index) => toExpr(item, `[${index}]`)))
    Object.freeze(this)
  }
}

/** The DSL boundary: an `Expr` stays as it is; anything else is a literal. */
export function toExpr(input: unknown, path = "value"): Expr {
  if (input instanceof Expr) return input
  return new Literal(toSeamValue(input, path))
}

/** Every reference inside an expression, for dependency planning. */
export function refsOf(expr: Expr): RefExpr[] {
  if (expr instanceof RefExpr) return [expr]
  if (expr instanceof ObjectExpr) return Object.values(expr.fields).flatMap(refsOf)
  if (expr instanceof ArrayExpr) return expr.items.flatMap(refsOf)
  return []
}

/** Builders for the DSL. */
export const expr = {
  ref: <T = SeamValue>(entry: string, field: string): RefExpr<T> => new RefExpr<T>(entry, field),
  rule: <T extends SeamValue>(rule: Rule<T>): RuleExpr<T> => new RuleExpr(rule),
  generated: <T = SeamValue>(): GeneratedExpr<T> => new GeneratedExpr<T>(),
  object: (fields: Record<string, unknown>): ObjectExpr => new ObjectExpr(fields),
  array: (items: readonly unknown[]): ArrayExpr => new ArrayExpr(items),
}
