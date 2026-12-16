import { createClient, RESP_TYPES, type RedisArgument } from "@redis/client"
import {
  Bytes,
  Instant,
  resourceType,
  type ResourceSpec,
  type StoreAdapter,
  type StoreRecord,
} from "@withseam/core"

export interface RedisOptions {
  /** A standalone redis:// or rediss:// connection, optionally with a database index. */
  readonly url: string
  /** Physical keys are `${namespace}:${key}`. The namespace is one ASCII component. */
  readonly namespace: string
}

export interface RedisStore extends StoreAdapter {
  /** Closes the adapter's own connection. */
  close(): void
}

export const redisSchema = Object.freeze({
  strings: resourceType<{ key: string; value: Bytes; expiresAt: Instant | null }>(),
})

const NANOS_PER_MILLISECOND = 1_000_000n
const MAX_EXPIRY = (1n << 63n) - 1n
const replyTypes = { [RESP_TYPES.BLOB_STRING]: Buffer, [RESP_TYPES.NUMBER]: String }

const STRINGS: ResourceSpec = {
  capabilities: { setup: true, discover: { partition: ["key"] } },
  key: ["key"],
  fields: {
    key: { type: "string", nullable: false },
    value: { type: "bytes", nullable: false },
    expiresAt: { type: "instant", nullable: true },
  },
  precision: { expiresAt: { nanos: NANOS_PER_MILLISECOND, mode: "truncate" } },
}

function connectionUrl(url: string): URL {
  const parsed = typeof url === "string" && URL.canParse(url) ? new URL(url) : undefined
  if (
    !parsed ||
    (parsed.protocol !== "redis:" && parsed.protocol !== "rediss:") ||
    parsed.hostname === "" ||
    parsed.search ||
    parsed.hash ||
    !/^(?:\/?|\/(?:0|[1-9]\d*))$/.test(parsed.pathname) ||
    !Number.isSafeInteger(Number(parsed.pathname.slice(1)))
  ) {
    throw new Error("[@withseam/redis] connection requires a redis:// or rediss:// URL")
  }
  return parsed
}

function keyOf(key: unknown): string {
  // Node's UTF-8 conversion would otherwise map lone surrogates to U+FFFD.
  if (typeof key !== "string" || Buffer.from(key, "utf8").toString("utf8") !== key) {
    throw new Error("[@withseam/redis] strings need a well-formed Unicode key")
  }
  return key
}

function expiryArgument(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined
  if (!(value instanceof Instant)) throw new Error("[@withseam/redis] expiresAt must be an Instant")
  const nanos = value.epochNanoseconds
  const millis = nanos / NANOS_PER_MILLISECOND
  if (nanos % NANOS_PER_MILLISECOND !== 0n || millis <= 0n || millis > MAX_EXPIRY) {
    throw new Error("[@withseam/redis] expiresAt must be a positive, exact int64 millisecond timestamp")
  }
  return millis.toString()
}

function observed(key: string, value: unknown, expiry: unknown): StoreRecord | undefined {
  if (value === null && expiry === "-2") return undefined
  if (!Buffer.isBuffer(value) || typeof expiry !== "string" || !/^(?:-1|[1-9]\d*)$/.test(expiry)) {
    throw new Error("[@withseam/redis] inconsistent value and expiry returned for a string key")
  }
  const millis = BigInt(expiry)
  if (millis > MAX_EXPIRY) throw new Error("[@withseam/redis] expiry exceeds the signed int64 range")
  return {
    key,
    value: new Bytes(value),
    expiresAt: millis === -1n ? null : Instant.fromEpochNanoseconds(millis * NANOS_PER_MILLISECOND),
  }
}

export function redisStore({ url, namespace }: RedisOptions): RedisStore {
  if (typeof namespace !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(namespace)) {
    throw new Error("[@withseam/redis] namespace must be one non-empty ASCII key prefix component")
  }
  const parsed = connectionUrl(url)
  const client = createClient({
    url,
    disableOfflineQueue: true,
    socket: { reconnectStrategy: false },
  }).on("error", () => {}) // Command and connect failures are returned to their callers.
  let connecting: Promise<unknown> | undefined
  let closed = false
  async function connection() {
    if (closed) throw new Error("[@withseam/redis] store is closed")
    if (!client.isReady) {
      connecting ??= client.connect().finally(() => {
        connecting = undefined
      })
      await connecting
    }
    return client
  }

  async function transaction(commands: readonly RedisArgument[][]): Promise<readonly unknown[]> {
    const connected = await connection()
    const chainId = Symbol("Seam Redis transaction")
    // Queue the complete transaction before yielding, then map the EXEC reply
    // itself. The client's multi().exec() does not map its nested replies.
    const [started, ...queued] = await Promise.all([
      connected.sendCommand<unknown>(["MULTI"], { chainId }),
      ...commands.map((command) => connected.sendCommand(command, { chainId })),
      connected.sendCommand<unknown>(["EXEC"], { chainId, typeMapping: replyTypes }),
    ])
    const replies = queued.pop()
    if (
      started !== "OK" ||
      queued.some((status) => status !== "QUEUED") ||
      !Array.isArray(replies) ||
      replies.length !== commands.length
    ) {
      throw new Error("[@withseam/redis] invalid transaction response")
    }
    for (const reply of replies) if (reply instanceof Error) throw reply
    return replies
  }

  const checkResource = (resource: string) => {
    if (resource !== "strings") throw new Error(`[@withseam/redis] unknown resource "${resource}"`)
  }
  const physical = (key: string) => `${namespace}:${key}`

  return {
    resources: { strings: STRINGS },
    target: async () => ({
      kind: "external",
      system: "redis",
      endpoint: `${parsed.hostname}:${parsed.port || "6379"}`,
      names: [namespace],
      storage: [
        {
          domain: JSON.stringify([
            "redis",
            parsed.hostname.toLowerCase(),
            parsed.port || "6379",
            parsed.pathname.slice(1) || "0",
          ]),
          partition: namespace,
        },
      ],
    }),
    async materialize(resource, values) {
      checkResource(resource)
      const key = keyOf(values.key)
      if (!(values.value instanceof Bytes))
        throw new Error("[@withseam/redis] strings.value must be Bytes")
      const expiry = expiryArgument(values.expiresAt)
      const name = physical(key)
      // Pass the decimal PXAT argument directly. The typed SET option accepts a JS number.
      const command: RedisArgument[] = ["SET", name, Buffer.from(values.value.toUint8Array()), "NX"]
      if (expiry !== undefined) command.push("PXAT", expiry)
      const [status, value, expiresAt] = await transaction([
        command,
        ["GET", name],
        ["PEXPIRETIME", name],
      ])
      if (status === null) throw new Error("[@withseam/redis] a string key already exists")
      if (status !== "OK") throw new Error("[@withseam/redis] unexpected SET response")
      const written = observed(key, value, expiresAt)
      if (!written) throw new Error("[@withseam/redis] the key expired before setup could observe it")
      return written
    },
    async discover(resource, filters) {
      checkResource(resource)
      if (filters.length === 0) throw new Error("[@withseam/redis] discovery requires a key filter")
      const keys = new Set(filters.map((filter) => keyOf(filter.key)))
      const found: StoreRecord[] = []
      for (const key of keys) {
        const name = physical(key)
        const [value, expiry] = await transaction([
          ["GET", name],
          ["PEXPIRETIME", name],
        ])
        const row = observed(key, value, expiry)
        if (row) found.push(row)
      }
      return found
    },
    close() {
      closed = true
      if (client.isOpen) client.destroy()
    },
  }
}
