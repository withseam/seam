import { describe, expect, test } from "vitest"
import { createSeam, defineState, expr, memoryStore, type StoreAdapter } from "../index.js"

/** A store that keeps passwords privately and only answers "does it match?". */
function withSecrets(checkable = true) {
  const db = memoryStore({ users: { key: ["id"], generated: ["id"], secrets: ["password"] } })
  const passwords = new Map<unknown, unknown>()
  const store: StoreAdapter = {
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

const state = (password: string) =>
  defineState("s", (s) =>
    s.entry("u", "db", "users", { id: expr.generated(), email: "a@example.test", password }),
  )

describe("secret fields are written by setup, checked by the store, never observed", () => {
  test("round trip, without the secret in any observation", async () => {
    const { store } = withSecrets()
    const seam = createSeam({ stores: { db: store } })
    const fixture = await seam.setup(state("s3cret"))
    expect(fixture.entries.u!.fields).not.toHaveProperty("password")
    const result = await seam.verify(state("s3cret"))
    expect(result.failures).toEqual([])
    expect(result.snapshot.entries.u!.fields).not.toHaveProperty("password")
  })

  test("another secret fails, and the store changing it is caught by setup's own check", async () => {
    const { store, passwords } = withSecrets()
    const seam = createSeam({ stores: { db: store } })
    await seam.setup(state("s3cret"))
    expect((await seam.verify(state("other"))).failures.map((f) => f.kind)).toEqual([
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
    await expect(createSeam({ stores: { db: lossy } }).setup(state("x"))).rejects.toThrow(
      /secret field does not match/,
    )
  })

  test("a secret the store cannot check is refused before any I/O", async () => {
    const { store, db } = withSecrets(false)
    await expect(createSeam({ stores: { db: store } }).setup(state("s3cret"))).rejects.toThrow(
      /cannot check/,
    )
    expect(db.all("users")).toEqual([])
  })

  test("a store with secrets but no checkSecret is refused even when the secret is omitted", async () => {
    const { store } = withSecrets(false)
    const seam = createSeam({ stores: { db: store } })
    const noSecret = defineState("s", (s) =>
      s.entry("u", "db", "users", { id: expr.generated(), email: "a@x.test" }),
    )
    await expect(seam.verify(noSecret)).rejects.toThrow(
      /declares secret fields, but the store cannot check them/,
    )
    const constraintOnly = defineState("s", (s) => s.absent("db", "users", { email: "a@x.test" }))
    await expect(seam.verify(constraintOnly)).rejects.toThrow(/cannot check them/)
  })
})
