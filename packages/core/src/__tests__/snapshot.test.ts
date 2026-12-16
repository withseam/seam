import { expect, expectTypeOf, test } from "vitest"
import {
  createSeam,
  defineManifest,
  defineStore,
  expr,
  memoryStore,
  resourceType,
} from "../index.js"

const db = defineStore("db", {
  users: resourceType<
    {
      id: number
      name: string
      note: string | null
      nickname: string
      password: string
    },
    "id"
  >(),
})

test("reading a bound entry preserves type, null, provenance and missing fields without revealing secrets", async () => {
  const memory = memoryStore({ users: { key: ["id"], generated: ["id"], secrets: ["password"] } })
  const store = {
    ...memory,
    checkSecret: async (
      _resource: string,
      location: { id?: unknown },
      _field: string,
      value: unknown,
    ) => memory.all("users").some((row) => row.id === location.id && row.password === value),
  }
  const seam = createSeam({ stores: { db: store } })
  const manifest = defineManifest("signup", (m) => ({
    user: m.entry("user", db.users, {
      id: expr.generated(),
      name: "Kim",
      note: null,
      password: "private",
    }),
  }))
  const { user } = manifest.handles
  const snapshot = await seam.setup(manifest)
  const id = snapshot.get(user, "id")
  expect(id).toEqual({ status: "observed", value: 1, provenance: "materialized" })
  if (id.status === "observed") expectTypeOf(id.value).toEqualTypeOf<number>()
  const note = snapshot.get(user, "note")
  expect(note).toEqual({ status: "observed", value: null, provenance: "materialized" })
  if (note.status === "observed") expectTypeOf(note.value).toEqualTypeOf<string | null>()
  expect(snapshot.get(user, "nickname")).toEqual({ status: "unobserved" })
  expect(snapshot.get(user, "password")).toEqual({ status: "secret" })
  expect(JSON.stringify(snapshot)).not.toContain("private")

  const foreign = defineManifest("other", (m) => ({
    user: m.entry("user", db.users, { id: 1, name: "Kim" }),
  }))
  expect(snapshot.get(foreign.handles.user, "id")).toEqual({ status: "absent" })
  expect(snapshot.get({ ...user }, "id")).toEqual({ status: "absent" })
  const wrongField = () => {
    // @ts-expect-error a field that the resource does not declare
    snapshot.get(user, "unknown")
  }
  void wrongField

  const next = manifest.extend("renamed", (m) => m.update(user, { name: "Kim Lee" }))
  memory.update("users", { id: 1 }, { name: "Kim Lee" })
  const observed = await seam.verify(next, { before: snapshot })
  expect(observed.snapshot.get(user, "name")).toEqual({
    status: "observed",
    value: "Kim Lee",
    provenance: "observed",
  })
  memory.delete("users", { id: 1 })
  expect((await seam.verify(next, { before: snapshot })).snapshot.get(user, "name")).toEqual({
    status: "absent",
  })
})

test("a satisfied verification can have a handle whose identity is ambiguous", async () => {
  const dbStore = memoryStore({ users: { key: ["id"] } })
  dbStore.insert("users", { id: 1, name: "Kim" })
  dbStore.insert("users", { id: 2, name: "Kim" })
  const manifest = defineManifest("user", (m) => ({
    user: m.entry("u", db.users, { name: "Kim" }),
  }))
  const { passed, snapshot } = await createSeam({ stores: { db: dbStore } }).verify(manifest)
  expect(passed).toBe(true)
  expect(snapshot.get(manifest.handles.user, "id")).toEqual({ status: "ambiguous" })
})
