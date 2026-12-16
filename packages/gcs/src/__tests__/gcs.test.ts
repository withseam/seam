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

  test("metadata changed during a media response without a metageneration header is refused", async () => {
    const requests: URL[] = []
    vi.stubGlobal("fetch", async (url: string) => {
      const request = new URL(url)
      requests.push(request)
      if (request.searchParams.get("alt") === "media") {
        return new Response(Uint8Array.of(1, 2), { headers: { "x-goog-generation": "7" } })
      }
      if (request.pathname.endsWith("/o/o")) {
        return Response.json({ ...object, metageneration: "2", metadata: { state: "new" } })
      }
      return Response.json({
        kind: "storage#objects",
        items: [{ ...object, metadata: { state: "old" } }],
      })
    })
    const gcs = gcsStore({ url: "http://gcs.invalid", buckets: [object.bucket] })
    const seam = createSeam({ stores: { gcs } })
    const manifest = defineManifest("object with old metadata", (m) =>
      m.entry("object", resource("gcs", "objects"), {
        bucket: object.bucket,
        name: object.name,
        content: new Bytes([1, 2]),
        metadata: { state: "old" },
      }),
    )
    await expect(seam.verify(manifest)).rejects.toThrow(/object revision changed/)
    expect(
      requests.map(
        ({ pathname, searchParams }) => searchParams.get("alt") ?? pathname.split("/").at(-1),
      ),
    ).toEqual(["o", "media", "o"])
  })

  test.each([
    ["deleted", 404],
    ["overwritten with a retained old revision", 412],
  ])("refuses evidence when the listed object is %s", async (_change, status) => {
    const downloads: URLSearchParams[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const query = new URL(url).searchParams
        if (query.get("alt") !== "media") {
          return Response.json({ kind: "storage#objects", items: [object] })
        }
        downloads.push(query)
        if (status === 404) return new Response("gone", { status })
        // The list observed generation 7. Generation 8 is live by the time
        // we read the media, but bucket versioning keeps 7 readable by id.
        const generation = query.get("generation") ?? "8"
        if (query.get("ifGenerationMatch") !== generation) {
          return new Response("live generation changed", { status: 412 })
        }
        return new Response(Uint8Array.from(generation === "7" ? [1, 2] : [3, 4]))
      }),
    )
    const gcs = gcsStore({ url: "http://gcs.invalid", buckets: [object.bucket] })
    const seam = createSeam({ stores: { gcs } })
    const manifest = defineManifest("current object contents", (m) =>
      m.entry("object", resource("gcs", "objects"), {
        bucket: object.bucket,
        name: object.name,
        content: new Bytes([1, 2]),
      }),
    )
    await expect(seam.verify(manifest)).rejects.toThrow(`HTTP ${status}`)
    expect(downloads).toHaveLength(1)
    expect(downloads[0]!.get("ifGenerationMatch")).toBe("7")
    expect(downloads[0]!.get("ifMetagenerationMatch")).toBe("1")
    expect(downloads[0]!.has("generation")).toBe(false)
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
