/**
 * JSON numbers are read exactly or refused (@withseam/sql parseJson), whatever
 * their spelling: a rounded double can print the same digits.
 */

import { describe, expect, test } from "vitest"
import { parseJson } from "../values.js"

describe("JSON numbers", () => {
  test.each([
    "1000000000000000100",
    "1000000000000000100.0",
    "1.0000000000000001e18",
    "9007199254740993",
    "1e300",
    "0.10000000000000001",
  ])("%s cannot be read without loss", (numeral) => {
    expect(() => parseJson(`{"n": ${numeral}}`, "doc")).toThrow(/cannot be read without loss/)
  })
  test.each([
    ["100.0", 100],
    ["1e3", 1000],
    ["2.5", 2.5],
    ["9007199254740992", 9007199254740992],
    ["0.1", 0.1],
    ["-0", 0],
  ])("%s reads as %s", (numeral, expected) => {
    expect(parseJson(`{"n": ${numeral}}`, "doc")).toEqual({ n: expected })
  })
})

describe("JSON member names", () => {
  test("an object that repeats a member name is refused, at any depth and spelling", () => {
    expect(() => parseJson('{"a":1,"a":2}', "doc")).toThrow(/repeats a member name/)
    expect(() => parseJson('[{"a":{"b":1,"b":2}}]', "doc")).toThrow(/repeats a member name/)
    expect(() => parseJson('{"a\\"":1,"a\\u0022":2}', "doc")).toThrow(/repeats a member name/)
  })

  test("malformed JSON is refused as malformed, without scanning past its end", () => {
    for (const text of ['{"a', '{"a\\', '{"a": 1, "b']) {
      expect(() => parseJson(text, "doc")).toThrow(SyntaxError)
    }
  })

  test("equal names in different objects, and strings equal to names, are fine", () => {
    expect(parseJson('{"a":{"a":1},"b":["a","a"],"c":"a\\\\"}', "doc")).toEqual({
      a: { a: 1 },
      b: ["a", "a"],
      c: "a\\",
    })
    expect(parseJson('[{"a":1},{"a":2}]', "doc")).toEqual([{ a: 1 }, { a: 2 }])
  })
})
