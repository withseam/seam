import { afterEach, describe, expect, test, vi } from "vitest"
import { createSeam, defineManifest, resource } from "@withseam/core"
import { firebaseAuthStore, firestoreStore } from "../index.js"

describe("project and database ids", () => {
  test("an id that would change the request path is refused (ADR 0017)", () => {
    const projectId = "demo-test/../../projects/prod"
    expect(() => firestoreStore({ url: "http://x", projectId, collections: ["a"] })).toThrow(
      /not a valid id/,
    )
    expect(() => firebaseAuthStore({ url: "http://x", projectId })).toThrow(/not a valid id/)
    expect(() =>
      firestoreStore({
        url: "http://x",
        projectId: "demo-test",
        database: "../x",
        collections: ["a"],
      }),
    ).toThrow(/not a valid id/)
  })

  test("the names the guard sees are the paths the requests use", async () => {
    const docs = firestoreStore({ url: "http://x", projectId: "demo-test", collections: ["a"] })
    expect(await docs.target()).toMatchObject({ names: ["projects/demo-test/databases/(default)"] })
    const auth = firebaseAuthStore({ url: "http://x", projectId: "demo-test" })
    expect(await auth.target()).toMatchObject({ names: ["projects/demo-test"] })
  })
})

describe("Firestore resource paths", () => {
  const options = { url: "http://emulator.invalid", projectId: "seam-test" }
  const root = "projects/seam-test/databases/(default)/documents"
  afterEach(() => vi.unstubAllGlobals())

  test("verification refuses a malformed path before it can read another collection", async () => {
    const collection = "archive/../profiles"
    const request = vi.fn(async (url: string) => {
      expect(new Request(url).url).toBe(`${options.url}/v1/${root}/profiles/kim`)
      return Response.json({ name: `${root}/profiles/kim` })
    })
    vi.stubGlobal("fetch", request)
    const manifest = defineManifest("profile", (m) =>
      m.entry("kim", resource("db", collection), { id: "kim" }),
    )
    await expect(async () => {
      const db = firestoreStore({ ...options, collections: [collection] })
      return createSeam({ stores: { db } }).verify(manifest)
    }).rejects.toThrow(/invalid collection path/)
    expect(request).not.toHaveBeenCalled()
  })

  test.each(["", "/profiles", "profiles/", "profiles/kim", "profiles//notes", "__reserved__"])(
    "rejects an invalid collection path (%j)",
    (collection) => {
      expect(() => firestoreStore({ ...options, collections: [collection] })).toThrow(
        /invalid collection path/,
      )
    },
  )

  test.each(["", ".", "..", "nested/id", "__reserved__"])(
    "rejects a document id that does not identify one document (%j)",
    async (id) => {
      const request = vi.fn()
      vi.stubGlobal("fetch", request)
      const db = firestoreStore({ ...options, collections: ["profiles"] })
      await expect(db.discover("profiles", [{ id }])).rejects.toThrow(/invalid document id/)
      await expect(db.materialize("profiles", { id })).rejects.toThrow(/invalid document id/)
      expect(request).not.toHaveBeenCalled()
    },
  )

  test.each(["会議 5.1%", "__id123__"])(
    "reads a valid document id (%j) in a subcollection",
    async (id) => {
      const collection = "work space/team/記録"
      const request = vi.fn(async () => Response.json({ name: `${root}/${collection}/${id}` }))
      vi.stubGlobal("fetch", request)
      const db = firestoreStore({ ...options, collections: [collection] })
      await expect(db.discover(collection, [{ id }])).resolves.toEqual([{ id }])
      expect(request).toHaveBeenCalledWith(
        `${options.url}/v1/${root}/work%20space/team/%E8%A8%98%E9%8C%B2/${encodeURIComponent(id)}`,
        expect.any(Object),
      )
    },
  )
})
