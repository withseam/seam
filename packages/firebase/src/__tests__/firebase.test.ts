import { afterEach, describe, expect, test, vi } from "vitest"
import {
  Bytes,
  Instant,
  createSeam,
  defineManifest,
  expr,
  resource,
  type SeamValue,
} from "@withseam/core"
import { firebaseAuthStore, firestoreStore } from "../index.js"

describe("Firebase Auth diagnostics and evidence", () => {
  const secret = "synthetic-test-password"
  const user = { uid: "fixture-user", email: "fixture@example.test" }
  const auth = () => firebaseAuthStore({ url: "http://emulator.invalid", projectId: "seam-test" })
  afterEach(() => vi.unstubAllGlobals())

  test("a create error does not expose a server's echo of the password", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json({ error: { message: `failed while creating ${secret}` } }, { status: 400 }),
    )
    await expect(auth().materialize("users", { ...user, password: secret })).rejects.toMatchObject({
      message: "[@withseam/firebase] create user failed: HTTP 400",
    })
  })

  test("a failed password check does not expose a server's echo of credentials", async () => {
    vi.stubGlobal("fetch", async (url: string) =>
      url.includes("accounts:lookup")
        ? Response.json({ users: [{ localId: user.uid, email: user.email }] })
        : Response.json({ error: { message: `upstream repeated ${secret}` } }, { status: 503 }),
    )
    await expect(
      auth().checkSecret!("users", { uid: user.uid }, "password", secret),
    ).rejects.toMatchObject({
      message: "[@withseam/firebase] the password check failed: 503",
    })
  })

  test("a response without list evidence cannot establish absence", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ status: "ok" }))
    const seam = createSeam({ stores: { auth: auth() } })
    const noUsers = defineManifest("no users", (m) => m.absent(resource("auth", "users"), {}))
    await expect(seam.verify(noUsers)).rejects.toThrow(/incomplete listing/)
  })

  test.each([
    ["a null timestamp", { createdAt: null }],
    ["an empty timestamp", { createdAt: "" }],
    ["a numeric user ID", { localId: 7 }],
    ["a string where a Boolean is expected", { disabled: "false" }],
  ])("%s is not valid user evidence", async (_label, received) => {
    vi.stubGlobal("fetch", async () =>
      Response.json({ userInfo: [{ localId: user.uid, createdAt: "0", ...received }] }),
    )
    const seam = createSeam({ stores: { auth: auth() } })
    const created = defineManifest("user created at the epoch", (m) =>
      m.entry("user", resource("auth", "users"), {
        uid: expr.generated(),
        createdAt: Instant.fromEpochMilliseconds(0),
      }),
    )
    await expect(seam.verify(created)).rejects.toThrow(/invalid user record/)
  })
})

describe("project and database ids", () => {
  test("an id that would change the request path is refused (ADR 0017)", () => {
    const projectId = "demo-test/../../projects/prod"
    expect(() => firestoreStore({ url: "http://x", projectId, collections: ["a"] })).toThrow(
      /not a valid id/,
    )
    expect(() => firebaseAuthStore({ url: "http://x", projectId })).toThrow(/not a valid id/)
    expect(() =>
      firestoreStore({
        url: "http://x",
        projectId: "demo-test",
        database: "../x",
        collections: ["a"],
      }),
    ).toThrow(/not a valid id/)
  })

  test("the names the guard sees are the paths the requests use", async () => {
    const docs = firestoreStore({ url: "http://x", projectId: "demo-test", collections: ["a"] })
    expect(await docs.target()).toMatchObject({ names: ["projects/demo-test/databases/(default)"] })
    const auth = firebaseAuthStore({ url: "http://x", projectId: "demo-test" })
    expect(await auth.target()).toMatchObject({ names: ["projects/demo-test"] })
  })
})

