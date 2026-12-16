import assert from "node:assert/strict"
import { Bytes, createSeam, defineManifest, defineStore } from "@withseam/core"
import { s3Schema, s3Store } from "@withseam/s3"

const bucket = "seam-test"
const storage = s3Store({
  endpoint: "http://127.0.0.1:9000",
  region: "us-east-1",
  buckets: [bucket],
  forcePathStyle: true,
  credentials: { accessKeyId: "seam-rustfs-test", secretAccessKey: "seam-rustfs-test-secret" },
})
const seam = createSeam({ stores: { storage } })
const { objects } = defineStore("storage", s3Schema)
const uploaded = defineManifest("uploaded", (m) => {
  m.entry("receipt", objects, {
    bucket,
    key: `receipts/${crypto.randomUUID()}.txt`,
    contentType: "text/plain",
    content: new Bytes(new TextEncoder().encode("Payment received")),
  })
})

try {
  await seam.setup(uploaded)
  const verified = await seam.verify(uploaded)
  assert.ok(verified.passed, JSON.stringify(verified.failures))
} finally {
  storage.close()
}
