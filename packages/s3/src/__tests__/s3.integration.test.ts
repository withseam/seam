import {
  CreateBucketCommand,
  DeleteBucketCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3"
import {
  Bytes,
  createSeam,
  defineManifest,
  defineStore,
  expr,
  memoryStore,
  resourceType,
} from "@withseam/core"
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest"
import { resourceConformanceSuite } from "@withseam/core/testkit"
import { s3Schema, s3Store } from "../index.js"

const endpoint = process.env.SEAM_TEST_S3_URL
if (!endpoint && process.env.SEAM_REQUIRE_INTEGRATION === "1")
  throw new Error("[@withseam/s3] SEAM_TEST_S3_URL is required")

describe.skipIf(!endpoint)("S3 store against RustFS", () => {
  const config = {
    endpoint: endpoint!,
    region: "us-east-1",
    forcePathStyle: true,
    credentials: { accessKeyId: "seam-rustfs-test", secretAccessKey: "seam-rustfs-test-secret" },
  }
  const bucket = "seam-test-" + crypto.randomUUID()
  const client = new S3Client(config)
  const store = s3Store({ ...config, buckets: [bucket], pageSize: 1 })
  const seam = createSeam({ stores: { files: store } })
  const objects = defineStore("files", s3Schema).objects
  const bytes = new Bytes(Uint8Array.of(0, 255, 128, 13, 10))
  const put = (key: string, contentEncoding?: string) =>
    client.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: bytes.toUint8Array(),
        ContentEncoding: contentEncoding,
        ContentType: "application/octet-stream",
        Metadata: { purpose: "fixture" },
      }),
    )

  resourceConformanceSuite(
    "RustFS objects",
    {
      store: () => store,
      resource: "objects",
      where: { bucket },
      fixture: { bucket, key: "sample", content: bytes },
      changed: { content: new Bytes(Uint8Array.of(1, 2, 3)) },
      extra: { key: "second" },
      async insert({ key, content }) {
        await client.send(
          new PutObjectCommand({
            Bucket: bucket,
            Key: key as string,
            Body: (content as Bytes).toUint8Array(),
            ContentType: "application/octet-stream",
          }),
        )
      },
    },
    { describe, test },
  )

  beforeAll(async () => {
    await client.send(new CreateBucketCommand({ Bucket: bucket }))
  })
  afterEach(async () => {
    const listed = await client.send(new ListObjectsV2Command({ Bucket: bucket }))
    if (listed.Contents?.length)
      await client.send(
        new DeleteObjectsCommand({
          Bucket: bucket,
          Delete: { Objects: listed.Contents.map((item) => ({ Key: item.Key })) },
        }),
      )
  })
  afterAll(async () => {
    try {
      await client.send(new DeleteBucketCommand({ Bucket: bucket }))
    } finally {
      store.close()
      client.destroy()
    }
  })

  test("binary, metadata and generated data round-trip without overwriting an existing object", async () => {
    const manifest = defineManifest("document", (m) =>
      m.entry("document", objects, {
        bucket,
        key: "incoming/%資料.bin",
        content: bytes,
        contentType: "application/octet-stream",
        metadata: { purpose: "fixture" },
        size: expr.generated(),
        lastModified: expr.generated(),
      }),
    )
    const fixture = await seam.setup(manifest)
    expect(fixture.entries.document?.fields.size?.value).toBe(5n)
    expect((await seam.verify(manifest)).passed).toBe(true)
    const overwrite = defineManifest("overwrite", (m) =>
      m.entry("replacement", objects, {
        bucket,
        key: "incoming/%資料.bin",
        content: new Bytes(Uint8Array.of(42)),
      }),
    )
    await expect(seam.setup(overwrite)).rejects.toMatchObject({
      cause: { $metadata: { httpStatusCode: 412 } },
    })
    expect((await seam.verify(manifest)).passed).toBe(true)
  })

  test("complete reads every page and a partitionless scope fails before setup writes", async () => {
    await put("a")
    await put("z")
    const state = defineManifest("complete", (m) => {
      m.entry("only", objects, { bucket, key: "a" })
      m.complete(objects, { bucket })
    })
    expect(await seam.verify(state)).toMatchObject({
      passed: false,
      failures: [{ kind: "unexpected", message: expect.stringContaining("z") }],
    })
    const refused = defineManifest("unscoped", (m) => {
      m.entry("new", objects, { bucket, key: "new", content: bytes })
      m.absent(objects, {})
    })
    await expect(seam.setup(refused)).rejects.toThrow(
      /discovery requires a concrete value for bucket/,
    )
    await expect(
      client.send(new GetObjectCommand({ Bucket: bucket, Key: "new" })),
    ).rejects.toMatchObject({
      $metadata: { httpStatusCode: 404 },
    })
  })

  test("encoded or unreadable objects cannot satisfy absence", async () => {
    await put("encoded", "gzip")
    const absent = defineManifest("no-objects", (m) => m.absent(objects, { bucket }))
    await expect(seam.verify(absent)).rejects.toThrow(/unsupported Content-Encoding/)
    const missing = bucket + "-absent"
    const unavailable = s3Store({ ...config, buckets: [missing] })
    try {
      const check = defineManifest("missing-bucket", (m) => m.absent(objects, { bucket: missing }))
      await expect(
        createSeam({ stores: { files: unavailable } }).verify(check),
      ).rejects.toMatchObject({
        $metadata: { httpStatusCode: 404 },
      })
    } finally {
      unavailable.close()
    }
  })

  test("references to and from another store agree across setup and verification", async () => {
    const db = memoryStore({ rows: { key: ["id"], generated: ["id"] } })
    const { rows } = defineStore("db", {
      rows: resourceType<{ id: number; key: string; size: bigint; role: string }, "id">(),
    })
    const crossStore = createSeam({ stores: { db, files: store } })
    const manifest = defineManifest("attachments", (m) => {
      const source = m.entry("source", rows, { id: expr.generated(), key: "source.bin" })
      const object = m.entry("attachment", objects, {
        bucket,
        key: expr.ref(source, "key"),
        content: bytes,
      })
      m.entry("destination", rows, {
        id: expr.generated(),
        size: expr.ref(object, "size"),
        role: "copy",
      })
    })
    await crossStore.setup(manifest)
    expect((await crossStore.verify(manifest)).passed).toBe(true)
    db.update("rows", { role: "copy" }, { size: 7n })
    expect((await crossStore.verify(manifest)).passed).toBe(false)
  })
})
