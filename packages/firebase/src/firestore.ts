/**
 * Cloud Firestore as a Seam store, through the REST API. Each configured
 * collection is a resource type keyed by document id. Values map losslessly:
 * integers are bigint (int64), doubles are numbers, timestamps are Instants,
 * bytes are Bytes. Types Seam has no value for (references, geo points) are
 * refused, never converted.
 */

import {
  Bytes,
  Instant,
  formatValue,
  valueKind,
  type Filter,
  type StoreRecord,
  type ResourceSpec,
  type SeamValue,
  type StoreAdapter,
} from "@withseam/core"

export interface FirestoreOptions {
  /** e.g. http://127.0.0.1:8080 for the emulator, https://firestore.googleapis.com otherwise. */
  readonly url: string
  readonly projectId: string
  readonly database?: string
  /** Collection paths to expose as resource types. */
  readonly collections: readonly string[]
  /** A bearer token; the emulator accepts "owner", which bypasses security rules. */
  readonly token?: string
}

export interface FirestoreStore extends StoreAdapter {
  /** Deletes every document (emulator only). */
  clear(): Promise<void>
}

type Value =
  | { nullValue: null }
  | { booleanValue: boolean }
  | { integerValue: string }
  | { doubleValue: number }
  | { timestampValue: string }
  | { stringValue: string }
  | { bytesValue: string }
  | { arrayValue: { values?: Value[] } }
  | { mapValue: { fields?: Record<string, Value> } }

interface Document {
  readonly name: string
  readonly fields?: Record<string, Value>
}

/** The host and port of a URL, as configured; "" when it has none. */
function endpointOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return ""
  }
}

export function toFirestore(value: SeamValue, path: string): Value {
  switch (valueKind(value)) {
    case "null":
      return { nullValue: null }
    case "boolean":
      return { booleanValue: value as boolean }
    case "string":
      return { stringValue: value as string }
    case "number":
      return { doubleValue: value as number }
    case "bigint":
      return { integerValue: (value as bigint).toString() }
    case "bytes":
      return { bytesValue: (value as Bytes).toBase64() }
    case "instant":
      return { timestampValue: (value as Instant).toString() }
    case "array":
      return {
        arrayValue: {
          values: (value as readonly SeamValue[]).map((v, i) => toFirestore(v, `${path}[${i}]`)),
        },
      }
    case "object":
      return {
        mapValue: {
          fields: Object.fromEntries(
            Object.entries(value as Record<string, SeamValue>).map(([k, v]) => [
              k,
              toFirestore(v, `${path}.${k}`),
            ]),
          ),
        },
      }
    default:
      throw new Error(
        `[@withseam/firebase] ${path}: Firestore has no type for ${formatValue(value)}`,
      )
  }
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

export function fromFirestore(value: unknown, path: string): SeamValue {
  const invalid = () => new Error(`[@withseam/firebase] ${path}: invalid Firestore value`)
  if (!isJsonObject(value)) throw invalid()
  const entries = Object.entries(value)
  if (entries.length !== 1) throw invalid()
  const [kind, data] = entries[0]!

  // Validate the representation Firestore emits before interpreting it. A
  // coerced scalar or empty container could satisfy a contract by accident.
  switch (kind) {
    case "nullValue":
      if (data === null) return null
      break
    case "booleanValue":
      if (typeof data === "boolean") return data
      break
    case "integerValue":
      if (typeof data === "string" && /^-?\d{1,19}$/.test(data)) {
        const integer = BigInt(data)
        if (integer >= -9223372036854775808n && integer <= 9223372036854775807n) return integer
      }
      break
    case "doubleValue":
      if (typeof data === "number" && Number.isFinite(data)) return data
      break
    case "timestampValue":
      if (typeof data !== "string") break
      try {
        return Instant.parse(data)
      } catch {
        throw invalid()
      }
    case "stringValue":
      if (typeof data === "string") return data
      break
    case "bytesValue":
      if (typeof data !== "string") break
      try {
        return Bytes.fromBase64(data)
      } catch {
        throw invalid()
      }
    case "arrayValue": {
      if (!isJsonObject(data) || Object.keys(data).some((key) => key !== "values")) break
      const values = data.values === undefined ? [] : data.values
      if (!Array.isArray(values)) break
      return Object.freeze(values.map((item, index) => fromFirestore(item, `${path}[${index}]`)))
    }
    case "mapValue": {
      if (!isJsonObject(data) || Object.keys(data).some((key) => key !== "fields")) break
      const fields = data.fields === undefined ? {} : data.fields
      if (!isJsonObject(fields)) break
      return Object.freeze(
        Object.fromEntries(
          Object.entries(fields).map(([field, item]) => [
            field,
            fromFirestore(item, `${path}.${field}`),
          ]),
        ),
      )
    }
    case "referenceValue":
    case "geoPointValue":
      throw new Error(`[@withseam/firebase] ${path}: Firestore type ${kind} has no Seam value`)
  }
  throw invalid()
}

const DOCUMENT: ResourceSpec = {
  capabilities: { setup: true, discover: "all" },
  key: ["id"],
  generated: ["id"],
}

/** Project and database ids go into request paths and the guard's names, so they must be plain ids. */
function checkId(value: string, what: string): string {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(value) && value !== "(default)")
    throw new Error(`[@withseam/firebase] ${what} "${value}" is not a valid id`)
  return value
}

