/**
 * Value rules, each defined once (ADR 0003): the value type it applies to, how
 * setup samples a member, and the membership predicate verification applies.
 * Only the core evaluates rules; stores never see them.
 */

import type { Random, TimeWindow } from "./context.js"
import { Instant, valueKind, type RoundingMode, type SeamValue } from "./values.js"

/** The kinds of value a rule produces and accepts (see `valueKind`). */
export type ValueType =
  | "string"
  | "number"
  | "bigint"
  | "boolean"
  | "decimal"
  | "bytes"
  | "instant"
  | "localDateTime"
  | "localDate"

export interface RuleContext {
  /** The run's reference time, fixed for the whole run. */
  readonly now: Instant
  readonly random: Random
  /** When the application ran. Required by rules that set `needsWindow`. */
  readonly window?: TimeWindow
  /** How the field's store keeps time (default: nanoseconds, truncated). */
  readonly precision?: TimePrecision
}

/**
 * A store's time precision. The unit and the rounding mode are separate:
 * MySQL `DATETIME(0)` keeps seconds but rounds half up, while other stores
 * truncate.
 */
export interface TimePrecision {
  readonly nanos: bigint
  /**
   * `either`: the store truncates some writes and rounds others. MySQL rounds
   * fractional values the application writes, but truncates values its own
   * clock fills in (CURRENT_TIMESTAMP), so a stored value may be either.
   */
  readonly mode: RoundingMode | "either"
}

/** The stored forms an instant can take, as a range: lowest and highest. */
export function storedRange(at: Instant, precision: TimePrecision | undefined): [Instant, Instant] {
  if (!precision) return [at, at]
  const floor = at.quantize(precision.nanos, "truncate")
  const round = at.quantize(precision.nanos, "round")
  if (precision.mode === "truncate") return [floor, floor]
  if (precision.mode === "round") return [round, round]
  return [floor, round]
}

export type RuleVerdict = { readonly ok: true } | { readonly ok: false; readonly reason: string }

export interface Rule<T extends SeamValue = SeamValue> {
  readonly id: string
  readonly valueType: ValueType
  /** Verification of this rule judges time against the run's window. */
  readonly needsWindow?: boolean
  /**
   * A member setup writes. Every rule has one: a manifest is always both set
   * up and verified, so a rule setup cannot satisfy cannot exist.
   */
  sample(ctx: RuleContext): T
  member(value: SeamValue, ctx: RuleContext): RuleVerdict
}

const OK: RuleVerdict = Object.freeze({ ok: true })
const no = (reason: string): RuleVerdict => Object.freeze({ ok: false, reason })

/** Checks the value's kind first, so every rule rejects other types uniformly. */
export function evaluateMembership(rule: Rule, value: SeamValue, ctx: RuleContext): RuleVerdict {
  // A configuration error never depends on the value.
  if (rule.needsWindow && ctx.window === undefined) {
    throw new Error(`[seam] ${rule.id} needs a test window; pass { window } to verify()`)
  }
  const kind = valueKind(value)
  if (kind !== rule.valueType) return no(`${rule.id} expects a ${rule.valueType}, got a ${kind}`)
  return rule.member(value, ctx)
}

function randomInt(random: Random, min: number, max: number): number {
  return min + Math.floor(random.next() * (max - min + 1))
}

const ALPHANUMERIC = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"

