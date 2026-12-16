import { createClient } from "@redis/client"
import { Instant, createSeam, defineManifest, defineStore } from "@withseam/core"
import { redisSchema, redisStore } from "@withseam/redis"

const url = process.env.SEAM_TEST_REDIS_URL ?? "redis://127.0.0.1:6379"
const namespace = `seam-test-${crypto.randomUUID()}`
const cache = defineStore("cache", redisSchema)
const store = redisStore({ url, namespace })
const seam = createSeam({ stores: { cache: store } })
const app = createClient({ url, socket: { reconnectStrategy: false } }).on("error", () => {})
const key = "session"
const expiresAt = Instant.fromEpochMilliseconds(Date.now() + 60_000)
const open = defineManifest("open session", (m) => ({
  session: m.entry("session", cache.strings, { key, value: Buffer.from("open"), expiresAt }),
}))
const confirmed = open.extend("confirmed session", (m) => {
  m.update(open.handles.session, { value: Buffer.from("confirmed") })
})

let before
try {
  before = await seam.setup(open)
  await app.connect()
  await app.set(`${namespace}:${key}`, "confirmed", { expiration: "KEEPTTL" })
  const result = await seam.verify(confirmed, { before })
  if (!result.passed) throw new Error("The application did not confirm the cached session")
  console.log("Cached session verified.")
} finally {
  try {
    if (before && app.isReady) await app.del(`${namespace}:${key}`)
  } finally {
    if (app.isOpen) app.destroy()
    store.close()
  }
}
