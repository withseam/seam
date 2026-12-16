import {
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
  type S3ClientConfig,
} from "@aws-sdk/client-s3"
import { Readable } from "node:stream"
import {
  Bytes,
  Instant,
  resourceType,
  type StoreRecord,
  type ResourceSpec,
  type StoreAdapter,
} from "@withseam/core"

export interface S3Options {
  readonly endpoint: string
  readonly region: string
  /** Every bucket this adapter may use. */
  readonly buckets: readonly string[]
  readonly credentials?: S3ClientConfig["credentials"]
  readonly forcePathStyle?: boolean
  readonly pageSize?: number
}

export interface S3Store extends StoreAdapter {
  close(): void
}

export const s3Schema = {
  objects: resourceType<
    {
      bucket: string
      key: string
      content: Bytes
      contentType: string
      metadata: Readonly<Record<string, string>>
      size: bigint
      lastModified: Instant
    },
    "contentType" | "metadata" | "size" | "lastModified"
  >(),
}

const OBJECTS: ResourceSpec = {
  capabilities: { setup: true, discover: { partition: ["bucket"] } },
  key: ["bucket", "key"],
  generated: ["contentType", "metadata", "size", "lastModified"],
  fields: {
    bucket: { type: "string", nullable: false },
    key: { type: "string", nullable: false },
    content: { type: "bytes", nullable: false },
    contentType: { type: "string", nullable: false },
    metadata: { type: "json", nullable: false },
    size: { type: "bigint", nullable: false },
    lastModified: { type: "instant", nullable: false },
  },
  precision: { lastModified: { nanos: 1_000_000_000n, mode: "truncate" } },
}

function objectKey(key: unknown): string {
  if (
    typeof key !== "string" ||
    !key ||
    Buffer.from(key).toString() !== key ||
    Buffer.byteLength(key) > 1024 ||
    key.split("/").some((segment) => segment === "." || segment === "..")
  )
    throw new Error("[@withseam/s3] expected a nonempty S3 key without dot segments")
  return key
}

function objectMetadata(metadata: unknown): Record<string, string> | undefined {
  if (metadata === undefined) return undefined
  if (
    typeof metadata !== "object" ||
    metadata === null ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(metadata)) ||
    !Object.entries(metadata).every(
      ([key, value]) => /^[a-z0-9_-]+$/.test(key) && typeof value === "string",
    )
  )
    throw new Error("[@withseam/s3] object metadata must map lowercase header names to strings")
  return metadata as Record<string, string>
}

