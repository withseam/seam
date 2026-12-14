import { afterEach, describe, expect, test, vi } from "vitest"
import { gcsStore } from "../index.js"

describe("GCS reads", () => {
  afterEach(() => vi.unstubAllGlobals())

  test("content is read at the listed generation; an overwrite in between fails", async () => {
    const requests: string[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        requests.push(url)
        if (url.includes("alt=media")) return new Response("gone", { status: 404 })
        return Response.json({
          items: [
            {
              bucket: "b",
              name: "o",
              size: "1",
              generation: "7",
              timeCreated: "2026-01-01T00:00:00Z",
            },
          ],
        })
      }),
    )
    await expect(
      gcsStore({ url: "http://gcs.invalid" }).discover("objects", [{ bucket: "b" }]),
    ).rejects.toThrow(/HTTP 404/)
    expect(requests.some((u) => u.includes("alt=media") && u.includes("generation=7"))).toBe(true)
  })
})
