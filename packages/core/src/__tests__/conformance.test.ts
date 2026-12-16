import { describe, expect, test } from "vitest"
import { memoryStore } from "../index.js"
import {
  conformanceSuite,
  memoryHarness,
  resourceConformanceSuite,
  type TestApi,
} from "../testkit/index.js"

conformanceSuite("memory store", memoryHarness(), { describe, test }, { cases: 200 })

function resourceCases(db: ReturnType<typeof memoryStore>) {
  const tests = new Map<string, () => Promise<void>>()
  const runner: TestApi = {
    describe: (_, body) => body(),
    test: (name, body) => tests.set(name, body),
  }
  resourceConformanceSuite(
    "broken store",
    {
      store: () => db,
      resource: "rows",
      where: { group: "scope" },
      fixture: { group: "scope", label: "expected" },
      changed: { label: "changed" },
      extra: { label: "extra" },
      async insert(values) {
        db.insert("rows", values)
      },
    },
    runner,
  )
  return tests
}

test("the resource kit catches an adapter that hides records", async () => {
  const db = memoryStore({ rows: { key: ["id"], generated: ["id"] } })
  const tests = resourceCases({
    ...db,
    async discover() {
      return []
    },
  })
  const absence = tests.get("an absence fails after a matching resource is inserted")
  expect(absence).toBeDefined()
  await expect(absence!()).rejects.toThrow("an existing resource did not violate the absence")
  expect(db.all("rows")).toHaveLength(1)
})

test("the resource kit detects a generated value that contradicts adapter metadata", async () => {
  const db = memoryStore({
    rows: {
      key: ["id"],
      generated: ["id"],
      fields: {
        id: { type: "string", nullable: false },
        group: { type: "string", nullable: false },
        label: { type: "string", nullable: false },
      },
    },
  })
  const check = resourceCases(db).get("setup and application verification agree")
  expect(check).toBeDefined()
  await expect(check!()).rejects.toThrow(
    "the observation of id is number, but the adapter declared string",
  )
})
