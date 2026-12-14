/**
 * Value mapping shared by the dialects. Drivers are configured to return
 * text for BIGINT, DECIMAL and time types, so nothing is lost before Seam
 * sees it; each dialect then only handles its own text formats.
 */

import {
  Bytes,
  Decimal,
  Instant,
  LocalDate,
  LocalDateTime,
  formatValue,
  toSeamValue,
  valueKind,
  type SeamValue,
} from "seam-core"
import type { SqlColumn } from "./schema.js"

export interface TimeFormats {
  /** Driver text of a zoned timestamp, as an ISO instant. */
  instant(text: string): Instant
}

export function fromDriverValue(raw: unknown, column: SqlColumn, formats: TimeFormats): SeamValue {
  if (raw === null || raw === undefined) return null
  const fail = () =>
    new Error(
      `[seam-sql] ${column.name}: cannot read ${String(raw)} (${typeof raw}) as ${column.type}`,
    )
  switch (column.type) {
    case "number":
      if (typeof raw === "number") return raw
      if (typeof raw === "string" && raw.trim() !== "" && Number.isFinite(Number(raw)))
        return Number(raw)
      throw fail()
    case "bigint":
      if (typeof raw === "bigint") return raw
      if (typeof raw === "string" || (typeof raw === "number" && Number.isSafeInteger(raw)))
        return BigInt(raw)
      throw fail()
    case "decimal":
      if (typeof raw === "string") return new Decimal(raw)
      throw fail()
    case "string":
      if (typeof raw === "string") return raw
      throw fail()
    case "boolean":
      if (typeof raw === "boolean") return raw
      if (raw === 0 || raw === 1) return raw === 1
      throw fail()
    case "bytes":
      if (raw instanceof Uint8Array) return new Bytes(raw)
      throw fail()
    case "json":
      // Both drivers decode JSON already: a string here is a JSON string.
      return toSeamValue(raw, column.name)
    case "instant":
      if (typeof raw === "string") return formats.instant(raw)
      throw fail()
    case "localDateTime":
      if (typeof raw === "string") return new LocalDateTime(raw)
      throw fail()
    case "localDate":
      if (typeof raw === "string") return new LocalDate(raw)
      throw fail()
  }
}

/** Driver parameters for values whose representation is the same in every dialect. */
export function toDriverValue(value: SeamValue, column: SqlColumn): unknown {
  if (value === null) return null
  const kind = valueKind(value)
  const expect = (type: string) => {
    if (kind !== type) {
      throw new Error(`[seam-sql] ${column.name}: ${formatValue(value)} is not a ${column.type}`)
    }
  }
  switch (column.type) {
    case "json":
      return JSON.stringify(value)
    case "bytes":
      expect("bytes")
      return Buffer.from((value as Bytes).toUint8Array())
    case "decimal":
      expect("decimal")
      return (value as Decimal).canonical
    case "bigint":
      expect("bigint")
      return (value as bigint).toString()
    case "localDateTime":
      expect("localDateTime")
      return (value as LocalDateTime).iso.replace("T", " ")
    case "localDate":
      expect("localDate")
      return (value as LocalDate).iso
    case "instant":
      expect("instant")
      return value
    default:
      expect(column.type)
      return value
  }
}