function validPathSegment(segment: string, allowImportedId = false): boolean {
  // Datastore imports can expose reserved-form document ids such as __id123__.
  return (
    segment !== "" &&
    segment !== "." &&
    segment !== ".." &&
    !segment.includes("/") &&
    Buffer.byteLength(segment, "utf8") <= 1_500 &&
    (!/^__.*__$/s.test(segment) || (allowImportedId && /^__id[0-9]+__$/.test(segment)))
  )
}

function collectionPath(resource: string): string {
  const segments = resource.split("/")
  // Collection and document ids alternate. Never let fetch normalize dot segments.
  if (
    segments.length % 2 === 0 ||
    segments.some((segment, index) => !validPathSegment(segment, index % 2 === 1))
  ) {
    throw new Error(`[@withseam/firebase] invalid collection path "${resource}"`)
  }
  return segments.map(encodeURIComponent).join("/")
}

function documentId(id: string, allowImportedId = false): string {
  if (!validPathSegment(id, allowImportedId)) {
    throw new Error(`[@withseam/firebase] invalid document id "${id}"`)
  }
  return encodeURIComponent(id)
}

export function firestoreStore(options: FirestoreOptions): FirestoreStore {
  const base = options.url.replace(/\/$/, "")
  const root = `projects/${checkId(options.projectId, "projectId")}/databases/${checkId(options.database ?? "(default)", "database")}`
  const collections = new Map(
    options.collections.map((resource) => [resource, collectionPath(resource)]),
  )
  const headers = {
    "content-type": "application/json",
    authorization: `Bearer ${options.token ?? "owner"}`,
  }
  const call = async <T>(path: string, init: RequestInit = {}): Promise<T> => {
    const response = await fetch(`${base}${path}`, { ...init, headers })
    if (!response.ok)
      throw new Error(
        `[@withseam/firebase] ${init.method ?? "GET"} ${path}: HTTP ${response.status}`,
      )
    return (await response.json()) as T
  }
  const collection = (resource: string) => {
    const path = collections.get(resource)
    if (path === undefined) {
      throw new Error(
        `[@withseam/firebase] unknown collection "${resource}" (configured: ${[...collections.keys()].join(", ")})`,
      )
    }
    return `/v1/${root}/documents/${path}`
  }
  const read = (resource: string, document: Document, expectedId?: string): StoreRecord => {
    const prefix = `${root}/documents/${resource}/`
    const id =
      typeof document?.name === "string" && document.name.startsWith(prefix)
        ? document.name.slice(prefix.length)
        : ""
    if (!validPathSegment(id, true)) {
      throw new Error(`[@withseam/firebase] ${resource}: unexpected document name`)
    }
    if (expectedId !== undefined && expectedId !== id) {
      throw new Error(`[@withseam/firebase] ${resource}: unexpected document id`)
    }
    if (
      document.fields !== undefined &&
      (!document.fields || typeof document.fields !== "object" || Array.isArray(document.fields))
    ) {
      throw new Error(`[@withseam/firebase] ${resource}: invalid document fields`)
    }
    if (document.fields && Object.hasOwn(document.fields, "id")) {
      throw new Error(
        `[@withseam/firebase] ${resource}/${id}: a field named "id" collides with the document id`,
      )
    }
    return Object.freeze({
      id,
      ...Object.fromEntries(
        Object.entries(document.fields ?? {}).map(([k, v]) => [
          k,
          fromFirestore(v, `${resource}/${id}.${k}`),
        ]),
      ),
    })
  }
  const listPage = async (resource: string, query: string) => {
    const page = await call<{ documents?: Document[]; nextPageToken?: string }>(
      `${collection(resource)}?${query}`,
    )
    if (
      !page ||
      typeof page !== "object" ||
      Array.isArray(page) ||
      Object.keys(page).some((key) => key !== "documents" && key !== "nextPageToken") ||
      (page.documents !== undefined && !Array.isArray(page.documents)) ||
      (page.nextPageToken !== undefined && typeof page.nextPageToken !== "string")
    ) {
      throw new Error(`[@withseam/firebase] ${resource}: invalid document list`)
    }
    return {
      records: (page.documents ?? []).map((document) => read(resource, document)),
      nextPageToken: page.nextPageToken,
    }
  }

  return {
    resources: Object.fromEntries([...collections.keys()].map((c) => [c, DOCUMENT])),
    target: async () => ({
      kind: "external",
      system: "firestore",
      endpoint: endpointOf(options.url),
      names: [root],
      storage: [...collections.values()].map((partition) => ({
        domain: JSON.stringify(["firestore", endpointOf(base), new URL(base).pathname, root]),
        partition,
      })),
    }),
    async materialize(resource, values) {
      const { id, ...data } = values
      if (id !== undefined && typeof id !== "string")
        throw new Error(`[@withseam/firebase] ${resource}.id must be a string`)
      const fields = Object.fromEntries(
        Object.entries(data).map(([k, v]) => [k, toFirestore(v, `${resource}.${k}`)]),
      )
      const query = id === undefined ? "" : `?documentId=${documentId(id)}`
      const document = await call<Document>(`${collection(resource)}${query}`, {
        method: "POST",
        body: JSON.stringify({ fields }),
      })
      return read(resource, document, id)
    },
    async discover(resource, filters: readonly Filter[]) {
      // A known id is a direct read; anything else lists the collection.
      const ids = new Map<string, string>()
      for (const filter of filters) {
        if (typeof filter.id === "string") ids.set(filter.id, documentId(filter.id, true))
      }
      if (filters.length > 0 && filters.every((filter) => typeof filter.id === "string")) {
        const found: StoreRecord[] = []
        for (const [id, pathId] of ids) {
          const response = await fetch(`${base}${collection(resource)}/${pathId}`, {
            headers,
          })
          if (response.status === 404) {
            // A missing database also answers 404: list the collection once,
            // which fails for a database that does not exist, before trusting
            // that the document is absent.
            const { records } = await listPage(resource, "pageSize=1")
            if (records.some((record) => record.id === id)) {
              throw new Error(
                `[@withseam/firebase] ${resource}: a missing document appeared in its list`,
              )
            }
            continue
          }
          if (!response.ok)
            throw new Error(`[@withseam/firebase] GET ${resource}/${id}: HTTP ${response.status}`)
          found.push(read(resource, (await response.json()) as Document, id))
        }
        return found
      }
      const records: StoreRecord[] = []
      const tokens = new Set<string>()
      let pageToken: string | undefined
      do {
        const page = await listPage(
          resource,
          `pageSize=300${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ""}`,
        )
        records.push(...page.records)
        pageToken = page.nextPageToken
        if (pageToken) {
          if (tokens.has(pageToken)) {
            throw new Error(`[@withseam/firebase] ${resource}: repeated document list token`)
          }
          tokens.add(pageToken)
        }
      } while (pageToken)
      return records
    },
    async clear() {
      await fetch(`${base}/emulator/v1/${root}/documents`, { method: "DELETE" })
    },
  }
}
