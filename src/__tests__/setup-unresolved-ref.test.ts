import { beforeEach, describe, expect, test } from "vitest"
import { defineManifest, registerStore, rule, setupManifest } from "../index.js"
import type { ManifestEntry, StoreAdapter } from "../index.js"

const inserted: Array<{ key: string; columns: Record<string, unknown> }> = []

const store: StoreAdapter = {
  kind: "unresolved-ref-memstore",
  async insert(entry: ManifestEntry, resolvedColumns: Record<string, unknown>) {
    inserted.push({ key: entry.key, columns: resolvedColumns })
    // A store value that merely looks like a marker is data (#24).
    if (entry.key === "shaped") return { meta: { kind: "generated_token", options: {} } }
    // Otherwise no store-assigned values: a rule.autoIncrement() stays unknown.
    return {}
  },
  async verify() {
    return { failures: [], verified: 0 }
  },
}
registerStore(store)

describe("setupManifest never drops an unresolvable ref() (#29)", () => {
  beforeEach(() => {
    inserted.length = 0
  })

  test("a ref to a column the target entry does not declare throws", async () => {
    const manifest = defineManifest((m) =>
      m
        .resource("a", "unresolved-ref-memstore", "objects", { path: "x" })
        .resource("b", "unresolved-ref-memstore", "objects", ({ ref }) => ({
          a_missing: ref("a", "missing"),
        })),
    )

    await expect(setupManifest(manifest)).rejects.toThrow(
      /unresolved ref\("a", "missing"\) at "b\.a_missing"/,
    )
  })

  test("a nested ref inside JSON throws with its path", async () => {
    const manifest = defineManifest((m) =>
      m
        .resource("a", "unresolved-ref-memstore", "objects", { path: "x" })
        .resource("b", "unresolved-ref-memstore", "objects", ({ ref }) => ({
          payload: { links: [{ target: ref("a", "missing") }] },
        })),
    )

    await expect(setupManifest(manifest)).rejects.toThrow(
      /unresolved ref\("a", "missing"\) at "b\.payload\.links\[0\]\.target"/,
    )
  })

  test("a ref to a store-assigned value the store did not return throws", async () => {
    const manifest = defineManifest((m) =>
      m
        .resource("a", "unresolved-ref-memstore", "objects", { id: rule.autoIncrement() })
        .resource("b", "unresolved-ref-memstore", "objects", ({ ref }) => ({
          a_id: ref("a", "id"),
        })),
    )

    await expect(setupManifest(manifest)).rejects.toThrow(/unresolved ref\("a", "id"\)/)
  })

  test("a resolvable ref is inserted, top-level and nested", async () => {
    const manifest = defineManifest((m) =>
      m
        .resource("a", "unresolved-ref-memstore", "objects", { path: "x" })
        .resource("b", "unresolved-ref-memstore", "objects", ({ ref }) => ({
          a_path: ref("a", "path"),
          payload: { target: ref("a", "path") },
        })),
    )

    await setupManifest(manifest)

    expect(inserted.find((row) => row.key === "b")?.columns).toEqual({
      a_path: "x",
      payload: { target: "x" },
    })
  })

  test("a marker-shaped value returned by a store resolves through ref() as data", async () => {
    const manifest = defineManifest((m) =>
      m
        .resource("shaped", "unresolved-ref-memstore", "objects", {
          path: "x",
          // Store-assigned: the store returns a marker-shaped object for it.
          meta: rule.autoIncrement(),
        })
        .resource("b", "unresolved-ref-memstore", "objects", ({ ref }) => ({
          copied: ref("shaped", "meta"),
        })),
    )

    await setupManifest(manifest)

    expect(inserted.find((row) => row.key === "b")?.columns).toEqual({
      copied: { kind: "generated_token", options: {} },
    })
  })
})
