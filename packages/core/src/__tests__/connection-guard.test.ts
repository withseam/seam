/** The connection guard (ADR 0017): no run touches a target the sandbox does not allow. */

import { describe, expect, test } from "vitest"
import {
  createSandbox,
  createSeam,
  defineManifest,
  expr,
  memoryStore,
  testTargets,
  resource,
  type StoreAdapter,
  type StoreTarget,
} from "../index.js"

const manifest = defineManifest("m", (s) =>
  s.entry("x", resource("db", "rows"), { id: expr.generated(), v: 1 }),
)

/** A memory store that claims an external target and counts its I/O. */
function external(target: StoreTarget | (() => Promise<StoreTarget>)) {
  const db = memoryStore({ rows: { key: ["id"], generated: ["id"] } })
  const io = { reads: 0, writes: 0, targets: 0 }
  const store: StoreAdapter = {
    resources: db.resources,
    target: async () => {
      io.targets++
      return typeof target === "function" ? target() : target
    },
    materialize: async (r, v) => (io.writes++, db.materialize(r, v)),
    discover: async (r, f) => (io.reads++, db.discover(r, f)),
  }
  return { store, io }
}
const pg = (names: string[], endpoint = "127.0.0.1:5432"): StoreTarget => ({
  kind: "external",
  system: "postgresql",
  endpoint,
  names,
  storage: names.map((partition) => ({ domain: endpoint, partition })),
})

describe("the connection guard", () => {
  test("a memory store needs no configuration", async () => {
    const db = memoryStore({ rows: { key: ["id"], generated: ["id"] } })
    await expect(createSeam({ stores: { db } }).setup(manifest)).resolves.toBeDefined()
  })

  test("a test database is allowed by default", async () => {
    for (const name of ["seam_test", "test", "app-test-2", "e2e_tests"]) {
      const { store } = external(pg([name]))
      await expect(createSeam({ stores: { db: store } }).setup(manifest)).resolves.toBeDefined()
    }
  })

  test("a production database on a loopback address is refused before any I/O", async () => {
    // A proxy or tunnel makes production answer on 127.0.0.1: the host proves nothing.
    for (const name of ["app", "app_production", "latest", "contest", "testdb"]) {
      const { store, io } = external(pg([name]))
      const seam = createSeam({ stores: { db: store } })
      await expect(seam.setup(manifest)).rejects.toThrow(/do not allow/)
      await expect(seam.verify(manifest)).rejects.toThrow(/do not allow/)
      expect(io).toMatchObject({ reads: 0, writes: 0 })
    }
  })

  test("every name must be a test name", async () => {
    const { store, io } = external(pg(["seam_test", "billing"]))
    await expect(createSeam({ stores: { db: store } }).verify(manifest)).rejects.toThrow(/billing/)
    expect(io.reads).toBe(0)
  })

  test("a target without names is refused by default and allowed by an explicit pattern", async () => {
    const mailbox: StoreTarget = {
      kind: "external",
      system: "mailpit",
      endpoint: "127.0.0.1:8025",
      names: [],
      storage: [{ domain: "127.0.0.1:8025", partition: "messages" }],
    }
    const refused = external(mailbox)
    await expect(createSeam({ stores: { db: refused.store } }).setup(manifest)).rejects.toThrow(
      /no identifiable names/,
    )
    expect(refused.io.writes).toBe(0)
    // A names pattern never matches a target without names.
    const named = external(mailbox)
    await expect(
      createSeam({ stores: { db: named.store }, targets: [{ names: /.*/ }] }).setup(manifest),
    ).rejects.toThrow(/do not allow/)
    const allowed = external(mailbox)
    const targets = [testTargets, { system: "mailpit", endpoint: "127.0.0.1:8025" }]
    await expect(
      createSeam({ stores: { db: allowed.store }, targets }).setup(manifest),
    ).resolves.toBeDefined()
    const elsewhere = external({ ...mailbox, endpoint: "mail.internal:8025" })
    await expect(
      createSeam({ stores: { db: elsewhere.store }, targets }).setup(manifest),
    ).rejects.toThrow()
  })

  test("a target that cannot be identified is refused", async () => {
    const { store, io } = external(async () => {
      throw new Error("connection refused")
    })
    await expect(createSeam({ stores: { db: store } }).setup(manifest)).rejects.toThrow(
      /cannot be identified/,
    )
    expect(io.writes).toBe(0)
  })

  test("an external store with resources must identify their physical scope", async () => {
    const { store, io } = external({ ...pg(["seam_test"]), storage: [] })
    const seam = createSeam({ stores: { db: store } })
    await expect(seam.setup(manifest)).rejects.toThrow(/does not identify its physical resources/)
    expect(io).toMatchObject({ reads: 0, writes: 0 })
  })

  test("overlapping storage claims are rejected before fixture writes or evidence reads", async () => {
    const base = pg(["seam_test"])
    const parent = { domain: "shared", partition: "rows", prefix: "own-" }
    const child = { ...parent, prefix: "own-child-" }
    const distinct = { ...parent, prefix: "other-own-" }
    for (const [left, right] of [[parent, child], [child, parent]] as const) {
      const first = external({ ...base, storage: [left] })
      const second = external({ ...base, storage: [right] })
      const seam = createSeam({ stores: { db: first.store, mirror: second.store } })
      await expect(seam.setup(manifest)).rejects.toThrow(/overlap in physical/)
      await expect(seam.verify(manifest)).rejects.toThrow(/overlap in physical/)
      for (const { io } of [first, second]) expect(io).toMatchObject({ reads: 0, writes: 0 })
    }
    const first = external({ ...base, storage: [parent] })
    const second = external({ ...base, storage: [distinct] })
    await expect(
      createSeam({ stores: { db: first.store, other: second.store } }).setup(manifest),
    ).resolves.toBeDefined()
    const self = external({ ...base, storage: [parent, child] })
    await expect(createSeam({ stores: { db: self.store } }).setup(manifest)).rejects.toThrow(
      /declares overlapping physical resources/,
    )
  })

  test("targets replace the default; [{}] allows everything, explicitly", async () => {
    const strict = external(pg(["seam_test"], "db.internal:5432"))
    await expect(
      createSeam({ stores: { db: strict.store }, targets: [{ endpoint: "127.0.0.1:5432" }] }).setup(
        manifest,
      ),
    ).rejects.toThrow()
    const open = external(pg(["app"]))
    await expect(
      createSeam({ stores: { db: open.store }, targets: [{}] }).setup(manifest),
    ).resolves.toBeDefined()
  })

  test("checked once per sandbox, for every instance, and a refusal stays a refusal", async () => {
    let names = ["app"]
    const { store, io } = external(async () => pg(names))
    const sandbox = createSandbox({ stores: { db: store } })
    await expect(createSeam({ sandbox }).setup(manifest)).rejects.toThrow()
    names = ["seam_test"]
    await expect(createSeam({ sandbox }).verify(manifest)).rejects.toThrow()
    expect(io).toMatchObject({ targets: 1, reads: 0, writes: 0 })

    const ok = external(pg(["seam_test"]))
    const shared = createSandbox({ stores: { db: ok.store } })
    await createSeam({ sandbox: shared }).setup(manifest)
    await createSeam({ sandbox: shared }).verify(manifest)
    expect(ok.io.targets).toBe(1)
  })

  test("a global regular expression gives the same answer every time", async () => {
    const targets = [{ names: /_test$/g }]
    for (let i = 0; i < 3; i++) {
      const { store } = external(pg(["a_test"]))
      await expect(
        createSeam({ stores: { db: store }, targets }).setup(manifest),
      ).resolves.toBeDefined()
    }
  })
})

