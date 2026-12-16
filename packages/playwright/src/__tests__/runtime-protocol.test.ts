import { expect, test } from "vitest"
import { copyRuntimeRecord, encodeRuntimeRecord } from "../runtime-protocol.js"

test("runtime state is copied losslessly across the JSON boundary", () => {
  const original = Object.fromEntries([
    ["__proto__", { ok: true }],
    ["list", [0, null, "x"]],
  ])
  const result = copyRuntimeRecord(original)
  expect(JSON.parse(encodeRuntimeRecord(original))).toEqual(original)
  expect(Object.getPrototypeOf(result)).toBe(Object.prototype)
  expect(result.list).not.toBe(original.list)
})

test("wire encoding ignores inherited serializers on objects and arrays", () => {
  const original = { list: [{ status: "draft" }], own: { toJSON: "literal data" } }
  const objectSerializer = Object.getOwnPropertyDescriptor(Object.prototype, "toJSON")
  const arraySerializer = Object.getOwnPropertyDescriptor(Array.prototype, "toJSON")
  let payload: string
  try {
    Object.defineProperty(Object.prototype, "toJSON", {
      value: () => "replacement object",
      configurable: true,
    })
    Object.defineProperty(Array.prototype, "toJSON", {
      value: () => ["replacement array"],
      configurable: true,
    })
    payload = encodeRuntimeRecord(original)
  } finally {
    if (objectSerializer) Object.defineProperty(Object.prototype, "toJSON", objectSerializer)
    else Reflect.deleteProperty(Object.prototype, "toJSON")
    if (arraySerializer) Object.defineProperty(Array.prototype, "toJSON", arraySerializer)
    else Reflect.deleteProperty(Array.prototype, "toJSON")
  }
  expect(JSON.parse(payload)).toEqual(original)
  expect(Object.getPrototypeOf(original.list)).toBe(Array.prototype)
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
