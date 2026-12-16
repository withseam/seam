/**
 * Google Cloud Storage as a Seam store, through the JSON API (no SDK). An
 * object is a persistent resource keyed by bucket and name. Content is bytes,
 * always: text is never decoded, so nothing is lost.
 */

import {
  Bytes,
  Instant,
  type Filter,
  type StoreRecord,
  type ResourceSpec,
  type SeamValue,
  type StoreAdapter,
} from "@withseam/core"

export interface GcsOptions {
  /** e.g. https://storage.googleapis.com or http://127.0.0.1:4443 (fake-gcs-server). */
  readonly url: string
  /**
   * The buckets this store may read and write. Any other bucket is refused,
   * and these are the store's names for the connection guard (ADR 0017).
   */
  readonly buckets: readonly string[]
  /** A bearer token for real GCS; omit for an emulator. */
  readonly token?: string
  /** Objects per page when listing (default 1000). Every page is read. */
  readonly pageSize?: number
}

const OBJECTS: ResourceSpec = {
  capabilities: { setup: true, discover: { partition: ["bucket"] } },
  key: ["bucket", "name"],
  generated: ["contentType", "metadata", "size", "generation", "created"],
  fields: {
    bucket: { type: "string", nullable: false },
    name: { type: "string", nullable: false },
    content: { type: "bytes", nullable: false },
    contentType: { type: "string", nullable: false },
    metadata: { type: "json", nullable: false },
    size: { type: "bigint", nullable: false },
    generation: { type: "string", nullable: false },
    created: { type: "instant", nullable: false },
  },
  precision: { created: { nanos: 1_000n, mode: "truncate" } },
}

interface GcsObject {
  readonly bucket: string
  readonly name: string
  readonly contentType?: string
  readonly contentEncoding?: string
  readonly metadata?: Record<string, string>
  readonly size: string
  readonly generation: string
  readonly metageneration: string
  readonly timeCreated: string
}

function stringMap(value: unknown): value is Record<string, string> {
  return (
    typeof value === "object" &&
    value !== null &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null) &&
    Object.values(value).every((item) => typeof item === "string")
  )
}

function objectMetadata(value: unknown, bucket: string): GcsObject {
  const object = value as Partial<GcsObject> | null
  if (
    !object ||
    object.bucket !== bucket ||
    typeof object.name !== "string" ||
    object.name.length === 0 ||
    typeof object.size !== "string" ||
    !/^(?:0|[1-9]\d*)$/.test(object.size) ||
    typeof object.generation !== "string" ||
    !/^[1-9]\d*$/.test(object.generation) ||
    typeof object.metageneration !== "string" ||
    !/^[1-9]\d*$/.test(object.metageneration) ||
    typeof object.timeCreated !== "string" ||
    (object.contentType !== undefined && typeof object.contentType !== "string") ||
    (object.contentEncoding !== undefined && typeof object.contentEncoding !== "string") ||
    (object.metadata !== undefined && !stringMap(object.metadata))
  )
    throw new Error("[@withseam/gcs] incomplete or inconsistent object metadata")
  return object as GcsObject
}

/** The host and port of a URL, as configured; "" when it has none. */
function endpointOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return ""
  }
}

