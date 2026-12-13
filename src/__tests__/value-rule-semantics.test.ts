import { describe, expect, test } from "vitest"
import { compareCell } from "../compare.js"
import { normalizeObservedValue } from "../observe.js"
import { DEFAULT_INTEGER_RANGE, sampleValueRule, valueRuleMembership } from "../rules.js"
import { rule } from "../index.js"
import { BinaryValue } from "../types.js"

const options = {}

describe("binary values (#25)", () => {
  test("different bytes never compare equal", () => {
    const failures = compareCell(Buffer.from([0xff]), Buffer.from([0xfe]), {
      path: "t[row].blob",
      options,
    })
    expect(failures).toHaveLength(1)
  })

  test("identical bytes compare equal", () => {
    expect(
      compareCell(Buffer.from([0xff, 0x00]), Buffer.from([0xff, 0x00]), { path: "p", options }),
    ).toEqual([])
  })

  test("UTF-8 text in a binary column still compares as text", () => {
    expect(compareCell("hello", Buffer.from("hello", "utf-8"), { path: "p", options })).toEqual([])
  })

  test("binary observations are lossless and serialize as { $binary }", () => {
    const observed = normalizeObservedValue(Buffer.from([0xff]))
    expect(observed).toBeInstanceOf(BinaryValue)
    expect(JSON.parse(JSON.stringify(observed))).toEqual({ $binary: "/w==" })
    expect((observed as unknown as BinaryValue).base64).not.toBe(
      (normalizeObservedValue(Buffer.from([0xfe])) as unknown as BinaryValue).base64,
    )
  })

  test("an observed binary value can be reused as the next expectation", () => {
    const observed = normalizeObservedValue(Buffer.from([0xff, 0x00]))
    expect(compareCell(observed, Buffer.from([0xff, 0x00]), { path: "p", options })).toEqual([])
    expect(compareCell(observed, Buffer.from([0xff, 0x01]), { path: "p", options })).toHaveLength(1)
  })

  test("JSON data with a $binary key never equals a binary value", () => {
    expect(
      compareCell({ $binary: "/w==" }, Buffer.from([0xff]), { path: "p", options }),
    ).not.toEqual([])
    expect(
      compareCell(
        normalizeObservedValue(Buffer.from([0xff])),
        { $binary: "/w==" },
        {
          path: "p",
          options,
        },
      ),
    ).not.toEqual([])
  })
})

describe("rule.integer() default range (#26)", () => {
  test.each([-5, 0, DEFAULT_INTEGER_RANGE.max + 1])(
    "membership rejects %s outside the default range",
    (value) => {
      expect(valueRuleMembership(rule.integer(), value, { path: "p" })).toBeDefined()
    },
  )

  test.each([DEFAULT_INTEGER_RANGE.min, DEFAULT_INTEGER_RANGE.max])(
    "membership accepts the bound %s",
    (value) => {
      expect(valueRuleMembership(rule.integer(), value, { path: "p" })).toBeUndefined()
    },
  )

  test("every sampled value is a member", () => {
    for (const marker of [
      rule.integer(),
      rule.integer({ min: -3, max: 3 }),
      rule.integer({ max: 10 }),
    ]) {
      for (let i = 0; i < 200; i++) {
        const sample = sampleValueRule(marker)
        expect(valueRuleMembership(marker, sample, { path: "p" })).toBeUndefined()
      }
    }
  })

  test("explicit bounds still apply in both directions", () => {
    expect(valueRuleMembership(rule.integer({ min: -3 }), -3, { path: "p" })).toBeUndefined()
    expect(valueRuleMembership(rule.integer({ max: 10 }), 11, { path: "p" })).toBeDefined()
  })
})

describe("rule.timestamp() window and second precision (#27)", () => {
  const testWindow = {
    startedAt: new Date(2026, 0, 2, 10, 0, 0, 500),
    endedAt: new Date(2026, 0, 2, 10, 0, 0, 900),
  }

  test.each([
    ["truncated", "2026-01-02 10:00:00"],
    ["rounded up", "2026-01-02 10:00:01"],
  ])("a value written inside the window and %s to seconds passes", (_, stored) => {
    expect(
      valueRuleMembership(rule.timestamp(), stored, { path: "t[row].created_at", testWindow }),
    ).toBeUndefined()
  })

  test.each(["2026-01-02 09:59:59", "2026-01-02 10:00:02"])(
    "a value outside the widened window still fails (%s)",
    (stored) => {
      expect(
        valueRuleMembership(rule.timestamp(), stored, { path: "t[row].created_at", testWindow }),
      ).toBeDefined()
    },
  )
})
