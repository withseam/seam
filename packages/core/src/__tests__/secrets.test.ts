import { describe, expect, test } from "vitest"
import {
  createSeam,
  defineManifest,
  expr,
  memoryStore,
  resource,
  type StoreAdapter,
} from "../index.js"

/** A store that keeps passwords privately and only answers "does it match?". */
function withSecrets(checkable = true) {
  const db = memoryStore({ users: { key: ["id"], generated: ["id"], secrets: ["password"] } })
  const passwords = new Map<unknown, unknown>()
  const store: StoreAdapter = {
    target: async () => ({ kind: "memory" as const }),
    resources: db.resources,
    discover: (r, f) => db.discover(r, f),
    async materialize(resource, { password, ...values }) {
      const row = db.insert(resource, values)
      passwords.set(row.id, password)
      return row
    },
    ...(checkable
      ? {
          checkSecret: async (_r: string, location: { id?: unknown }, _f: string, value: unknown) =>
            passwords.get(location.id) === value,
        }
      : {}),
  }
  return { db, store, passwords }
}

const manifest = (password: string) =>
  defineManifest("s", (s) =>
    s.entry("u", resource("db", "users"), {
      id: expr.generated(),
      email: "a@example.test",
      password,
    }),
  )

describe("secret fields are written by setup, checked by the store, never observed", () => {
  test("a secret cannot be a key, since the snapshot records locations", async () => {
    const db = memoryStore({ users: { key: ["password"], secrets: ["password"] } })
    const seam = createSeam({ stores: { db: { ...db, checkSecret: async () => true } } })
    const state = defineManifest("s", (s) =>
      s.entry("u", resource("db", "users"), { name: "Kim", password: "private" }),
    )
    await expect(seam.setup(state)).rejects.toThrow(/secret field.*key/)
    expect(db.all("users")).toEqual([])
  })

  test("a secret cannot supply a reference even if the adapter returns it", async () => {
    const db = memoryStore({
      users: { key: ["id"], secrets: ["password"] },
      notes: { key: ["id"] },
    })
    db.insert("users", { id: 1, password: "private" })
    db.insert("notes", { id: 2, text: "private" })
    const seam = createSeam({ stores: { db: { ...db, checkSecret: async () => true } } })
    const state = defineManifest("s", (s) => {
      const user = s.entry("u", resource("db", "users"), { id: 1 })
      s.entry("n", resource("db", "notes"), { id: 2, text: expr.ref(user, "password") })
    })
    await expect(seam.verify(state)).rejects.toThrow(/cannot reference the secret field/)
  })

  test("round trip, without the secret in any observation", async () => {
    const { store } = withSecrets()
    const seam = createSeam({ stores: { db: store } })
    const fixture = await seam.setup(manifest("s3cret"))
    expect(fixture.entries.u!.fields).not.toHaveProperty("password")
    const result = await seam.verify(manifest("s3cret"))
    expect(result.failures).toEqual([])
    expect(result.snapshot.entries.u!.fields).not.toHaveProperty("password")
  })

  test("another secret fails, and the store changing it is caught by setup's own check", async () => {
    const { store, passwords } = withSecrets()
    const seam = createSeam({ stores: { db: store } })
    await seam.setup(manifest("s3cret"))
    expect((await seam.verify(manifest("other"))).failures.map((f) => f.kind)).toEqual([
      "cell_mismatch",
    ])
    const lossy: StoreAdapter = {
      ...store,
      async materialize(r, v) {
        const row = await store.materialize(r, v)
        passwords.set(row.id, "changed")
        return row
      },
    }
    await expect(createSeam({ stores: { db: lossy } }).setup(manifest("x"))).rejects.toMatchObject({
      name: "SetupError",
      failures: [{ message: expect.stringMatching(/secret field does not match/) }],
    })
  })

  test("a secret the store cannot check is refused before any I/O", async () => {
    const { store, db } = withSecrets(false)
    await expect(createSeam({ stores: { db: store } }).setup(manifest("s3cret"))).rejects.toThrow(
      /cannot check/,
    )
    expect(db.all("users")).toEqual([])
  })

  test("a store with secrets but no checkSecret is refused even when the secret is omitted", async () => {
    const { store } = withSecrets(false)
    const seam = createSeam({ stores: { db: store } })
    const noSecret = defineManifest("s", (s) =>
      s.entry("u", resource("db", "users"), { id: expr.generated(), email: "a@x.test" }),
    )
    await expect(seam.verify(noSecret)).rejects.toThrow(
      /declares secret fields, but the store cannot check them/,
    )
    const constraintOnly = defineManifest("s", (s) =>
      s.absent(resource("db", "users"), { email: "a@x.test" }),
    )
    await expect(seam.verify(constraintOnly)).rejects.toThrow(/cannot check them/)
  })
})
