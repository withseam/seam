import { afterEach, describe, expect, test, vi } from "vitest"
import { Bytes, createSeam, defineManifest, resource } from "@withseam/core"
import { gcsStore } from "../index.js"

describe("GCS reads", () => {
  afterEach(() => vi.unstubAllGlobals())

  const object = {
    kind: "storage#object",
    bucket: "seam-test",
    name: "o",
    size: "2",
    generation: "7",
    metageneration: "1",
    timeCreated: "2026-01-01T00:00:00Z",
  }

  test("truncated media cannot satisfy an exact byte expectation", async () => {
    vi.stubGlobal("fetch", async (url: string) =>
      url.includes("alt=media")
        ? new Response(new Uint8Array([1]))
        : Response.json({ kind: "storage#objects", items: [object] }),
    )
    const gcs = gcsStore({ url: "http://gcs.invalid", buckets: [object.bucket] })
    const seam = createSeam({ stores: { gcs } })
    const manifest = defineManifest("object contents", (m) =>
      m.entry("object", resource("gcs", "objects"), {
        bucket: object.bucket,
        name: object.name,
        content: new Bytes([1]),
      }),
    )
    await expect(seam.verify(manifest)).rejects.toThrow(/incomplete content/)
  })

  test("a response from another endpoint cannot establish an empty scope", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ status: "ok" }))
    const gcs = gcsStore({ url: "http://gcs.invalid", buckets: [object.bucket] })
    const seam = createSeam({ stores: { gcs } })
    const manifest = defineManifest("empty bucket", (m) =>
      m.absent(resource("gcs", "objects"), { bucket: object.bucket }),
    )
    await expect(seam.verify(manifest)).rejects.toThrow(/incomplete listing/)
  })

  test("content is read at the listed generation; an overwrite in between fails", async () => {
    const requests: string[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        requests.push(url)
        if (url.includes("alt=media")) return new Response("gone", { status: 404 })
        return Response.json({ kind: "storage#objects", items: [{ ...object, bucket: "b" }] })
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
    })
    expect(() => gcsStore({ url: "http://gcs.invalid", buckets: [] })).toThrow(/at least one/)
  })
})
