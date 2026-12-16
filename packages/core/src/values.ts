/**
 * The lossless runtime value model (ADR 0002). Every value the core holds,
 * compares or observes is a `SeamValue`. Special values are classes, so JSON
 * data can never be mistaken for them, and values are deeply frozen, so a
 * value never aliases mutable caller state.
 */

/** Bytes, compared byte for byte. Never decoded as text. */
export class Bytes {
  /** JS-private: a typed array cannot be frozen, so it must be unreachable. */
  readonly #bytes: Uint8Array

  constructor(bytes: ArrayLike<number>) {
    this.#bytes = Uint8Array.from(bytes)
    Object.freeze(this)
  }

  static fromBase64(base64: string): Bytes {
    const bytes = Buffer.from(base64, "base64")
    if (bytes.toString("base64") !== base64) {
      throw new Error(`[seam] not canonical base64: ${JSON.stringify(base64)}`)
    }
    return new Bytes(bytes)
  }

  get length(): number {
    return this.#bytes.length
  }

  /** A copy: callers can never mutate the value. */
  toUint8Array(): Uint8Array {
    return Uint8Array.from(this.#bytes)
  }

  toBase64(): string {
    return Buffer.from(this.#bytes).toString("base64")
  }

  equals(other: Bytes): boolean {
    return Buffer.from(this.#bytes).equals(Buffer.from(other.#bytes))
  }

  toString(): string {
    return `Bytes(${this.toBase64()})`
  }
}

const DECIMAL = /^(-)?(\d+)(?:\.(\d+))?$/

/**
 * An exact decimal number. Equality is numeric (`1.50` equals `1.5`); the
 * canonical form strips redundant zeros. No float conversion ever happens.
 */
export class Decimal {
  readonly canonical: string

  constructor(text: string) {
    const match = DECIMAL.exec(text)
    if (!match) throw new Error(`[seam] not a decimal: ${JSON.stringify(text)}`)
    const [, sign, intPart, fracPart = ""] = match
    const int = intPart!.replace(/^0+(?=\d)/, "")
    const frac = fracPart.replace(/0+$/, "")
    const body = frac === "" ? int : `${int}.${frac}`
    this.canonical = sign && body !== "0" ? `-${body}` : body
    Object.freeze(this)
  }

  equals(other: Decimal): boolean {
    return this.canonical === other.canonical
  }

  toString(): string {
    return this.canonical
  }
}

const NANOS_PER_MILLI = 1_000_000n
const NANOS_PER_SECOND = 1_000_000_000n
const MAX_DATE_NANOS = 8_640_000_000_000_000n * NANOS_PER_MILLI
const INSTANT =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(?:(Z)|([+-])(\d{2}):(\d{2}))$/

/** How a store maps an instant onto its precision. */
export type RoundingMode = "truncate" | "round"

/** An absolute point in time with nanosecond precision. */
export class Instant {
  readonly epochNanoseconds: bigint

  private constructor(epochNanoseconds: bigint) {
    this.epochNanoseconds = epochNanoseconds
    Object.freeze(this)
  }

  static fromEpochNanoseconds(nanos: bigint): Instant {
    return new Instant(nanos)
  }

  static fromEpochMilliseconds(millis: number): Instant {
    if (!Number.isSafeInteger(millis))
      throw new Error(`[seam] invalid epoch milliseconds: ${millis}`)
    return new Instant(BigInt(millis) * NANOS_PER_MILLI)
  }

  static fromDate(date: Date): Instant {
    return Instant.fromEpochMilliseconds(date.getTime())
  }

  /**
   * Parses an ISO-8601 string with an explicit offset, up to 9 fraction
   * digits. Every component is range-checked: a nonexistent date or time is
   * rejected, never rolled over into another one.
   */
  static parse(text: string): Instant {
    const match = INSTANT.exec(text)
    if (!match) throw new Error(`[seam] not an ISO instant with an offset: ${JSON.stringify(text)}`)
    const [, y, mo, d, hh, mm, ss, fraction = "", zulu, sign, oh, om] = match
    assertValidDate(Number(y), Number(mo), Number(d), text)
    if (Number(hh) > 23 || Number(mm) > 59 || Number(ss) > 59) {
      throw new Error(`[seam] invalid time: ${JSON.stringify(text)}`)
    }
    if (!zulu && (Number(oh) > 23 || Number(om) > 59)) {
      throw new Error(`[seam] invalid offset: ${JSON.stringify(text)}`)
    }
    const offsetMinutes = zulu ? 0 : (sign === "-" ? -1 : 1) * (Number(oh) * 60 + Number(om))
    const millis =
      utcMillis(Number(y), Number(mo), Number(d), Number(hh), Number(mm), Number(ss)) -
      offsetMinutes * 60_000
    const subSecond = BigInt(fraction.padEnd(9, "0") || "0")
    return new Instant(BigInt(millis) * NANOS_PER_MILLI + subSecond)
  }

  /** Rounds down to a multiple of `precisionNanos`. */
  floor(precisionNanos: bigint): Instant {
    const remainder = ((this.epochNanoseconds % precisionNanos) + precisionNanos) % precisionNanos
    return new Instant(this.epochNanoseconds - remainder)
  }

  /**
   * Maps the instant onto a store's precision: `truncate` rounds down, and
   * `round` rounds half up (as MySQL does for fractional seconds).
   */
  quantize(precisionNanos: bigint, mode: RoundingMode): Instant {
    if (precisionNanos <= 0n) throw new Error(`[seam] precision must be positive`)
    return mode === "truncate"
      ? this.floor(precisionNanos)
      : Instant.fromEpochNanoseconds(this.epochNanoseconds + precisionNanos / 2n).floor(
          precisionNanos,
        )
  }

  compare(other: Instant): number {
    return this.epochNanoseconds < other.epochNanoseconds
      ? -1
      : this.epochNanoseconds > other.epochNanoseconds
        ? 1
        : 0
  }

  equals(other: Instant): boolean {
    return this.epochNanoseconds === other.epochNanoseconds
  }

  toString(): string {
    const second = this.floor(NANOS_PER_SECOND)
    const base = new Date(Number(second.epochNanoseconds / NANOS_PER_MILLI)).toISOString()
    const fraction = String(this.epochNanoseconds - second.epochNanoseconds)
      .padStart(9, "0")
      .replace(/0+$/, "")
    // Drop only the millisecond suffix: expanded years (+010000) keep their seconds.
    return `${base.replace(/\.\d{3}Z$/, "")}${fraction ? `.${fraction}` : ""}Z`
  }
}

const LOCAL_DATE = /^(\d{4})-(\d{2})-(\d{2})$/
const LOCAL_DATE_TIME = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?$/

/**
 * Epoch milliseconds for a UTC date and time. `Date.UTC` maps years 0–99 to
 * 1900–1999, so the year is set with `setUTCFullYear`, which takes it literally.
 */
function utcMillis(year: number, month: number, day: number, h = 0, m = 0, s = 0): number {
  const date = new Date(0)
  date.setUTCFullYear(year, month - 1, day)
  date.setUTCHours(h, m, s, 0)
  return date.getTime()
}

function assertValidDate(year: number, month: number, day: number, text: string): void {
  const date = new Date(utcMillis(year, month, day))
  if (
    month < 1 ||
    month > 12 ||
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    throw new Error(`[seam] invalid date: ${JSON.stringify(text)}`)
  }
}

/** A calendar date without a time zone. */
export class LocalDate {
  readonly iso: string

  constructor(text: string) {
    const match = LOCAL_DATE.exec(text)
    if (!match) throw new Error(`[seam] not a local date (YYYY-MM-DD): ${JSON.stringify(text)}`)
    assertValidDate(Number(match[1]), Number(match[2]), Number(match[3]), text)
    this.iso = text
    Object.freeze(this)
  }

  equals(other: LocalDate): boolean {
    return this.iso === other.iso
  }

  toString(): string {
    return this.iso
  }
}

/** A wall-clock date and time without a time zone, up to nanoseconds. */
export class LocalDateTime {
  /** Canonical form: `YYYY-MM-DDTHH:MM:SS[.fraction]`, trailing zeros stripped. */
  readonly iso: string

  constructor(text: string) {
    const match = LOCAL_DATE_TIME.exec(text)
    if (!match) throw new Error(`[seam] not a local date-time: ${JSON.stringify(text)}`)
    const [, date, hh, mm, ss, fraction = ""] = match
    new LocalDate(date!)
    if (Number(hh) > 23 || Number(mm) > 59 || Number(ss) > 59) {
      throw new Error(`[seam] invalid time: ${JSON.stringify(text)}`)
    }
    const frac = fraction.replace(/0+$/, "")
    this.iso = `${date}T${hh}:${mm}:${ss}${frac ? `.${frac}` : ""}`
    Object.freeze(this)
  }

  equals(other: LocalDateTime): boolean {
    return this.iso === other.iso
  }

  toString(): string {
    return this.iso
  }
}

export type SeamScalar =
  | null
  | boolean
  | string
  | number
  | bigint
  | Decimal
  | Bytes
  | Instant
  | LocalDateTime
  | LocalDate

export type SeamValue = SeamScalar | readonly SeamValue[] | { readonly [key: string]: SeamValue }

export type SeamObject = { readonly [key: string]: SeamValue }

function isSpecial(value: object): boolean {
  return (
    value instanceof Bytes ||
    value instanceof Decimal ||
    value instanceof Instant ||
    value instanceof LocalDateTime ||
    value instanceof LocalDate
  )
}

function isPlainObject(value: object): boolean {
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/**
 * Converts caller input to a deeply frozen `SeamValue`, copying everything.
 * `Date` becomes an `Instant` and `Uint8Array` (including `Buffer`) becomes
 * `Bytes`. Anything else that is not JSON-like data is rejected: an unknown
 * class instance is never silently copied key by key.
 */
export function toSeamValue(input: unknown, path = "value"): SeamValue {
  if (input === null) return null
  switch (typeof input) {
    case "string":
    case "boolean":
    case "bigint":
      return input
    case "number":
      if (!Number.isFinite(input))
        throw new Error(`[seam] ${path}: ${input} is not a finite number`)
      return Object.is(input, -0) ? 0 : input
    case "undefined":
      throw new Error(`[seam] ${path}: undefined is not a value; omit the field or use null`)
    case "object":
      break
    default:
      throw new Error(`[seam] ${path}: a ${typeof input} is not a value`)
  }
  const object = input as object
  if (isSpecial(object)) return object as SeamScalar
  if (object instanceof Date) {
    if (Number.isNaN(object.getTime())) throw new Error(`[seam] ${path}: invalid Date`)
    return Instant.fromDate(object)
  }
  if (object instanceof Uint8Array) return new Bytes(object)
  if (Array.isArray(object)) {
    const items: SeamValue[] = []
    for (let index = 0; index < object.length; index++) {
      // A hole is not a value: `map` would keep it, and equality would skip it.
      if (!(index in object))
        throw new Error(`[seam] ${path}[${index}]: a sparse array has no value here`)
      items.push(toSeamValue(object[index], `${path}[${index}]`))
    }
    return Object.freeze(items)
  }
  if (!isPlainObject(object)) {
    const name = (object as { constructor?: { name?: string } }).constructor?.name ?? "object"
    throw new Error(
      `[seam] ${path}: a ${name} instance is not a value. Expressions inside a structure need seam.object() or seam.array().`,
    )
  }
  // Object.fromEntries defines own properties, so a "__proto__" key stays data
  // instead of replacing the prototype.
  return Object.freeze(
    Object.fromEntries(
      Object.entries(object).map(([key, item]) => [key, toSeamValue(item, `${path}.${key}`)]),
    ),
  )
}

/** The type name of a value, as used in failure messages and rule checks. */
export function valueKind(value: SeamValue): string {
  if (value === null) return "null"
  if (Array.isArray(value)) return "array"
  if (value instanceof Bytes) return "bytes"
  if (value instanceof Decimal) return "decimal"
  if (value instanceof Instant) return "instant"
  if (value instanceof LocalDateTime) return "localDateTime"
  if (value instanceof LocalDate) return "localDate"
  return typeof value === "object" ? "object" : typeof value
}

/**
 * Equality, defined once (ADR 0002). Values of different kinds are never
 * equal: `5` is not `5n`, not `"5"` and not `Decimal("5")`. Adapters map
 * store values to the right kind before they reach the core.
 */
export function valueEquals(a: SeamValue, b: SeamValue): boolean {
  if (a === b) return true
  const kind = valueKind(a)
  if (kind !== valueKind(b)) return false
  switch (kind) {
    case "bytes":
      return (a as Bytes).equals(b as Bytes)
    case "decimal":
      return (a as Decimal).equals(b as Decimal)
    case "instant":
      return (a as Instant).equals(b as Instant)
    case "localDateTime":
      return (a as LocalDateTime).equals(b as LocalDateTime)
    case "localDate":
      return (a as LocalDate).equals(b as LocalDate)
    case "array": {
      const left = a as readonly SeamValue[]
      const right = b as readonly SeamValue[]
      return left.length === right.length && left.every((item, i) => valueEquals(item, right[i]!))
    }
    case "object": {
      const left = a as SeamObject
      const right = b as SeamObject
      const keys = Object.keys(left)
      return (
        keys.length === Object.keys(right).length &&
        keys.every((key) => Object.hasOwn(right, key) && valueEquals(left[key]!, right[key]!))
      )
    }
    default:
      return false
  }
}

/** A readable rendering for failure messages. */
export function formatValue(value: SeamValue): string {
  switch (valueKind(value)) {
    case "string":
      return JSON.stringify(value)
    case "bigint":
      return `${value}n`
    case "array":
      return `[${(value as readonly SeamValue[]).map(formatValue).join(", ")}]`
    case "object":
      return `{ ${Object.entries(value as SeamObject)
        .map(([key, item]) => `${key}: ${formatValue(item)}`)
        .join(", ")} }`
    case "null":
      return "null"
    case "number":
    case "boolean":
      return String(value)
    case "instant": {
      const instant = value as Instant
      const nanos = instant.epochNanoseconds
      return nanos < -MAX_DATE_NANOS || nanos > MAX_DATE_NANOS
        ? `instant(${nanos}ns since Unix epoch)`
        : `instant(${instant})`
    }
    default:
      return `${valueKind(value)}(${String(value)})`
  }
}
