/**
 * Read fidelity of @withseam/gcs: the content read is the content stored, and every
 * page of a listing is read.
 */

import { gzipSync } from "node:zlib"
import { beforeEach, describe, expect, test } from "vitest"
import { Bytes, createSeam, defineManifest, resource } from "@withseam/core"
import { gcsStore } from "../index.js"

const url = process.env.SEAM_TEST_GCS_URL
if (!url && process.env.SEAM_REQUIRE_INTEGRATION === "1") {
  throw new Error("[test] GCS (SEAM_TEST_GCS_URL) is required but not configured")
}

describe.skipIf(!url)("GCS adapter read fidelity", () => {
  const bucket = "seam-audit-test"
  const api = (path: string, init?: RequestInit) => fetch(`${url}${path}`, init)

  beforeEach(async () => {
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
  })

  test("an object stored with Content-Encoding is refused, never read as other bytes", async () => {
    const plain = Buffer.from("hello hello hello hello")
    const gz = gzipSync(plain)
    // The application uploads gzip bytes and marks them contentEncoding: gzip.
    const boundary = "seam-audit"
    const body = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\ncontent-type: application/json\r\n\r\n${JSON.stringify({
          name: "a.txt",
          contentType: "text/plain",
          contentEncoding: "gzip",
        })}\r\n--${boundary}\r\ncontent-type: text/plain\r\n\r\n`,
      ),
      gz,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ])
    const uploaded = await api(`/upload/storage/v1/b/${bucket}/o?uploadType=multipart`, {
      method: "POST",
      headers: { "content-type": `multipart/related; boundary=${boundary}` },
      body,
    })
    expect(uploaded.ok).toBe(true)
    const meta = (await (await api(`/storage/v1/b/${bucket}/o/a.txt`)).json()) as {
      size: string
      contentEncoding?: string
    }
    expect(meta.contentEncoding).toBe("gzip")
    expect(Number(meta.size)).toBe(gz.length)

    // A download is transcoded (fetch gunzips it), so the bytes read are not
    // the bytes stored: such an object is refused, never compared.
    const gcs = gcsStore({ url: url!, buckets: [bucket] })
    await expect(gcs.discover("objects", [{ bucket, name: "a.txt" }])).rejects.toThrow(
      /Content-Encoding "gzip"/,
    )
    const seam = createSeam({ stores: { gcs } })
    const m = defineManifest("plain", (s) =>
      s.entry("o", resource("gcs", "objects"), {
        bucket,
        name: "a.txt",
        content: new Bytes(plain),
      }),
    )
    await expect(seam.verify(m)).rejects.toThrow(/Content-Encoding/)
  })

  test("guard: listing reads every page with a small page size and a name prefix", async () => {
    const gcs = gcsStore({ url: url!, buckets: [bucket], pageSize: 2 })
    for (let i = 0; i < 7; i++) {
      await api(`/upload/storage/v1/b/${bucket}/o?uploadType=media&name=p/${i}`, {
        method: "POST",
        headers: { "content-type": "application/octet-stream" },
        body: new Uint8Array([i]),
      })
    }
    expect(await gcs.discover("objects", [{ bucket, name: "p/" }])).toHaveLength(7)
    expect(await gcs.discover("objects", [{ bucket }])).toHaveLength(7)
  })
})