export function gcsStore(options: GcsOptions): StoreAdapter {
  const base = options.url.replace(/\/$/, "")
  const headers = (extra: Record<string, string> = {}) =>
    options.token ? { ...extra, authorization: `Bearer ${options.token}` } : extra
  const call = async (path: string, init: RequestInit = {}): Promise<Response> => {
    const response = await fetch(`${base}${path}`, {
      ...init,
      headers: headers(init.headers as Record<string, string>),
    })
    if (!response.ok)
      throw new Error(`[@withseam/gcs] ${init.method ?? "GET"} ${path}: HTTP ${response.status}`)
    return response
  }
  const objectPath = (bucket: string, name: string) =>
    `/storage/v1/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(name)}`
  const read = async (object: GcsObject): Promise<StoreRecord> => {
    // A download of such an object is transcoded (decompressed), so the bytes
    // read are not the bytes stored: refused rather than compared.
    if (object.contentEncoding) {
      throw new Error(
        `[@withseam/gcs] ${object.bucket}/${object.name} has Content-Encoding "${object.contentEncoding}", which @withseam/gcs does not support`,
      )
    }
    // Check that the live object still matches the observed metadata. Selecting
    // a generation explicitly could read a retained noncurrent revision.
    const params = new URLSearchParams({
      alt: "media",
      ifGenerationMatch: object.generation,
      ifMetagenerationMatch: object.metageneration,
    })
    const path = objectPath(object.bucket, object.name)
    const response = await call(`${path}?${params}`, { cache: "no-store" })
    const content = new Uint8Array(await response.arrayBuffer())
    const size = BigInt(object.size)
    if (response.status !== 200 || BigInt(content.byteLength) !== size) {
      throw new Error("[@withseam/gcs] incomplete content in an object download")
    }
    const generation = response.headers.get("x-goog-generation")
    const metageneration = response.headers.get("x-goog-metageneration")
    const changed = "[@withseam/gcs] object revision changed during download"
    if (
      (generation !== null && generation !== object.generation) ||
      (metageneration !== null && metageneration !== object.metageneration)
    ) {
      throw new Error(changed)
    }
    // Some endpoints omit revision headers or ignore media preconditions.
    // Re-read live metadata when a header is missing. GCS does not reuse live
    // generations or metagenerations, so a change during the read is visible.
    if (generation === null || metageneration === null) {
      const live = objectMetadata(
        await (await call(path, { cache: "no-store" })).json(),
        object.bucket,
      )
      if (
        live.name !== object.name ||
        live.generation !== object.generation ||
        live.metageneration !== object.metageneration
      ) {
        throw new Error(changed)
      }
    }
    return Object.freeze({
      bucket: object.bucket,
      name: object.name,
      content: new Bytes(content),
      contentType: object.contentType ?? "",
      metadata: Object.freeze({ ...(object.metadata ?? {}) }),
      size,
      generation: object.generation,
      created: Instant.parse(object.timeCreated),
    })
  }
  // Every page is read: a missed object could pass a complete scope.
  const list = async (bucket: string, prefix?: string): Promise<GcsObject[]> => {
    const all: GcsObject[] = []
    const seenTokens = new Set<string>()
    const seenNames = new Set<string>()
    let pageToken: string | undefined
    do {
      const params = new URLSearchParams({ maxResults: String(options.pageSize ?? 1000) })
      if (prefix !== undefined) params.set("prefix", prefix)
      if (pageToken) params.set("pageToken", pageToken)
      const body = (await (
        await call(`/storage/v1/b/${encodeURIComponent(bucket)}/o?${params}`)
      ).json()) as { kind?: unknown; items?: unknown; nextPageToken?: unknown } | null
      if (
        body?.kind !== "storage#objects" ||
        (body.items !== undefined && !Array.isArray(body.items)) ||
        (body.nextPageToken !== undefined &&
          (typeof body.nextPageToken !== "string" ||
            !body.nextPageToken ||
            seenTokens.has(body.nextPageToken)))
      )
        throw new Error("[@withseam/gcs] incomplete listing or invalid page token")
      for (const item of body.items ?? []) {
        const object = objectMetadata(item, bucket)
        if (
          seenNames.has(object.name) ||
          (prefix !== undefined && !object.name.startsWith(prefix))
        ) {
          throw new Error("[@withseam/gcs] inconsistent object listing")
        }
        seenNames.add(object.name)
        all.push(object)
      }
      pageToken = body.nextPageToken as string | undefined
      if (pageToken !== undefined) seenTokens.add(pageToken)
    } while (pageToken)
    return all
  }
  const string = (value: SeamValue | undefined, field: string): string => {
    if (typeof value !== "string")
      throw new Error(`[@withseam/gcs] objects.${field} must be a string`)
    return value
  }

  if (options.buckets.length === 0)
    throw new Error("[@withseam/gcs] buckets must name at least one bucket")
  const buckets = new Set(options.buckets)
  const allowedBucket = (bucket: string) => {
    if (!buckets.has(bucket))
      throw new Error(`[@withseam/gcs] bucket "${bucket}" is not one of this store's buckets`)
    return bucket
  }

  return {
    resources: { objects: OBJECTS },
    target: async () => ({
      kind: "external",
      system: "gcs",
      endpoint: endpointOf(base),
      names: [...buckets],
      storage: [...buckets].map((partition) => ({
        domain: JSON.stringify(["gcs", endpointOf(base), new URL(base).pathname]),
        partition,
      })),
    }),
    async materialize(resource, values) {
      if (resource !== "objects")
        throw new Error(`[@withseam/gcs] unknown resource type "${resource}"`)
      const bucket = allowedBucket(string(values.bucket, "bucket"))
      const name = string(values.name, "name")
      if (!(values.content instanceof Bytes))
        throw new Error("[@withseam/gcs] objects.content must be bytes")
      const contentType =
        values.contentType === undefined
          ? "application/octet-stream"
          : string(values.contentType, "contentType")
      if (
        !name ||
        name === "." ||
        name === ".." ||
        /[\r\n]/.test(name) ||
        Buffer.from(name).toString() !== name
      ) {
        throw new Error("[@withseam/gcs] objects.name must be a valid Unicode object name")
      }
      if (!/^[\x20-\x7e]+$/.test(contentType)) {
        throw new Error("[@withseam/gcs] objects.contentType must be a printable ASCII media type")
      }
      if (values.metadata !== undefined && !stringMap(values.metadata)) {
        throw new Error("[@withseam/gcs] objects.metadata must be an object of strings")
      }
      // Write bytes and metadata together, only when the live key is absent.
      // A GET/PATCH sequence could otherwise target a concurrent replacement.
      const bytes = values.content.toUint8Array() as Uint8Array<ArrayBuffer>
      const content = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      let boundary = crypto.randomUUID()
      while (content.includes(boundary)) boundary = crypto.randomUUID()
      const body = new Blob([
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n`,
        JSON.stringify({ name, contentType, metadata: values.metadata }),
        `\r\n--${boundary}\r\nContent-Type: ${contentType}\r\n\r\n`,
        content,
        `\r\n--${boundary}--\r\n`,
      ])
      const response = await call(
        `/upload/storage/v1/b/${encodeURIComponent(bucket)}/o?uploadType=multipart&ifGenerationMatch=0`,
        {
          method: "POST",
          headers: { "content-type": `multipart/related; boundary=${boundary}` },
          body,
        },
      )
      const object = objectMetadata(await response.json(), bucket)
      if (object.name !== name)
        throw new Error("[@withseam/gcs] the upload returned a different object name")
      return read(object)
    },
    async discover(resource, filters: readonly Filter[]) {
      if (resource !== "objects")
        throw new Error(`[@withseam/gcs] unknown resource type "${resource}"`)
      // Objects are listed per bucket; every filter must name its bucket, since
      // a store has no "all buckets" scope. A name narrows to a prefix list.
      const found = new Map<string, GcsObject>()
      for (const filter of filters) {
        if (typeof filter.bucket !== "string") {
          throw new Error("[@withseam/gcs] an objects entry or scope must declare its bucket")
        }
        const prefix = typeof filter.name === "string" ? filter.name : undefined
        for (const object of await list(allowedBucket(filter.bucket), prefix)) {
          const key = `${object.bucket}/${object.name}`
          const previous = found.get(key)
          if (
            previous &&
            (previous.generation !== object.generation ||
              previous.metageneration !== object.metageneration)
          ) {
            throw new Error("[@withseam/gcs] an object changed between listing filters")
          }
          found.set(key, object)
        }
      }
      return Promise.all([...found.values()].map(read))
    },
  }
}
