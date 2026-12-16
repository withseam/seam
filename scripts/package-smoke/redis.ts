import { Bytes, defineManifest, defineStore } from "@withseam/core"
import { redisSchema, redisStore } from "@withseam/redis"

const strings = defineStore("cache", redisSchema).strings
defineManifest("cache", (m) => {
  m.entry("session", strings, { key: "session", value: new Bytes([255]), expiresAt: null })
  if (false) {
    // @ts-expect-error Redis byte strings are observed as Bytes.
    m.entry("text", strings, { key: "session", value: "raw text" })
  }
})

export async function main() {
  const store = redisStore({ url: "redis://127.0.0.1:1", namespace: "packed-test" })
  try {
    const target = await store.target()
    if (target.kind !== "external" || target.system !== "redis") {
      throw new Error("The packed Redis adapter did not report its target")
    }
  } finally {
    store.close()
  }
}
