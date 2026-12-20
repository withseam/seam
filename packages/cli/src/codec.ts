/**
 * Captured values as JSON without loss (ADR 0002). Special values are tagged
 * objects; a member name that starts with "$" is escaped with another "$",
 * so a tag never collides with stored data. Two values are equal exactly when
 * their canonical texts are equal.
 */

import { Bytes, Decimal, Instant, LocalDate, LocalDateTime, type SeamValue } from "@withseam/core"

export type Encoded =
  | null
  | boolean
  | number
  | string
  | readonly Encoded[]
  | { readonly [key: string]: Encoded }

export function encode(value: SeamValue): Encoded {
  if (value === null || typeof value === "boolean" || typeof value === "string") return value
  if (typeof value === "number") {
    return Number.isFinite(value) && !Object.is(value, -0) ? value : { $number: String(value) }
  }
  if (typeof value === "bigint") return { $bigint: value.toString() }
  if (value instanceof Decimal) return { $decimal: value.canonical }
  if (value instanceof Bytes) return { $bytes: value.toBase64() }
  if (value instanceof Instant) return { $instant: value.toString() }
  if (value instanceof LocalDate) return { $date: value.iso }
  if (value instanceof LocalDateTime) return { $datetime: value.iso }
  if (Array.isArray(value)) return value.map(encode)
  if (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null) {
    return Object.fromEntries(
      Object.entries(value as Record<string, SeamValue>).map(([k, v]) => [
        k.startsWith("$") ? `$${k}` : k,
        encode(v),
      ]),
    )
  }
  throw new Error(`[seam] cannot capture a value of type ${value.constructor?.name ?? typeof value}`)
}

/** JSON text with object members sorted, so equal values have equal texts. */
export function canonical(value: Encoded): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`
  const object = value as { readonly [key: string]: Encoded }
  return `{${Object.keys(object)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonical(object[k]!)}`)
    .join(",")}}`
}

const TAGS = ["$number", "$bigint", "$decimal", "$bytes", "$instant", "$date", "$datetime", "$hmac"]

/** A short, readable rendering for people. Redacted values show only a digest prefix. */
export function display(value: Encoded): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(display).join(", ")}]`
  const object = value as { readonly [key: string]: Encoded }
  const keys = Object.keys(object)
  if (keys.length === 1 && TAGS.includes(keys[0]!)) {
    const tag = keys[0]!
    const text = String(object[tag])
    switch (tag) {
      case "$hmac":
        return `<redacted ${text.slice(0, 8)}>`
      case "$bytes":
        return text.length > 24 ? `<bytes ${text.slice(0, 24)}…>` : `<bytes ${text}>`
      case "$bigint":
        return `${text}n`
      default:
        return text
    }
  }
  return `{${keys
    .map((k) => `${JSON.stringify(k.startsWith("$$") ? k.slice(1) : k)}: ${display(object[k]!)}`)
    .join(", ")}}`
}
