/**
 * Listing and secret-check fidelity probes for @withseam/firebase.
 */

import { createServer } from "node:http"
import { beforeEach, describe, expect, test } from "vitest"
import { SetupError, createSeam, defineManifest, expr, resource } from "@withseam/core"

// Firebase "demo-" projects exist only in the emulator; allowed explicitly (ADR 0017).
const emulatorProjects = [{ names: /^projects\/demo-[a-z0-9-]+(\/databases\/\(default\))?$/ }]
import { firebaseAuthStore, firestoreStore } from "../index.js"
import { resetEmulators } from "./reset-emulators.js"

const firestoreUrl = process.env.SEAM_TEST_FIRESTORE_URL
const authUrl = process.env.SEAM_TEST_FIREBASE_AUTH_URL
if ((!firestoreUrl || !authUrl) && process.env.SEAM_REQUIRE_INTEGRATION === "1") {
  throw new Error("[test] Firestore and Firebase Auth emulators are required")
}

describe.skipIf(!firestoreUrl || !authUrl)("Firebase adapters audit", () => {
  const projectId = "demo-seam-audit"
  let docs: ReturnType<typeof firestoreStore>
  let auth: ReturnType<typeof firebaseAuthStore>
  beforeEach(async () => {
    docs = firestoreStore({ url: firestoreUrl!, projectId, collections: ["many"] })
    auth = firebaseAuthStore({ url: authUrl!, projectId })
    await resetEmulators(firestoreUrl!, authUrl!, projectId)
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

  test("a user listing that reaches its cap is refused; below it, it is read", async () => {
    const url = `${authUrl}/identitytoolkit.googleapis.com/v1/projects/${projectId}/accounts`
    for (let i = 0; i < 6; i++) {
      await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer owner" },
        body: JSON.stringify({ email: `u${i}@example.test` }),
      })
    }
    const capped = firebaseAuthStore({ url: authUrl!, projectId, listingCap: 6 })
    await expect(capped.discover("users", [{}])).rejects.toThrow(/may be truncated/)
    const roomy = firebaseAuthStore({ url: authUrl!, projectId, listingCap: 7 })
    expect(await roomy.discover("users", [{}])).toHaveLength(6)
  })

  test("a sign-in failure that is not a wrong password throws, never reads as a mismatch", async () => {
    // A service that lists one user and answers every sign-in with a 503.
    const fake = createServer((request, response) => {
      const user = { localId: "u1", email: "a@example.test" }
      if (request.url?.includes("accounts:query") || request.url?.includes("accounts:lookup")) {
        response.writeHead(200, { "content-type": "application/json" })
        response.end(JSON.stringify({ userInfo: [user], users: [user] }))
      } else response.writeHead(503).end("unavailable")
    })
    await new Promise<void>((resolve) => fake.listen(0, "127.0.0.1", resolve))
    const { port } = fake.address() as { port: number }
    try {
      const store = firebaseAuthStore({ url: `http://127.0.0.1:${port}`, projectId })
      await expect(store.checkSecret!("users", { uid: "u1" }, "password", "pw")).rejects.toThrow(
        /the password check failed: 503/,
      )
    } finally {
      await new Promise((resolve) => fake.close(resolve))
    }
  })

  test("a disabled user's password cannot be checked: refused, never a mismatch", async () => {
    const seam = createSeam({ stores: { auth }, targets: emulatorProjects })
    const m = defineManifest("disabled", (s) =>
      s.entry("u", resource("auth", "users"), {
        uid: expr.generated(),
        email: "off@example.test",
        password: "correct horse",
        disabled: true,
      }),
    )
    // Sign-in refuses a disabled user, so the password cannot be checked:
    // setup refuses it explicitly instead of reporting a wrong password.
    await expect(seam.setup(m)).rejects.toMatchObject({
      name: "SetupError",
      cause: { message: expect.stringMatching(/password of a disabled user cannot be checked/) },
    })
  })

  test("a direct read of a missing database is an error, never an absent document", async () => {
    // Every request answers 404, as for a misnamed database.
    const fake = createServer((_, response) => response.writeHead(404).end("{}"))
    await new Promise<void>((resolve) => fake.listen(0, "127.0.0.1", resolve))
    const { port } = fake.address() as { port: number }
    try {
      const store = firestoreStore({
        url: `http://127.0.0.1:${port}`,
        projectId,
        database: "missing",
        collections: ["many"],
      })
      await expect(store.discover("many", [{ id: "d1" }])).rejects.toThrow()
    } finally {
      await new Promise((resolve) => fake.close(resolve))
    }
  })

  test("setup at the listing cap keeps the receipt of the user it created", async () => {
    const url = `${authUrl}/identitytoolkit.googleapis.com/v1/projects/${projectId}/accounts`
    for (let i = 0; i < 5; i++) {
      await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer owner" },
        body: JSON.stringify({ email: `u${i}@example.test` }),
      })
    }
    const capped = firebaseAuthStore({ url: authUrl!, projectId, listingCap: 6 })
    const m = defineManifest("sixth", (s) =>
      s.entry("u", resource("auth", "users"), {
        uid: expr.generated(),
        email: "sixth@example.test",
      }),
    )
    const error = await createSeam({ stores: { auth: capped }, targets: emulatorProjects })
      .setup(m)
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(SetupError)
    expect((error as SetupError).materialized.u?.location?.uid).toEqual(expect.any(String))
  })
})