export function s3Store(options: S3Options): S3Store {
  const endpoint = new URL(options.endpoint)
  if (!["http:", "https:"].includes(endpoint.protocol) || endpoint.username || endpoint.password)
    throw new Error("[@withseam/s3] endpoint must be an HTTP(S) URL without credentials")
  const pageSize = options.pageSize ?? 1000
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 1000)
    throw new Error("[@withseam/s3] pageSize must be an integer from 1 to 1000")
  const buckets = new Set(options.buckets)
  if (
    !buckets.size ||
    [...buckets].some((bucket) => !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket))
  )
    throw new Error("[@withseam/s3] configure at least one valid general-purpose bucket name")
  const bucketOf = (value: unknown) => {
    if (typeof value !== "string" || !buckets.has(value))
      throw new Error("[@withseam/s3] an object read or write must name a configured bucket")
    return value
  }
  const client = new S3Client({
    endpoint: endpoint.href,
    region: options.region,
    credentials: options.credentials,
    forcePathStyle: options.forcePathStyle,
  })
  const read = async (bucket: string, key: string, etag: string): Promise<StoreRecord> => {
    const object = await client.send(
      new GetObjectCommand({ Bucket: bucket, Key: key, IfMatch: etag }),
    )
    const body = object.Body
    const length = object.ContentLength
    // ETags are opaque HTTP validators. Content length is checked against the actual bytes.
    if (
      !body ||
      object.ETag !== etag ||
      length === undefined ||
      !Number.isSafeInteger(length) ||
      length < 0 ||
      typeof object.ContentType !== "string" ||
      !object.LastModified
    ) {
      if (body instanceof Readable) body.destroy()
      throw new Error(`[@withseam/s3] incomplete or changed object response for ${bucket}/${key}`)
    }
    if (object.ContentEncoding) {
      if (body instanceof Readable) body.destroy()
      throw new Error(`[@withseam/s3] ${bucket}/${key} has unsupported Content-Encoding`)
    }
    const content = await body.transformToByteArray()
    if (content.byteLength !== length)
      throw new Error(`[@withseam/s3] ${bucket}/${key} returned fewer or more bytes than declared`)
    return Object.freeze({
      bucket,
      key,
      content: new Bytes(content),
      contentType: object.ContentType,
      metadata: Object.freeze({ ...objectMetadata(object.Metadata) }),
      size: BigInt(length),
      lastModified: Instant.fromDate(object.LastModified),
    })
  }

  const list = async (bucket: string, prefix?: string) => {
    const objects = new Map<string, string>()
    const tokens = new Set<string>()
    let token: string | undefined
    do {
      const page = await client.send(
        new ListObjectsV2Command({
          Bucket: bucket,
          EncodingType: "url",
          Prefix: prefix,
          MaxKeys: pageSize,
          ContinuationToken: token,
        }),
      )
      const entries = page.Contents ?? []
      if (
        page.EncodingType !== "url" ||
        typeof page.IsTruncated !== "boolean" ||
        page.KeyCount !== entries.length
      )
        throw new Error(`[@withseam/s3] incomplete listing for ${bucket}`)
      for (const entry of entries) {
        if (typeof entry.Key !== "string")
          throw new Error(`[@withseam/s3] missing listed object key in ${bucket}`)
        const key = objectKey(decodeURIComponent(entry.Key))
        if (!entry.ETag || objects.has(key))
          throw new Error(`[@withseam/s3] inconsistent listing for ${bucket}/${key}`)
        objects.set(key, entry.ETag)
      }
      token = page.NextContinuationToken
      if (page.IsTruncated) {
        if (!token || tokens.has(token))
          throw new Error(`[@withseam/s3] invalid continuation token for ${bucket}`)
        tokens.add(token)
      } else if (token) throw new Error(`[@withseam/s3] unexpected continuation token for ${bucket}`)
    } while (token)
    return objects
  }

  const checkResource = (resource: string) => {
    if (resource !== "objects") throw new Error(`[@withseam/s3] unknown resource type "${resource}"`)
  }

  return {
    resources: { objects: OBJECTS },
    target: async () => ({
      kind: "external",
      system: "s3",
      endpoint: endpoint.host,
      names: [...buckets],
      storage: [...buckets].map((partition) => ({
        domain: JSON.stringify(["s3", endpoint.host, endpoint.pathname]),
        partition,
      })),
    }),
    async materialize(resource, values) {
      checkResource(resource)
      const bucket = bucketOf(values.bucket)
      const key = objectKey(values.key)
      if (!(values.content instanceof Bytes))
        throw new Error("[@withseam/s3] objects.content must be bytes")
      const contentType = values.contentType ?? "application/octet-stream"
      if (typeof contentType !== "string")
        throw new Error("[@withseam/s3] objects.contentType must be a string")
      const result = await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          IfNoneMatch: "*",
          Body: values.content.toUint8Array(),
          ContentType: contentType,
          Metadata: objectMetadata(values.metadata),
        }),
      )
      if (!result.ETag) throw new Error(`[@withseam/s3] no ETag returned writing ${bucket}/${key}`)
      return read(bucket, key, result.ETag)
    },
    async discover(resource, filters) {
      checkResource(resource)
      if (!filters.length) throw new Error("[@withseam/s3] discovery needs a configured bucket")
      const byBucket = new Map<string, Map<string, string>>()
      for (const filter of filters) {
        const bucket = bucketOf(filter.bucket)
        const prefix = typeof filter.key === "string" ? objectKey(filter.key) : undefined
        const objects = byBucket.get(bucket) ?? new Map<string, string>()
        for (const [key, etag] of await list(bucket, prefix)) {
          if (prefix !== undefined && key !== prefix) continue
          const previous = objects.get(key)
          if (previous !== undefined && previous !== etag)
            throw new Error(`[@withseam/s3] object changed during discovery: ${bucket}/${key}`)
          objects.set(key, etag)
        }
        byBucket.set(bucket, objects)
      }
      const found: StoreRecord[] = []
      for (const [bucket, objects] of byBucket)
        for (const [key, etag] of objects) found.push(await read(bucket, key, etag))
      return found
    },
    close: () => client.destroy(),
  }
}
