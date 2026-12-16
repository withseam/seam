import { afterEach, describe, expect, test, vi } from "vitest"
import { createSeam, defineManifest, resource } from "@withseam/core"
import { firebaseAuthStore } from "../auth.js"

describe("Firebase Auth listing", () => {
  afterEach(() => vi.unstubAllGlobals())

  test.each([0, -1, 2.5, NaN, Infinity, 501])(
    "rejects an unsafe listing cap (%s)",
    (listingCap) => {
      expect(() =>
        firebaseAuthStore({ url: "http://emulator.invalid", projectId: "p", listingCap }),
      ).toThrow(/listingCap must be an integer from 1 to 500/)
    },
  )

  test("a capped production response cannot establish absence", async () => {
    const userInfo = Array.from({ length: 500 }, (_, i) => ({
      localId: `user-${i}`,
      createdAt: "0",
    }))
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ userInfo, recordsCount: "500" })),
    )
    const auth = firebaseAuthStore({ url: "http://emulator.invalid", projectId: "p" })
    const seam = createSeam({ stores: { auth }, targets: [{ names: "projects/p" }] })
    const manifest = defineManifest("absent user", (m) =>
      m.absent(resource("auth", "users"), { uid: "user-500" }),
    )
    await expect(seam.verify(manifest)).rejects.toThrow(/listing may be truncated/)
  })

  test("an incomplete user listing is refused, never used", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              recordsCount: "3",
              userInfo: [
                { localId: "a", createdAt: "0" },
                { localId: "b", createdAt: "0" },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
      ),
    )
    const auth = firebaseAuthStore({ url: "http://emulator.invalid", projectId: "p" })
    await expect(auth.discover("users", [{}])).rejects.toThrow(/returned 2 of 3 users/)
  })
})
