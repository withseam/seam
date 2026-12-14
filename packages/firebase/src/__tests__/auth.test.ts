import { afterEach, describe, expect, test, vi } from "vitest"
import { firebaseAuthStore } from "../auth.js"

describe("Firebase Auth listing", () => {
  afterEach(() => vi.unstubAllGlobals())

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
