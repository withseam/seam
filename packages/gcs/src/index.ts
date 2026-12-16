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
  readonly timeCreated: string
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
    // Read the generation that was listed: if the object was overwritten in
    // between, the request fails instead of mixing two states.
    const content = new Uint8Array(
      await (
        await call(
          `${objectPath(object.bucket, object.name)}?alt=media&generation=${encodeURIComponent(object.generation)}`,
        )
      ).arrayBuffer(),
    )
    return Object.freeze({
      bucket: object.bucket,
      name: object.name,
      content: new Bytes(content),
      contentType: object.contentType ?? "",
      metadata: Object.freeze({ ...(object.metadata ?? {}) }),
      size: BigInt(object.size),
      generation: object.generation,
      created: Instant.parse(object.timeCreated),
    })
  }
  // Every page is read: a missed object could pass a complete scope.
  const list = async (bucket: string, prefix?: string): Promise<GcsObject[]> => {
    const all: GcsObject[] = []
    let pageToken: string | undefined
    do {
      const params = new URLSearchParams({ maxResults: String(options.pageSize ?? 1000) })
      if (prefix !== undefined) params.set("prefix", prefix)
      if (pageToken) params.set("pageToken", pageToken)
      const body = (await (
        await call(`/storage/v1/b/${encodeURIComponent(bucket)}/o?${params}`)
      ).json()) as { items?: GcsObject[]; nextPageToken?: string }
      all.push(...(body.items ?? []))
      pageToken = body.nextPageToken
    } while (pageToken)
    return all
  }
  const string = (value: SeamValue | undefined, field: string): string => {
    if (typeof value !== "string") throw new Error(`[@withseam/gcs] objects.${field} must be a string`)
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
      if (resource !== "objects") throw new Error(`[@withseam/gcs] unknown resource type "${resource}"`)
      const bucket = allowedBucket(string(values.bucket, "bucket"))
      const name = string(values.name, "name")
      if (!(values.content instanceof Bytes))
        throw new Error("[@withseam/gcs] objects.content must be bytes")
      const contentType =
        values.contentType === undefined
          ? "application/octet-stream"
          : string(values.contentType, "contentType")
      await call(
        `/upload/storage/v1/b/${encodeURIComponent(bucket)}/o?uploadType=media&name=${encodeURIComponent(name)}`,
        {
          method: "POST",
          headers: { "content-type": contentType },
          body: values.content.toUint8Array() as Uint8Array<ArrayBuffer>,
        },
      )
      let object = (await (await call(objectPath(bucket, name))).json()) as GcsObject
      if (values.metadata !== undefined) {
        const metadata = values.metadata
        if (metadata === null || typeof metadata !== "object" || Array.isArray(metadata)) {
          throw new Error("[@withseam/gcs] objects.metadata must be an object of strings")
        }
        await call(objectPath(bucket, name), {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ metadata }),
        })
        object = (await (await call(objectPath(bucket, name))).json()) as GcsObject
      }
      return read(object)
    },
    async discover(resource, filters: readonly Filter[]) {
      if (resource !== "objects") throw new Error(`[@withseam/gcs] unknown resource type "${resource}"`)
      // Objects are listed per bucket; every filter must name its bucket, since
      // a store has no "all buckets" scope. A name narrows to a prefix list.
      const found = new Map<string, GcsObject>()
      for (const filter of filters) {
        if (typeof filter.bucket !== "string") {
          throw new Error("[@withseam/gcs] an objects entry or scope must declare its bucket")
        }
        const prefix = typeof filter.name === "string" ? filter.name : undefined
        for (const object of await list(allowedBucket(filter.bucket), prefix))
          found.set(`${object.bucket}/${object.name}`, object)
      }
      return Promise.all([...found.values()].map(read))
    },
  }
}
