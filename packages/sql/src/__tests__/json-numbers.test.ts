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
