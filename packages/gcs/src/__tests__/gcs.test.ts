import { afterEach, describe, expect, test, vi } from "vitest"
import { Bytes } from "@withseam/core"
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
      gcsStore({ url: "http://gcs.invalid", buckets: ["b"] }).discover("objects", [
        { bucket: "b" },
      ]),
    ).rejects.toThrow(/HTTP 404/)
    expect(requests.some((u) => u.includes("alt=media") && u.includes("generation=7"))).toBe(true)
  })

  test("a bucket outside the store's buckets is refused before any request (ADR 0017)", async () => {
    const requests: string[] = []
    vi.stubGlobal("fetch", async (url: string) => (requests.push(url), new Response("{}")))
    const gcs = gcsStore({ url: "http://gcs.invalid", buckets: ["seam-test"] })
    await expect(gcs.discover("objects", [{ bucket: "production" }])).rejects.toThrow(/not one of/)
    await expect(
      gcs.materialize("objects", {
        bucket: "production",
        name: "a",
        content: new Bytes(new Uint8Array([1])),
      }),
    ).rejects.toThrow(/not one of/)
    expect(requests).toEqual([])
    expect(await gcs.target()).toEqual({
      kind: "external",
      system: "gcs",
      endpoint: "gcs.invalid",
      names: ["seam-test"],
      storage: [{ domain: '["gcs","gcs.invalid","/"]', partition: "seam-test" }],
    })
    expect(() => gcsStore({ url: "http://gcs.invalid", buckets: [] })).toThrow(/at least one/)
  })
})
