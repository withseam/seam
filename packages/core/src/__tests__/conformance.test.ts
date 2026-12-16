import { describe, expect, test } from "vitest"
import { memoryStore } from "../index.js"
import {
  conformanceSuite,
  memoryHarness,
  resourceConformanceSuite,
  type TestApi,
} from "../testkit/index.js"

conformanceSuite("memory store", memoryHarness(), { describe, test }, { cases: 200 })

test("the resource kit catches an adapter that hides records", async () => {
  const db = memoryStore({ rows: { key: ["id"], generated: ["id"] } })
  const broken = {
    ...db,
    async discover() {
      return []
    },
  }
  const tests = new Map<string, () => Promise<void>>()
  const runner: TestApi = {
    describe: (_, body) => body(),
    test: (name, body) => tests.set(name, body),
  }
  resourceConformanceSuite(
    "broken store",
    {
      store: () => broken,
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
  const absence = tests.get("an absence fails after a matching resource is inserted")
  expect(absence).toBeDefined()
  await expect(absence!()).rejects.toThrow("an existing resource did not violate the absence")
  expect(db.all("rows")).toHaveLength(1)
})
