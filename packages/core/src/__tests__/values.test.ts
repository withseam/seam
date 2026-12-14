import { describe, expect, test } from "vitest"
import {
  Bytes,
  Decimal,
  Instant,
  LocalDate,
  LocalDateTime,
  toSeamValue,
  valueEquals,
  type SeamValue,
} from "../index.js"

describe("values are lossless (ADR 0002)", () => {
  test("different bytes are never equal, even when both decode as replacement text (#25)", () => {
    const a = new Bytes([0xff, 0xfe])
    const b = new Bytes([0xfd, 0xfc])
    expect(Buffer.from(a.toUint8Array()).toString("utf-8")).toBe(
      Buffer.from(b.toUint8Array()).toString("utf-8"),
    )
    expect(valueEquals(a, b)).toBe(false)
    expect(valueEquals(a, new Bytes([0xff, 0xfe]))).toBe(true)
  })

  test("bytes never equal text or JSON that describes them", () => {
    const bytes = new Bytes(Buffer.from("hello"))
    expect(valueEquals(bytes, "hello")).toBe(false)
    expect(valueEquals(bytes, toSeamValue({ $binary: bytes.toBase64() }))).toBe(false)
  })

  test("values of different kinds are never equal", () => {
    const five: SeamValue[] = [5, 5n, "5", new Decimal("5")]
    for (const a of five) for (const b of five) expect(valueEquals(a, b)).toBe(a === b)
  })

  test("decimals compare numerically without float conversion", () => {
    expect(valueEquals(new Decimal("1.50"), new Decimal("1.5"))).toBe(true)
    expect(valueEquals(new Decimal("-0.0"), new Decimal("0"))).toBe(true)
    expect(valueEquals(new Decimal("0.10000000000000000001"), new Decimal("0.1"))).toBe(false)
    expect(() => new Decimal("1e3")).toThrow(/not a decimal/)
  })

  test("instants keep sub-millisecond precision", () => {
    const a = Instant.parse("2026-01-02T03:04:05.123456789Z")
    const b = Instant.parse("2026-01-02T03:04:05.123456Z")
    expect(valueEquals(a, b)).toBe(false)
    expect(a.toString()).toBe("2026-01-02T03:04:05.123456789Z")
    expect(Instant.parse("2026-01-02T12:04:05+09:00").toString()).toBe("2026-01-02T03:04:05Z")
    expect(a.floor(1_000_000_000n).toString()).toBe("2026-01-02T03:04:05Z")
  })

  test("local date-times keep fractions and are canonical", () => {
    expect(new LocalDateTime("2026-01-02 03:04:05.500").iso).toBe("2026-01-02T03:04:05.5")
    expect(
      valueEquals(
        new LocalDateTime("2026-01-02T03:04:05.1"),
        new LocalDateTime("2026-01-02T03:04:05"),
      ),
    ).toBe(false)
    expect(() => new LocalDate("2026-02-30")).toThrow(/invalid date/)
    expect(valueEquals(new LocalDate("2026-01-02"), new LocalDateTime("2026-01-02T00:00:00"))).toBe(
      false,
    )
  })

  test("Date and Buffer convert to values, never to {} or an index map", () => {
    const value = toSeamValue({ at: new Date(0), blob: Buffer.from([1, 2]) }) as {
      at: SeamValue
      blob: SeamValue
    }
    expect(value.at).toBeInstanceOf(Instant)
    expect(valueEquals(value.at, Instant.fromEpochMilliseconds(0))).toBe(true)
    expect(value.blob).toBeInstanceOf(Bytes)
    expect(valueEquals(value.blob, new Bytes([1, 2]))).toBe(true)
  })

  test("values never alias caller state", () => {
    const buffer = Buffer.from([1, 2, 3])
    const input = { nested: { list: [1, 2] }, buffer }
    const value = toSeamValue(input)
    input.nested.list.push(3)
    buffer[0] = 9
    expect(
      valueEquals(value, toSeamValue({ nested: { list: [1, 2] }, buffer: Buffer.from([1, 2, 3]) })),
    ).toBe(true)
    expect(Object.isFrozen(value)).toBe(true)
    const bytes = (value as { buffer: Bytes }).buffer.toUint8Array()
    bytes[0] = 7
    expect((value as { buffer: Bytes }).buffer.toUint8Array()[0]).toBe(1)
  })

  test("unknown class instances, undefined and non-finite numbers are rejected", () => {
    expect(() => toSeamValue(new Map())).toThrow(/Map instance is not a value/)
    expect(() => toSeamValue({ a: undefined })).toThrow(/value.a: undefined/)
    expect(() => toSeamValue(Number.NaN)).toThrow(/finite/)
  })

  test("object equality requires the same keys", () => {
    expect(valueEquals(toSeamValue({ a: 1 }), toSeamValue({ a: 1, b: null }))).toBe(false)
    expect(valueEquals(toSeamValue({ a: 1, b: [2] }), toSeamValue({ b: [2], a: 1 }))).toBe(true)
  })
})
