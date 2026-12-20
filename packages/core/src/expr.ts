/**
 * The manifest IR (ADR 0001). A declared field holds an `Expr`. Builders
 * return `Expr` instances; any other input becomes a `Literal` once, at the
 * DSL boundary, and is never reinterpreted. An expression is recognized by
 * class, and its TypeScript type is the same class, so the runtime and the
 * type level agree.
 */

import type { Rule } from "./rules.js"
import type { AnyResource, EntryHandle, FieldsOf } from "./schema.js"
import { toSeamValue, type Bytes, type Instant, type SeamValue } from "./values.js"

export abstract class Expr<T = SeamValue> {
  /** Phantom: the value type the expression evaluates to. */
  declare readonly __value?: T
  /** Makes the type nominal: a structurally similar object is not an `Expr`. */
  declare private readonly __expr: never
}

declare const generated: unique symbol

/** An expression that supplies or checks a value itself. */
export type ValueExpr<T> = Expr<T> & { readonly [generated]?: never }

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

  /**
   * Freezes a copy of the rule definition, so its methods cannot be replaced.
   * The methods are bound to the original, so a class-based rule keeps its
   * prototype methods and their receiver.
   */
  constructor(rule: Rule<T>) {
    super()
    this.rule = Object.freeze({
      id: rule.id,
      valueType: rule.valueType,
      ...(rule.needsWindow === undefined ? {} : { needsWindow: rule.needsWindow }),
      sample: rule.sample.bind(rule),
      member: rule.member.bind(rule),
    })
    Object.freeze(this)
  }
}

/** The observed value of another entry's field. */
export class RefExpr<T = SeamValue> extends Expr<T> {
  constructor(
    readonly entry: string,
    readonly field: string,
    /** The handle of the declaration it names; a manifest accepts only its own (ADR 0018). */
    readonly declaration: object,
  ) {
    super()
    Object.freeze(this)
  }
}

type TextPart = string | RefExpr
type TextPartInput<T> =
  T extends RefExpr<infer V>
    ? SeamValue extends V
      ? T
      : [V] extends [string | number | bigint]
        ? T
        : never
    : T
type TextParts<P extends readonly TextPart[]> = { [K in keyof P]: TextPartInput<P[K]> }

export class ConcatExpr extends Expr<string> {
  constructor(readonly parts: readonly TextPart[]) {
    super()
    if (!parts.every((p) => typeof p === "string" || p instanceof RefExpr))
      throw new Error("[seam] expr.concat accepts only strings and field references")
    Object.freeze(parts)
    Object.freeze(this)
  }
}

export function textOf(ref: RefExpr, value: SeamValue): string {
  if (
    typeof value === "string" ||
    typeof value === "bigint" ||
    (typeof value === "number" && Number.isSafeInteger(value))
  )
    return String(value)
  throw new Error(
    `[seam] expr.concat needs a string, bigint or safe integer at ${ref.entry}.${ref.field}`,
  )
}

/**
 * A value the store assigns at setup (an auto-increment key, a server
 * timestamp). Verification accepts any value and observes it.
 */
export class GeneratedExpr extends Expr {
  declare readonly [generated]: true

  constructor() {
    super()
    Object.freeze(this)
  }
}

/** An object whose members are expressions. */
export class ObjectExpr<T = { readonly [key: string]: SeamValue }> extends Expr<T> {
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
export class ArrayExpr<T = readonly SeamValue[]> extends Expr<T> {
  readonly items: readonly Expr[]

  constructor(items: readonly unknown[]) {
    super()
    const converted: Expr[] = []
    for (let index = 0; index < items.length; index++) {
      // Every position holds an expression; a hole would be silently skipped.
      if (!(index in items))
        throw new Error(`[seam] [${index}]: a sparse array has no expression here`)
      converted.push(toExpr(items[index], `[${index}]`))
    }
    this.items = Object.freeze(converted)
    Object.freeze(this)
  }
}

/** The DSL boundary: an `Expr` stays as it is; anything else is a literal. */
export function toExpr(input: unknown, path = "value"): Expr {
  if (input instanceof Expr) return input
  return new Literal(toSeamValue(input, path))
}

/** Every reference inside an expression, for dependency planning. */
export function refsOf(expr: Expr, textOnly = false): RefExpr[] {
  if (expr instanceof RefExpr) return textOnly ? [] : [expr]
  if (expr instanceof ConcatExpr)
    return expr.parts.filter((p): p is RefExpr => p instanceof RefExpr)
  if (expr instanceof ObjectExpr)
    return Object.values(expr.fields).flatMap((e) => refsOf(e, textOnly))
  if (expr instanceof ArrayExpr) return expr.items.flatMap((e) => refsOf(e, textOnly))
  return []
}

/**
 * The value type a member normalizes to (one level): an expression's value
 * type, `Instant` for a `Date`, `Bytes` for a `Uint8Array`, the literal's own
 * type when it already is a `SeamValue`, and `SeamValue` otherwise.
 */
export type MemberValue<X> =
  X extends Expr<infer V>
    ? V
    : X extends Date
      ? Instant
      : X extends Uint8Array
        ? Bytes
        : X extends SeamValue
          ? X
          : SeamValue

/** Builders for the DSL. */
export const expr = {
  /** Exact text built from literal strings and live scalar references. */
  concat: <const P extends readonly TextPart[]>(...parts: P & TextParts<P>): ValueExpr<string> =>
    parts.every((p) => typeof p === "string") ? new Literal(parts.join("")) : new ConcatExpr(parts),
  /** The observed value of an entry's field; typed by the entry's resource. */
  ref: <R extends AnyResource, K extends keyof FieldsOf<R> & string>(
    entry: EntryHandle<R>,
    field: K,
  ): RefExpr<FieldsOf<R>[K]> => new RefExpr(entry.key, field, entry),
  rule: <T extends SeamValue>(rule: Rule<T>): RuleExpr<T> => new RuleExpr(rule),
  /** Accepted only on fields the store generates. */
  generated: (): GeneratedExpr => new GeneratedExpr(),
  object: <const F extends Record<string, unknown>>(
    fields: F,
  ): ObjectExpr<{ readonly [K in keyof F]: MemberValue<F[K]> }> => new ObjectExpr(fields),
  array: <const I extends readonly unknown[]>(
    items: I,
  ): ArrayExpr<readonly MemberValue<I[number]>[]> => new ArrayExpr(items),
}
