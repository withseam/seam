import { expect, test, vi } from "vitest"
import { createSeam, defineManifest, memoryStore, resource } from "../index.js"

test("rejects a manifest from another Core module before ranking absence evidence", async () => {
  vi.resetModules()
  const duplicate = await import("../index.js")
  const store = memoryStore({ items: { key: ["id"] } })
  store.insert("items", { id: 1 })
  const seam = createSeam({ stores: { db: store } })

  const manifest = defineManifest("locally issued", (m) =>
    m.absent(resource("db", "items"), { id: 1 }),
  )
  const foreign = duplicate.defineManifest("issued by another copy", (m) =>
    m.absent(duplicate.resource("db", "items"), { id: 1 }),
  )
  expect((await seam.verify(manifest)).passed).toBe(false)
  await expect(seam.verify(foreign)).rejects.toThrow(/same copy of @withseam\/core/)
  await expect(seam.setup(foreign)).rejects.toThrow(/same copy of @withseam\/core/)
})
