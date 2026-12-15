/**
 * Listing and secret-check fidelity probes for seam-firebase.
 */

import { beforeEach, describe, expect, test } from "vitest"
import { createSeam, defineManifest, expr } from "seam-core"
import {
  firebaseAuthStore,
  firestoreStore,
  type FirebaseAuthStore,
  type FirestoreStore,
} from "../index.js"

const firestoreUrl = process.env.SEAM_TEST_FIRESTORE_URL
const authUrl = process.env.SEAM_TEST_FIREBASE_AUTH_URL
if ((!firestoreUrl || !authUrl) && process.env.SEAM_REQUIRE_INTEGRATION === "1") {
  throw new Error("[test] Firestore and Firebase Auth emulators are required")
}

describe.skipIf(!firestoreUrl || !authUrl)("Firebase adapters audit", () => {
  const projectId = "demo-seam-audit"
  let docs: FirestoreStore
  let auth: FirebaseAuthStore
  beforeEach(async () => {
    docs = firestoreStore({ url: firestoreUrl!, projectId, collections: ["many"] })
    auth = firebaseAuthStore({ url: authUrl!, projectId })
    await docs.clear()
    await auth.clear()
  })

  test("guard: a collection listing reads every page (more than one 300-document page)", async () => {
    const base = `${firestoreUrl}/v1/projects/${projectId}/databases/(default)/documents`
    const writes = Array.from({ length: 650 }, (_, i) => ({
      update: {
        name: `projects/${projectId}/databases/(default)/documents/many/d${i}`,
        fields: {},
      },
    }))
    for (let i = 0; i < writes.length; i += 300) {
      const r = await fetch(`${base}:commit`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer owner" },
        body: JSON.stringify({ writes: writes.slice(i, i + 300) }),
      })
      expect(r.ok).toBe(true)
    }
    expect(await docs.discover("many", [{}])).toHaveLength(650)
  }, 60_000)

  test("guard: the user listing returns more than 500 users (emulator)", async () => {
    const url = `${authUrl}/identitytoolkit.googleapis.com/v1/projects/${projectId}/accounts`
    for (let i = 0; i < 520; i++) {
      await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer owner" },
        body: JSON.stringify({ email: `u${i}@example.test` }),
      })
    }
    expect(await auth.discover("users", [{}])).toHaveLength(520)
  }, 120_000)

  test("a disabled user's password cannot be checked: refused, never a mismatch", async () => {
    const seam = createSeam({ stores: { auth } })
    const m = defineManifest("disabled", (s) =>
      s.entry("u", "auth", "users", {
        uid: expr.generated(),
        email: "off@example.test",
        password: "correct horse",
        disabled: true,
      }),
    )
    // Sign-in refuses a disabled user, so the password cannot be checked:
    // setup refuses it explicitly instead of reporting a wrong password.
    await expect(seam.setup(m)).rejects.toThrow(/password of a disabled user cannot be checked/)
  })
})
