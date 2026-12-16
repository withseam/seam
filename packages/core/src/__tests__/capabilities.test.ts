import { describe, expect, test, vi } from "vitest"
import {
  createSeam,
  defineManifest,
  memoryStore,
  resource,
  rule,
  type ResourceCapabilities,
} from "../index.js"

const rows = resource("db", "rows")

function adapter(capabilities: ResourceCapabilities) {
  const memory = memoryStore({ rows: { key: ["partition", "id"] } })
  return {
    ...memory,
    resources: { rows: { ...memory.resources.rows!, capabilities } },
    materialize: vi.fn(memory.materialize),
    discover: vi.fn(memory.discover),
  }
}

describe("resource capabilities", () => {
  test("a sparse partition declaration is refused", async () => {
    const store = adapter({ setup: true, discover: { partition: new Array<string>(1) } })
    const seam = createSeam({ stores: { db: store } })
    const state = defineManifest("absent", (m) => m.absent(rows, {}))
    await expect(seam.verify(state)).rejects.toThrow(/invalid resource capabilities/)
    expect(store.discover).not.toHaveBeenCalled()
  })

  test("a read-only resource is verified but cannot be written by setup", async () => {
    const store = adapter({ setup: false, discover: "all" })
    const seam = createSeam({ stores: { db: store } })
    const state = defineManifest("read-only", (m) => m.entry("r", rows, { partition: "a", id: 1 }))
    store.insert("rows", { partition: "a", id: 1 })
    await expect(seam.verify(state)).resolves.toMatchObject({ passed: true })
    await expect(seam.setup(state)).rejects.toThrow(/does not support setup/)
    expect(store.materialize).not.toHaveBeenCalled()
  })

  test("an unavailable read cannot satisfy absence or allow fixture writes", async () => {
    const store = adapter({ setup: true, discover: false })
    const seam = createSeam({ stores: { db: store } })
    const absent = defineManifest("absent", (m) => m.absent(rows, { partition: "a" }))
    const state = absent.extend("fixture", (m) => m.entry("r", rows, { partition: "b", id: 1 }))
    await expect(seam.verify(absent)).rejects.toThrow(/does not support discovery/)
    await expect(seam.setup(state)).rejects.toThrow(/does not support discovery/)
    expect(store.materialize).not.toHaveBeenCalled()
    expect(store.discover).not.toHaveBeenCalled()
  })

  test("a partitionless scope is rejected before any fixture write", async () => {
    const store = adapter({ setup: true, discover: { partition: ["partition"] } })
    const seam = createSeam({ stores: { db: store } })
    const state = defineManifest("fixture", (m) => {
      m.entry("r", rows, { partition: "a", id: 1 })
      m.complete(rows, { id: 1 })
    })
    await expect(seam.setup(state)).rejects.toThrow(/requires a concrete value for partition/)
    await expect(seam.verify(state)).rejects.toThrow(/requires a concrete value for partition/)
    expect(store.materialize).not.toHaveBeenCalled()
    expect(store.discover).not.toHaveBeenCalled()
  })

  test("a partitioned fixture can be read at its pin, with a separate scope filter", async () => {
    const store = adapter({ setup: true, discover: { partition: ["partition"] } })
    const seam = createSeam({ stores: { db: store } })
    const state = defineManifest("fixture", (m) => {
      m.entry("r", rows, { partition: rule.oneOf(["a"]), id: 1 })
      m.absent(rows, { partition: "b" })
    })
    const before = await seam.setup(state)
    expect(store.discover).toHaveBeenCalledWith("rows", [
      { partition: "a", id: 1 },
      { partition: "b" },
    ])
    await expect(seam.verify(state, { before })).resolves.toMatchObject({ passed: true })
    await expect(seam.verify(state)).rejects.toThrow(/requires a concrete value for partition/)
    store.insert("rows", { partition: "b", id: 1 })
    await expect(seam.verify(state, { before })).resolves.toMatchObject({ passed: false })
  })
})