describe("Firestore resource paths", () => {
  const options = { url: "http://emulator.invalid", projectId: "seam-test" }
  const root = "projects/seam-test/databases/(default)/documents"
  afterEach(() => vi.unstubAllGlobals())

  test("verification refuses a malformed path before it can read another collection", async () => {
    const collection = "archive/../profiles"
    const request = vi.fn(async (url: string) => {
      expect(new Request(url).url).toBe(`${options.url}/v1/${root}/profiles/kim`)
      return Response.json({ name: `${root}/profiles/kim` })
    })
    vi.stubGlobal("fetch", request)
    const manifest = defineManifest("profile", (m) =>
      m.entry("kim", resource("db", collection), { id: "kim" }),
    )
    await expect(async () => {
      const db = firestoreStore({ ...options, collections: [collection] })
      return createSeam({ stores: { db } }).verify(manifest)
    }).rejects.toThrow(/invalid collection path/)
    expect(request).not.toHaveBeenCalled()
  })

  test.each(["", "/profiles", "profiles/", "profiles/kim", "profiles//notes", "__reserved__"])(
    "rejects an invalid collection path (%j)",
    (collection) => {
      expect(() => firestoreStore({ ...options, collections: [collection] })).toThrow(
        /invalid collection path/,
      )
    },
  )

  test.each(["", ".", "..", "nested/id", "__reserved__"])(
    "rejects a document id that does not identify one document (%j)",
    async (id) => {
      const request = vi.fn()
      vi.stubGlobal("fetch", request)
      const db = firestoreStore({ ...options, collections: ["profiles"] })
      await expect(db.discover("profiles", [{ id }])).rejects.toThrow(/invalid document id/)
      await expect(db.materialize("profiles", { id })).rejects.toThrow(/invalid document id/)
      expect(request).not.toHaveBeenCalled()
    },
  )

  test.each(["会議 5.1%", "__id123__"])(
    "reads a valid document id (%j) in a subcollection",
    async (id) => {
      const collection = "work space/team/記録"
      const request = vi.fn(async () => Response.json({ name: `${root}/${collection}/${id}` }))
      vi.stubGlobal("fetch", request)
      const db = firestoreStore({ ...options, collections: [collection] })
      await expect(db.discover(collection, [{ id }])).resolves.toEqual([{ id }])
      expect(request).toHaveBeenCalledWith(
        `${options.url}/v1/${root}/work%20space/team/%E8%A8%98%E9%8C%B2/${encodeURIComponent(id)}`,
        expect.any(Object),
      )
    },
  )
})

describe("Firestore discovery evidence", () => {
  const root = "projects/seam-test/databases/(default)/documents"
  const profiles = resource("db", "profiles")
  const profile = defineManifest("profile", (m) => m.entry("kim", profiles, { id: "kim" }))
  const noKim = defineManifest("no profile", (m) => m.absent(profiles, { id: "kim" }))
  const empty = defineManifest("empty profiles", (m) => m.absent(profiles, {}))
  function createTestSeam() {
    const db = firestoreStore({
      url: "http://emulator.invalid",
      projectId: "seam-test",
      collections: ["profiles"],
    })
    return createSeam({ stores: { db } })
  }
  afterEach(() => vi.unstubAllGlobals())

  test.each([
    "projects/other-project/databases/(default)/documents/profiles/kim",
    "projects/seam-test/databases/other-database/documents/profiles/kim",
    `${root}/archive/kim`,
    `${root}/profiles/team/archived/kim`,
  ])("refuses a same-id document from another resource (%s)", async (name) => {
    vi.stubGlobal("fetch", async () => Response.json({ name }))
    await expect(createTestSeam().verify(profile)).rejects.toThrow(/unexpected document name/)
  })

  test("a wrong document in a direct response does not prove absence", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ name: `${root}/profiles/lee` }))
    await expect(createTestSeam().verify(noKim)).rejects.toThrow(/unexpected document id/)
  })

  test("a foreign document in a list does not contribute to a match", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json({
        documents: [{ name: `${root}/archive/kim`, fields: { label: { stringValue: "Kim" } } }],
      }),
    )
    const candidate = defineManifest("profile", (m) => m.entry("kim", profiles, { label: "Kim" }))
    await expect(createTestSeam().verify(candidate)).rejects.toThrow(/unexpected document name/)
  })

  test.each([
    { error: { message: "upstream unavailable" } },
    { documents: null },
    { nextPageToken: false },
    { documents: {} },
  ])("a malformed list response does not prove absence (%j)", async (page) => {
    vi.stubGlobal("fetch", async () => Response.json(page))
    await expect(createTestSeam().verify(empty)).rejects.toThrow(/invalid document list/)
  })

  test("a malformed collection probe cannot corroborate a missing document", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(Response.json({ error: { message: "upstream unavailable" } }))
    vi.stubGlobal("fetch", fetch)
    await expect(createTestSeam().verify(noKim)).rejects.toThrow(/invalid document list/)
  })

  test("a document named by the collection probe contradicts a missing response", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(Response.json({ documents: [{ name: `${root}/profiles/kim` }] }))
    vi.stubGlobal("fetch", fetch)
    await expect(createTestSeam().verify(noKim)).rejects.toThrow(/missing document appeared/)
  })

  test("a repeated pagination token does not prove that the list is complete", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ nextPageToken: "same" }))
      .mockResolvedValueOnce(Response.json({ nextPageToken: "same" }))
      .mockResolvedValueOnce(Response.json({}))
    vi.stubGlobal("fetch", fetch)
    await expect(createTestSeam().verify(empty)).rejects.toThrow(/repeated document list token/)
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  test.each([{}, { documents: [] }, { nextPageToken: "" }])(
    "an empty collection can prove absence (%j)",
    async (page) => {
      vi.stubGlobal("fetch", async () => Response.json(page))
      await expect(createTestSeam().verify(empty)).resolves.toMatchObject({ passed: true })
    },
  )
})

