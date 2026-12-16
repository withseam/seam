/**
 * Canonical resource locations (ADR 0010 §5). A location is the values of a
 * resource's key fields. Its id is a type-tagged encoding consistent with
 * `valueEquals`: equal locations have equal ids, different ones never share
 * one. Display formatting is for messages only.
 */

import type { StoreRecord, ResourceSpec } from "./store.js"
import {
  Bytes,
  Decimal,
  Instant,
  LocalDate,
  LocalDateTime,
  valueKind,
  type SeamValue,
} from "./values.js"

const SCALAR_KINDS = new Set([
  "string",
  "number",
  "bigint",
  "boolean",
  "decimal",
  "bytes",
  "instant",
  "localDateTime",
  "localDate",
])

function canonical(value: SeamValue): string {
  if (value instanceof Decimal) return value.canonical
  if (value instanceof Bytes) return value.toBase64()
  if (value instanceof Instant) return value.epochNanoseconds.toString()
  if (value instanceof LocalDateTime || value instanceof LocalDate) return value.iso
  return String(value)
}

export interface Located {
  readonly location: StoreRecord
  readonly id: string
}

/**
 * The location of a record, validated: every key field is present, not null
 * and a scalar. Anything else is refused at the adapter boundary, so missing
 * or structured keys can never collapse unrelated records.
 */
export function locate(
  store: string,
  resource: string,
  spec: Pick<ResourceSpec, "key">,
  record: StoreRecord,
): Located {
  if (spec.key.length === 0) throw new Error(`[seam] ${store}.${resource} declares no key fields`)
  const parts: [string, string, string][] = []
  const entries: [string, SeamValue][] = []
  for (const field of spec.key) {
    const value = Object.hasOwn(record, field) ? record[field] : undefined
    const kind = value === undefined ? "missing" : valueKind(value)
    if (!SCALAR_KINDS.has(kind)) {
      throw new Error(
        `[seam] ${store}.${resource}: key field "${field}" must be a scalar value, got ${kind}`,
      )
    }
    entries.push([field, value!])
    parts.push([field, kind, canonical(value!)])
  }
  parts.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  // Own properties only: a key field named __proto__ stays a field.
  return {
    location: Object.freeze(Object.fromEntries(entries)),
    id: JSON.stringify([store, resource, parts]),
  }
}
