import { expect, test } from "vitest"
import { copyRuntimeRecord } from "../runtime-protocol.js"

test("runtime state is copied losslessly across the JSON boundary", () => {
  const original = Object.fromEntries([
    ["__proto__", { ok: true }],
    ["list", [0, null, "x"]],
  ])
  const result = copyRuntimeRecord(original)
  expect(JSON.parse(JSON.stringify(result))).toEqual(original)
  expect(Object.getPrototypeOf(result)).toBe(Object.prototype)
  expect(result.list).not.toBe(original.list)
})

test.each([
  ["dates", new Date()],
  ["maps", new Map()],
  ["undefined", undefined],
  ["NaN", NaN],
  ["infinity", Infinity],
  ["negative zero", -0],
  ["bigints", 1n],
  ["sparse arrays", [, "sparse"]],
])("runtime rejects %s", (_name, value) => {
  expect(() => copyRuntimeRecord({ value })).toThrow(/JSON/)
})

test("cycles and hidden object fields are refused", () => {
  const cyclic: { self?: unknown } = {}
  cyclic.self = cyclic
  expect(() => copyRuntimeRecord(cyclic)).toThrow(/cycles/)
  expect(() => copyRuntimeRecord(Object.defineProperty({}, "hidden", { value: 1 }))).toThrow(
    /enumerable/,
  )
  const accessor = {
    get value() {
      throw new Error("getter should never be called")
    },
  }
  expect(() => copyRuntimeRecord(accessor)).toThrow(/enumerable data properties/)
})