describe("Firestore value evidence", () => {
  const profiles = resource("db", "profiles")
  afterEach(() => vi.unstubAllGlobals())

  async function verify(value: unknown, expected: SeamValue) {
    const db = firestoreStore({
      url: "http://emulator.invalid",
      projectId: "seam-test",
      collections: ["profiles"],
    })
    vi.stubGlobal("fetch", async () =>
      Response.json({
        name: "projects/seam-test/databases/(default)/documents/profiles/kim",
        fields: { datum: value },
      }),
    )
    const manifest = defineManifest("profile", (m) =>
      m.entry("kim", profiles, { id: "kim", datum: expected }),
    )
    return createSeam({ stores: { db } }).verify(manifest)
  }

  const invalid: { value: unknown; expected: SeamValue }[] = [
    { value: { doubleValue: null }, expected: 0 },
    { value: { doubleValue: false }, expected: 0 },
    { value: { doubleValue: " " }, expected: 0 },
    { value: { doubleValue: "0x2a" }, expected: 42 },
    { value: { doubleValue: "Infinity" }, expected: 0 },
    { value: { doubleValue: 0, stringValue: "another variant" }, expected: 0 },
    { value: { nullValue: false }, expected: null },
    { value: { booleanValue: "true" }, expected: "true" },
    { value: { stringValue: 42 }, expected: 42 },
    { value: { integerValue: " " }, expected: 0n },
    { value: { integerValue: 0 }, expected: 0n },
    { value: { integerValue: "9223372036854775808" }, expected: 9223372036854775808n },
    { value: { bytesValue: "/x==" }, expected: new Bytes([255]) },
    { value: { arrayValue: { values: null } }, expected: [] },
    { value: { arrayValue: { values: [{ doubleValue: null }] } }, expected: [0] },
    { value: { mapValue: { fields: [] } }, expected: {} },
    { value: { mapValue: { fields: { score: { doubleValue: null } } } }, expected: { score: 0 } },
    { value: { timestampValue: "2026-02-30T00:00:00Z" }, expected: null },
  ]

  test.each(invalid)("refuses malformed value evidence: $value", async ({ value, expected }) => {
    await expect(verify(value, expected)).rejects.toThrow(/profiles\/kim\.datum.*invalid Firestore/)
  })

  test("preserves emitted scalars and omitted fields on empty containers", async () => {
    const value = {
      mapValue: {
        fields: {
          zero: { doubleValue: 0 },
          min: { integerValue: "-9223372036854775808" },
          max: { integerValue: "9223372036854775807" },
          flag: { booleanValue: false },
          nil: { nullValue: null },
          at: { timestampValue: "2026-02-28T00:00:00.000001Z" },
          text: { stringValue: "" },
          data: { bytesValue: "/w==" },
          array: { arrayValue: {} },
          map: { mapValue: {} },
        },
      },
    }
    await expect(
      verify(value, {
        zero: 0,
        min: -9223372036854775808n,
        max: 9223372036854775807n,
        flag: false,
        nil: null,
        at: Instant.parse("2026-02-28T00:00:00.000001Z"),
        text: "",
        data: new Bytes([255]),
        array: [],
        map: {},
      }),
    ).resolves.toMatchObject({ passed: true })
  })
})