function token(options: { length?: number } = {}): Rule<string> {
  const length = options.length ?? 32
  if (!Number.isSafeInteger(length) || length < 1) {
    throw new Error(`[seam] rule.token: length must be a positive integer`)
  }
  return {
    id: "token",
    valueType: "string",
    sample: ({ random }) =>
      Array.from(
        { length },
        () => ALPHANUMERIC[randomInt(random, 0, ALPHANUMERIC.length - 1)],
      ).join(""),
    member: (value) =>
      (value as string).length === length && /^[A-Za-z0-9]+$/.test(value as string)
        ? OK
        : no(`expected ${length} alphanumeric characters, got ${JSON.stringify(value)}`),
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

function uuid(): Rule<string> {
  return {
    id: "uuid",
    valueType: "string",
    sample: ({ random }) => {
      const hex = Array.from({ length: 32 }, () => randomInt(random, 0, 15).toString(16))
      hex[12] = "4"
      hex[16] = (8 + randomInt(random, 0, 3)).toString(16)
      const s = hex.join("")
      return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`
    },
    member: (value) =>
      UUID.test(value as string) ? OK : no(`expected a UUID, got ${JSON.stringify(value)}`),
  }
}

/**
 * An integer in an inclusive range. Sampling and membership use the same
 * range; there is no hidden default sampling range.
 */
function integer(options: { min: number; max: number }): Rule<number> {
  const { min, max } = options
  if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min > max) {
    throw new Error(`[seam] rule.integer: min and max must be safe integers with min <= max`)
  }
  return {
    id: "integer",
    valueType: "number",
    sample: ({ random }) => randomInt(random, min, max),
    member: (value) =>
      Number.isInteger(value) && (value as number) >= min && (value as number) <= max
        ? OK
        : no(`expected an integer in [${min}, ${max}], got ${String(value)}`),
  }
}

/** One of the listed strings. */
function oneOf<const T extends string>(input: readonly T[]): Rule<T> {
  // A frozen copy: changing the caller's array later changes nothing.
  const values = Object.freeze([...input])
  if (values.length === 0) throw new Error(`[seam] rule.oneOf: needs at least one value`)
  const allowed = new Set<string>(values)
  return {
    id: "oneOf",
    valueType: "string",
    sample: ({ random }) => values[randomInt(random, 0, values.length - 1)]!,
    member: (value) =>
      allowed.has(value as string)
        ? OK
        : no(
            `expected one of ${values.map((v) => JSON.stringify(v)).join(", ")}, got ${JSON.stringify(value)}`,
          ),
  }
}

/**
 * A string matching a pattern, with `RegExp.test` semantics: the pattern may
 * match anywhere in the value. To constrain the whole value, anchor the whole
 * pattern (`/^(?:…)$/`, so alternatives are grouped) without the `m` flag
 * (with `m`, `^` and `$` match at line breaks). The `g` and `y` flags are
 * ignored, so `y` does not anchor. A regex defines no sampler, so the author
 * gives the value setup writes; it must match the pattern.
 */
function matches(pattern: RegExp, options: { sample: string }): Rule<string> {
  // Without `g` and `y`, `test` keeps no `lastIndex` state, so the same input
  // always gets the same verdict. A copy: the caller's RegExp is not shared.
  const stateless = new RegExp(pattern.source, pattern.flags.replace(/[gy]/g, ""))
  const sample = options.sample
  if (typeof sample !== "string" || !stateless.test(sample)) {
    throw new Error(
      `[seam] rule.matches: the sample ${JSON.stringify(sample)} does not match ${pattern}`,
    )
  }
  return {
    id: "matches",
    valueType: "string",
    sample: () => sample,
    member: (value) =>
      stateless.test(value as string)
        ? OK
        : no(`expected to match ${pattern}, got ${JSON.stringify(value)}`),
  }
}

/**
 * An instant written while the application ran. Setup samples the run's
 * reference time. A store keeps the value at its own precision, so
 * verification accepts what the store can hold for any instant in the window:
 * the window's bounds mapped with the same precision and rounding mode.
 * Truncation can move a write below the start, and rounding can move it
 * above the end; both stay members.
 */
function instantInWindow(): Rule<Instant> {
  return {
    id: "instantInWindow",
    valueType: "instant",
    needsWindow: true,
    // With a window, its start; without one (setup), the run's reference
    // time. Mapped with the store's precision, as the store would keep it, so
    // the sample is a member under every precision and rounding mode.
    sample: ({ now, window, precision }) => storedRange(window?.start ?? now, precision)[0],
    member: (value, { window, precision }) => {
      const instant = value as Instant
      // Every stored form of every instant in the window is a member.
      const start = storedRange(window!.start, precision)[0]
      const end = storedRange(window!.end, precision)[1]
      return instant.compare(start) >= 0 && instant.compare(end) <= 0
        ? OK
        : no(`expected an instant in [${start}, ${end}], got ${instant}`)
    },
  }
}

const frozen =
  <A extends unknown[], R extends object>(factory: (...args: A) => R) =>
  (...args: A): R =>
    Object.freeze(factory(...args))

/** Built-in rules. Every definition is frozen: its methods cannot be replaced. */
export const rules = Object.freeze({
  token: frozen(token),
  uuid: frozen(uuid),
  integer: frozen(integer),
  oneOf: <const T extends string>(values: readonly T[]): Rule<T> => Object.freeze(oneOf(values)),
  matches: frozen(matches),
  instantInWindow: frozen(instantInWindow),
})
