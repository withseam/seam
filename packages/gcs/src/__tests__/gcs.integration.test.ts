import { beforeEach, describe, expect, test, vi } from "vitest"
import {
  Bytes,
  createSeam,
  defineManifest,
  expr,
  memoryStore,
  resource,
  type Seam,
  type StoreAdapter,
} from "@withseam/core"
import { resourceConformanceSuite } from "@withseam/core/testkit"
import { gcsStore } from "../index.js"

const url = process.env.SEAM_TEST_GCS_URL
if (!url && process.env.SEAM_REQUIRE_INTEGRATION === "1") {
  throw new Error("[test] GCS (SEAM_TEST_GCS_URL) is required but not configured")
}

const users = resource("db", "users")
const objects = resource("gcs", "objects")

const text = (s: string) => new Bytes(Buffer.from(s))

describe.skipIf(!url)("GCS adapter", () => {
  // Built in a hook: a skipped suite's body still runs, and has no URL.
  let gcs: StoreAdapter
  let seam: Seam
  const bucket = "seam-test"
  const api = (path: string, init?: RequestInit) => fetch(`${url}${path}`, init)

  beforeEach(async () => {
    gcs = gcsStore({ url: url!, buckets: [bucket] })
    await api("/storage/v1/b?project=test", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: bucket }),
    })
    const listed = (await (await api(`/storage/v1/b/${bucket}/o`)).json()) as {
      items?: { name: string }[]
    }
    for (const item of listed.items ?? []) {
      await api(`/storage/v1/b/${bucket}/o/${encodeURIComponent(item.name)}`, { method: "DELETE" })
    }
    seam = createSeam({
      stores: { gcs, db: memoryStore({ users: { key: ["id"], generated: ["id"] } }) },
    })
  })

  resourceConformanceSuite(
    "GCS objects",
    {
      store: () => gcs,
      resource: "objects",
      where: { bucket },
      fixture: {
        bucket,
        name: "conformance/sample",
        content: text("expected"),
        contentType: "text/plain",
      },
      changed: { content: text("changed") },
      extra: { name: "conformance/extra" },
      async insert(values) {
        const result = await api(
          `/upload/storage/v1/b/${bucket}/o?uploadType=media&name=${encodeURIComponent(String(values.name))}`,
          {
            method: "POST",
            headers: { "content-type": String(values.contentType) },
            body: (values.content as Bytes).toUint8Array() as Uint8Array<ArrayBuffer>,
          },
        )
        expect(result.ok).toBe(true)
      },
    },
    { describe, test },
  )

  const uploaded = defineManifest("uploaded", (s) => {
    const user = s.entry("user", users, { id: expr.generated(), name: "alice" })
    s.entry("avatar", objects, {
      bucket,
      name: "avatars/alice.png",
      content: new Bytes([0x89, 0x50, 0x4e, 0x47, 0xff]),
      contentType: "image/png",
      metadata: expr.object({ owner: expr.ref(user, "name") }),
    })
    s.complete(objects, { bucket })
  })

  test("setup and verification round-trip bytes, content type and metadata", async () => {
    const fixture = await seam.setup(uploaded)
    expect(fixture.entries.avatar!.location).toEqual({ bucket, name: "avatars/alice.png" })
    expect(fixture.entries.avatar!.fields.size!.value).toBe(5n)
    expect((await seam.verify(uploaded)).failures).toEqual([])
  })

  test("setup refuses to overwrite a same-key application object", async () => {
    const name = "avatars/alice.png"
    const path = `/storage/v1/b/${bucket}/o/${encodeURIComponent(name)}`
    const inserted = await api(
      `/upload/storage/v1/b/${bucket}/o?uploadType=media&name=${encodeURIComponent(name)}`,
      { method: "POST", headers: { "content-type": "text/plain" }, body: "existing" },
    )
    expect(inserted.ok).toBe(true)
    await expect(seam.setup(uploaded)).rejects.toMatchObject({
      name: "SetupError",
      cause: { message: expect.stringMatching(/HTTP 412/) },
    })
    expect(await (await api(`${path}?alt=media`)).text()).toBe("existing")
    expect((await (await api(path)).json()).contentType).toBe("text/plain")
  })

  test("cannot combine listed metadata with replacement bytes during discovery", async () => {
    const name = "avatars/alice.png"
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0xfe])
    await seam.setup(uploaded)
    const impossible = defineManifest("replacement with old metadata", (m) =>
      m.entry("object", objects, {
        bucket,
        name,
        content: new Bytes(bytes),
        metadata: { owner: "alice" },
      }),
    )
    const directFetch = globalThis.fetch
    let replaced = false
    vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
      if (!replaced && new URL(input).searchParams.get("alt") === "media") {
        replaced = true
        const response = await directFetch(
          `${url}/upload/storage/v1/b/${bucket}/o?uploadType=media&name=${encodeURIComponent(name)}`,
          { method: "POST", headers: { "content-type": "image/png" }, body: bytes },
        )
        expect(response.ok).toBe(true)
      }
      return directFetch(input, init)
    })
    try {
      await expect(seam.verify(impossible)).rejects.toThrow(/object revision changed|HTTP 412/)
      expect(replaced).toBe(true)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  test("one different byte, a changed content type or an extra object fails", async () => {
    await seam.setup(uploaded)
    await api(
      `/upload/storage/v1/b/${bucket}/o?uploadType=media&name=${encodeURIComponent("avatars/alice.png")}`,
      {
        method: "POST",
        headers: { "content-type": "image/png" },
        body: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0xfe]),
      },
    )
    expect((await seam.verify(uploaded)).failures.map((f) => f.path)).toContain("avatar.content")
    await api(`/upload/storage/v1/b/${bucket}/o?uploadType=media&name=extra.txt`, {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: "x",
    })
    expect((await seam.verify(uploaded)).failures.map((f) => f.kind)).toContain("unexpected")
  })

  test("every page is read: an object beyond the first page breaks the complete scope", async () => {
    const paged = gcsStore({ url: url!, buckets: [bucket], pageSize: 2 })
    const pagedSeam = createSeam({
      stores: { gcs: paged, db: memoryStore({ users: { key: ["id"], generated: ["id"] } }) },
    })
    await pagedSeam.setup(uploaded)
    for (const name of ["x1", "x2", "x3", "x4"]) {
      await api(`/upload/storage/v1/b/${bucket}/o?uploadType=media&name=${name}`, {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: name,
      })
    }
    expect(await paged.discover("objects", [{ bucket }])).toHaveLength(5)
    expect(
      (await pagedSeam.verify(uploaded)).failures.filter((f) => f.kind === "unexpected"),
    ).not.toEqual([])
  })

  test("an object entry without a bucket is refused, never scanned silently", async () => {
    const manifest = defineManifest("s", (s) =>
      s.entry("o", objects, { name: "x", content: text("x") }),
    )
    await expect(seam.verify(manifest)).rejects.toThrow(
      /discovery requires a concrete value for bucket/,
    )
  })
})
