import { createRequire } from "node:module"
import { Bytes, createSeam, defineManifest, defineStore, expr } from "@withseam/core"
import { s3Schema, s3Store } from "@withseam/s3"

export async function main() {
  const endpoint = process.env.SEAM_TEST_S3_URL
  if (!endpoint) {
    if (process.env.SEAM_REQUIRE_INTEGRATION === "1")
      throw new Error("SEAM_TEST_S3_URL is required")
    return
  }
  // Provision the test bucket with the SDK installed by @withseam/s3 itself.
  const require = createRequire(import.meta.resolve("@withseam/s3"))
  const {
    S3Client,
    CreateBucketCommand,
    DeleteObjectCommand,
    DeleteBucketCommand,
  } = require("@aws-sdk/client-s3")
  const bucket = `seam-test-${crypto.randomUUID()}`
  const config = {
    endpoint,
    region: "us-east-1",
    forcePathStyle: true,
    credentials: { accessKeyId: "seam-rustfs-test", secretAccessKey: "seam-rustfs-test-secret" },
  }
  const client = new S3Client(config)
  const store = s3Store({ ...config, buckets: [bucket] })
  await client.send(new CreateBucketCommand({ Bucket: bucket }))
  try {
    const seam = createSeam({ stores: { s3: store } })
    const { objects } = defineStore("s3", s3Schema)
    const manifest = defineManifest("uploaded", (m) => ({
      item: m.entry("item", objects, {
        bucket,
        key: "content.bin",
        content: new Bytes(Uint8Array.of(0, 255, 128)),
        size: expr.generated(),
      }),
    }))
    const before = await seam.setup(manifest)
    const size = before.get(manifest.handles.item, "size")
    if (size.status !== "observed" || size.value !== 3n)
      throw new Error("Packed S3 lost object bytes")
    if (!(await seam.verify(manifest)).passed) throw new Error("Packed S3 verification failed")
  } finally {
    store.close()
    try {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: "content.bin" }))
      await client.send(new DeleteBucketCommand({ Bucket: bucket }))
    } finally {
      client.destroy()
    }
  }
}
