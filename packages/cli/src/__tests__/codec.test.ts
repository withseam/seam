import { describe, expect, test } from "vitest"
import { Bytes, Decimal, Instant, LocalDate, LocalDateTime } from "@withseam/core"
import { canonical, display, encode } from "../codec.js"

describe("capture value encoding", () => {
  test("values JSON cannot hold are tagged, not rounded or dropped", () => {
    expect(encode(2n ** 70n)).toEqual({ $bigint: "1180591620717411303424" })
    expect(encode(new Decimal("1200.50"))).toEqual({ $decimal: "1200.5" })
    expect(encode(new Bytes(new Uint8Array([0, 255])))).toEqual({ $bytes: "AP8=" })
    expect(encode(Instant.parse("2026-12-20T01:02:03.456Z"))).toEqual({ $instant: "2026-12-20T01:02:03.456Z" })
    expect(encode(new LocalDate("2026-12-20"))).toEqual({ $date: "2026-12-20" })
    expect(encode(new LocalDateTime("2026-12-20T01:02:03"))).toEqual({ $datetime: "2026-12-20T01:02:03" })
    expect(encode(-0)).toEqual({ $number: "0" })
    expect(encode(Number.NaN)).toEqual({ $number: "NaN" })
    expect(encode(Number.POSITIVE_INFINITY)).toEqual({ $number: "Infinity" })
  })

  test("stored data that looks like a tag stays distinguishable from a tag", () => {
    const stored = encode({ $decimal: "1" })
    expect(stored).toEqual({ $$decimal: "1" })
    expect(canonical(stored)).not.toBe(canonical(encode(new Decimal("1"))))
    expect(display(stored)).toBe('{"$decimal": "1"}')
  })

  test("canonical text ignores member order and distinguishes types", () => {
    expect(canonical(encode({ a: 1, b: [true, null] }))).toBe(canonical(encode({ b: [true, null], a: 1 })))
    expect(canonical(encode(1))).not.toBe(canonical(encode("1")))
    expect(canonical(encode(1n))).not.toBe(canonical(encode(1)))
    expect(canonical(encode("2026-12-20"))).not.toBe(canonical(encode(new LocalDate("2026-12-20"))))
  })

  test("a value Seam cannot represent is refused", () => {
    expect(() => encode(new Map() as never)).toThrow(/cannot capture/)
  })
})
