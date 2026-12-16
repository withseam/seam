import { expect, test } from "vitest"
import { Bytes, Instant } from "@withseam/core"
import { redisStore } from "../index.js"

test("reports the endpoint and namespace without exposing connection credentials", async () => {
  const store = redisStore({ url: "rediss://user:fixture-pass@localhost/1", namespace: "app-test" })
  expect(await store.target()).toEqual({
    kind: "external",
    system: "redis",
    endpoint: "localhost:6379",
    names: ["app-test"],
    storage: [{ domain: '["redis","localhost","6379","1"]', partition: "app-test" }],
  })
  store.close()
})

test("rejects ambiguous namespaces and invalid connection URLs", () => {
  const url = "redis://127.0.0.1:1"
  for (const namespace of ["", "a:b", "a test"]) {
    expect(() => redisStore({ url, namespace })).toThrow(/namespace/)
  }
  for (const invalid of ["https://localhost", "redis://localhost/not-a-db", `${url}/1?db=0`]) {
    expect(() => redisStore({ url: invalid, namespace: "app-test" })).toThrow(/connection requires/)
  }
})

test("invalid keys and inexact expiry cannot make it to the store", async () => {
  const store = redisStore({ url: "redis://127.0.0.1:1", namespace: "app-test" })
  const value = new Bytes([1])
  await expect(store.discover("strings", [])).rejects.toThrow(/requires a key filter/)
  await expect(store.discover("strings", [{}])).rejects.toThrow(/Unicode key/)
  await expect(store.materialize("strings", { key: "\ud800", value })).rejects.toThrow(
    /Unicode key/,
  )
  await expect(
    store.materialize("strings", {
      key: "key",
      value,
      expiresAt: Instant.fromEpochNanoseconds(1n),
    }),
  ).rejects.toThrow(/exact int64 millisecond/)
  store.close()
})
