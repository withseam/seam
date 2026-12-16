import { beforeEach, describe, expect, test } from "vitest"
import { Bytes, Instant, createSeam, defineManifest, expr, resource, type Seam } from "@withseam/core"
import { resourceConformanceSuite } from "@withseam/core/testkit"

// Firebase "demo-" projects exist only in the emulator; allowed explicitly (ADR 0017).
const emulatorProjects = [{ names: /^projects\/demo-[a-z0-9-]+(\/databases\/\(default\))?$/ }]
import { firebaseAuthStore, firestoreStore } from "../index.js"
import { resetEmulators } from "./reset-emulators.js"

const firestoreUrl = process.env.SEAM_TEST_FIRESTORE_URL
const authUrl = process.env.SEAM_TEST_FIREBASE_AUTH_URL
if ((!firestoreUrl || !authUrl) && process.env.SEAM_REQUIRE_INTEGRATION === "1") {
  throw new Error(
    "[test] Firestore and Firebase Auth emulators (SEAM_TEST_FIRESTORE_URL, SEAM_TEST_FIREBASE_AUTH_URL) are required",
  )
}

const users = resource("auth", "users")
const profiles = resource("docs", "profiles")

describe.skipIf(!firestoreUrl || !authUrl)("Firestore and Firebase Auth adapters", () => {
  const projectId = "demo-seam"
  // Built in a hook: a skipped suite's body still runs, and has no URLs.
  let docs: ReturnType<typeof firestoreStore>
  let auth: ReturnType<typeof firebaseAuthStore>
  let seam: Seam
  beforeEach(async () => {
    docs = firestoreStore({ url: firestoreUrl!, projectId, collections: ["profiles", "orders"] })
    auth = firebaseAuthStore({ url: authUrl!, projectId })
    await resetEmulators(firestoreUrl!, authUrl!, projectId)
    seam = createSeam({ stores: { docs, auth }, targets: emulatorProjects })
  })

  const post = async (url: string, body: unknown) => {
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer owner" },
      body: JSON.stringify(body),
    })
    expect(response.ok).toBe(true)
  }

  resourceConformanceSuite(
    "Firestore documents",
    {
      store: () => docs,
      resource: "profiles",
      targets: emulatorProjects,
      where: { plan: "free" },
      fixture: { plan: "free", displayName: "Expected" },
      changed: { displayName: "Changed" },
      extra: { displayName: "Extra" },
      async insert({ plan, displayName }) {
        await post(
          `${firestoreUrl}/v1/projects/${projectId}/databases/(default)/documents/profiles`,
          {
            fields: { plan: { stringValue: plan }, displayName: { stringValue: displayName } },
          },
        )
      },
    },
    { describe, test },
  )

  resourceConformanceSuite(
    "Firebase Auth users",
    {
      store: () => auth,
      resource: "users",
      targets: emulatorProjects,
      where: {},
      fixture: {
        email: "conformance@example.test",
        displayName: "Expected",
        password: "conformance password",
      },
      changed: { displayName: "Changed" },
      extra: { email: "extra@example.test" },
      async insert(values) {
        await post(
          `${authUrl}/identitytoolkit.googleapis.com/v1/projects/${projectId}/accounts`,
          values,
        )
      },
    },
    { describe, test },
  )

  const registered = defineManifest("registered", (s) => {
    const user = s.entry("user", users, {
      uid: expr.generated(),
      email: "kim@example.test",
      displayName: "Kim",
      password: "correct horse",
    })
    const profile = s.entry("profile", profiles, {
      id: expr.ref(user, "uid"),
      plan: "free",
      credits: 10n,
      ratio: 0.5,
      since: Instant.parse("2026-01-01T00:00:00.123456Z"),
      avatar: new Bytes([1, 2, 255]),
      tags: ["a", "b"],
      address: { city: "Tokyo", zip: null },
    })
    s.complete(profiles, { plan: "free" })
    return { profile }
  })

  test("setup and verification round-trip, with a cross-store reference to the uid", async () => {
    const fixture = await seam.setup(registered)
    const uid = fixture.entries.user!.fields.uid!.value
    expect(fixture.entries.profile!.location).toEqual({ id: uid })
    expect(fixture.entries.user!.fields).not.toHaveProperty("password")
    const result = await seam.verify(registered)
    expect(result.failures).toEqual([])
    expect(result.snapshot.entries.user!.fields).not.toHaveProperty("password")
  })

  test("the password is checked by signing in: another password fails", async () => {
    await seam.setup(registered)
    const otherPassword = defineManifest("registered", (s) => {
      s.entry("user", users, {
        uid: expr.generated(),
        email: "kim@example.test",
        displayName: "Kim",
        password: "wrong",
      })
    })
    const result = await seam.verify(otherPassword)
    expect(result.failures.map((f) => [f.path, f.kind])).toEqual([["user", "cell_mismatch"]])
  })

  test("Firestore values are lossless: an int64 is not a double", async () => {
    await seam.setup(registered)
    const asDouble = registered.extend("asDouble", (s) =>
      s.update(registered.handles.profile, { credits: 10 }),
    )
    const result = await seam.verify(asDouble)
    // The failed profile no longer accounts for its document, so the complete
    // scope reports it too (ADR 0010 §7).
    expect(result.failures.map((f) => f.path)).toEqual([
      "profile.credits",
      "complete(docs.profiles)",
    ])
  })

  test("an extra document in a complete scope fails", async () => {
    await seam.setup(registered)
    await docs.materialize("orders", { id: "o1" }) // another collection: not in scope
    await docs.materialize("profiles", { id: "intruder", plan: "free" })
    expect((await seam.verify(registered)).failures.map((f) => f.kind)).toEqual(["unexpected"])
  })

  test("a secret field must be a literal", async () => {
    // A handle names only an entry already declared, so the reference is to another user.
    const manifest = defineManifest("s", (s) => {
      const other = s.entry("v", users, { uid: expr.generated(), email: "y@example.test" })
      s.entry("u", users, {
        uid: expr.generated(),
        email: "x@example.test",
        password: expr.ref(other, "email"),
      })
    })
    await expect(seam.verify(manifest)).rejects.toThrow(/secret field can only hold a literal/)
  })
})
