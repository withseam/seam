/** The connection guard (ADR 0017): no run touches a target the sandbox does not allow. */

import { describe, expect, test } from "vitest"
import {
  createSandbox,
  createSeam,
  defineManifest,
  expr,
  memoryStore,
  testTargets,
  type StoreAdapter,
  type StoreTarget,
} from "../index.js"

const manifest = defineManifest("m", (s) =>
  s.entry("x", "db", "rows", { id: expr.generated(), v: 1 }),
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