describe("review of #111", () => {
  test("the refusal suggests the exact names, never an endpoint that would allow any database there", async () => {
    const { store } = external(pg(["app_dev"]))
    const error = await createSeam({ stores: { db: store } })
      .setup(manifest)
      .catch((e: Error) => e)
    expect(String(error)).toContain('names: ["app_dev"]')
    expect(String(error)).not.toContain("endpoint: ")
    // The suggestion allows app_dev, and not production behind the same local proxy.
    const targets = [testTargets, { system: "postgresql", names: ["app_dev"] }]
    const dev = external(pg(["app_dev"]))
    await expect(
      createSeam({ stores: { db: dev.store }, targets }).setup(manifest),
    ).resolves.toBeDefined()
    const prod = external(pg(["app_production"]))
    await expect(
      createSeam({ stores: { db: prod.store }, targets }).setup(manifest),
    ).rejects.toThrow()
  })

  test("a list of exact names allows a target whose every name is listed", async () => {
    const buckets = (names: string[]) =>
      external({
        kind: "external",
        system: "gcs",
        endpoint: "storage.googleapis.com",
        names,
        storage: names.map((partition) => ({ domain: "gcs", partition })),
      })
    const targets = [{ system: "gcs", names: ["uploads-dev", "avatars-dev"] }]
    const both = buckets(["uploads-dev", "avatars-dev"])
    await expect(
      createSeam({ stores: { db: both.store }, targets }).setup(manifest),
    ).resolves.toBeDefined()
    const extra = buckets(["uploads-dev", "billing"])
    await expect(
      createSeam({ stores: { db: extra.store }, targets }).setup(manifest),
    ).rejects.toThrow()
  })
})
