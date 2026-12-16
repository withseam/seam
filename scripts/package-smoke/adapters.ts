import assert from "node:assert/strict"
import { Bytes, Instant, createSeam, defineManifest, expr, resource, testTargets } from "@withseam/core"
import { firebaseAuthStore, firestoreStore } from "@withseam/firebase"
import { gcsStore } from "@withseam/gcs"
import { mailpitStore } from "@withseam/mailpit"

function emulator(variable: string): string | undefined {
  const value = process.env[variable]
  if (value && new URL(value).hostname === "127.0.0.1") return value.replace(/\/$/, "")
  if (value || process.env.SEAM_REQUIRE_INTEGRATION === "1")
    throw new Error(`${variable} must name a disposable loopback service`)
  return undefined
}

async function post(url: string, value: object) {
  const result = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(value),
  })
  assert.ok(result.ok, `Emulator fixture request failed with status ${result.status}`)
}

export async function main() {
  for (const create of [firebaseAuthStore, firestoreStore, gcsStore, mailpitStore]) {
    if (typeof create !== "function") throw new Error("A packed adapter export is unavailable")
  }
  const url = "http://localhost"
  const projectId = "demo-seam"
  for (const store of [
    firebaseAuthStore({ url, projectId }),
    firestoreStore({ url, projectId, collections: ["test"] }),
    mailpitStore({ url }),
  ]) {
    if ("clear" in store) throw new Error("A packed adapter exposes a destructive reset")
  }
  const suffix = crypto.randomUUID().slice(0, 12)
  const gcs = emulator("SEAM_TEST_GCS_URL")
  if (gcs) {
    const bucket = `seam-test-${suffix}`
    const object = "packed/object.bin"
    await post(`${gcs}/storage/v1/b?project=test`, { name: bucket })
    try {
      const seam = createSeam({ stores: { gcs: gcsStore({ url: gcs, buckets: [bucket] }) } })
      const manifest = defineManifest("object", (m) => {
        const objects = resource("gcs", "objects")
        m.entry("object", objects, { bucket, name: object, content: new Bytes([0, 128, 255]) })
        m.complete(objects, { bucket })
      })
      await seam.setup(manifest)
      await seam.assert(manifest)
    } finally {
      await fetch(`${gcs}/storage/v1/b/${bucket}/o/${encodeURIComponent(object)}`, { method: "DELETE" })
      await fetch(`${gcs}/storage/v1/b/${bucket}`, { method: "DELETE" })
    }
    console.log("Packed GCS fixture and verification passed.")
  }
  const auth = emulator("SEAM_TEST_FIREBASE_AUTH_URL")
  const firestore = emulator("SEAM_TEST_FIRESTORE_URL")
  if (auth && firestore) {
    const collection = `packed-${suffix}`
    const seam = createSeam({
      stores: {
        auth: firebaseAuthStore({ url: auth, projectId }),
        docs: firestoreStore({ url: firestore, projectId, collections: [collection] }),
      },
      targets: [{ names: [`projects/${projectId}`, `projects/${projectId}/databases/(default)`] }],
    })
    const manifest = defineManifest("registered", (m) => {
      const user = m.entry("user", resource("auth", "users"), {
        uid: expr.generated(), email: `${suffix}@example.test`, password: "a disposable test password",
      })
      m.entry("profile", resource("docs", collection), { id: expr.ref(user, "uid"), plan: "free" })
      return { user }
    })
    await seam.setup(manifest)
    const snapshot = await seam.assert(manifest)
    assert.equal(snapshot.get(manifest.handles.user, "password").status, "secret")
    console.log("Packed Firebase Auth and Firestore cross-store fixture passed.")
  }
  const mail = emulator("SEAM_TEST_MAILPIT_URL")
  if (mail) {
    const seam = createSeam({
      stores: { mail: mailpitStore({ url: mail }) },
      targets: [testTargets, { system: "mailpit", endpoint: new URL(mail).host }],
    })
    const from = "service@example.test"
    const to = "customer@example.test"
    const subject = `Packed message ${suffix}`
    const manifest = defineManifest("mail", (m) => {
      m.entry("mail", resource("mail", "messages"), { id: expr.generated(), from, to: [to], subject })
    })
    const now = () => Instant.fromEpochMilliseconds(Date.now())
    const start = now()
    await seam.setup(manifest)
    assert.equal((await seam.verify(manifest, { window: { start, end: now() } })).passed, false)
    await post(`${mail}/api/v1/send`, { From: { Email: from }, To: [{ Email: to }], Subject: subject })
    await seam.assert(manifest, { window: { start, end: now() } })
    console.log("Packed Mailpit fixture exclusion and application evidence passed.")
  }
}
