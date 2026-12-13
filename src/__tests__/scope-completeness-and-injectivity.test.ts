import { beforeEach, describe, expect, test, vi } from "vitest"

// In-memory MySQL stand-in: answers `SELECT ... FROM \`t\` WHERE \`c\` = ? AND ...`.
const mocks = vi.hoisted(() => {
  const column = (name: string, auto = false) => ({
    name,
    dataType: "int",
    hasDefault: auto,
    defaultValue: undefined,
    defaultIsSql: false,
    hasOnUpdate: false,
    isAutoIncrement: auto,
    isGenerated: false,
    notNull: true,
  })
  const table = (tableName: string, columns: ReturnType<typeof column>[]) => ({
    database: "primary" as const,
    tableName,
    primaryKey: "id",
    columns: new Map(columns.map((value) => [value.name, value])),
  })
  const live: Record<string, Record<string, unknown>[]> = {}
  return {
    live,
    metas: new Map([
      ["parents", table("parents", [column("id", true), column("code"), column("root_id")])],
      ["owners", table("owners", [column("id", true)])],
      [
        "children",
        table("children", [
          column("id", true),
          column("parent_id"),
          column("owner_id"),
          column("status"),
        ]),
      ],
    ]),
    execute: vi.fn(async (sql: string, params: unknown[]) => {
      const tableName = sql.match(/FROM `([a-z_]+)`/)![1]
      const where = [...sql.matchAll(/`([a-z_]+)` = \?/g)].map((m) => m[1])
      const rows = (live[tableName] ?? []).filter((row) =>
        where.every((col, i) => String(row[col]) === String(params[i])),
      )
      return [rows, []]
    }),
  }
})

vi.mock("../database.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../database.js")>()),
  getDbClient: () => ({ name: "primary", pool: { execute: mocks.execute } }),
}))
vi.mock("../table-meta.js", () => ({
  getTableMetaSync: (t: string) => mocks.metas.get(t),
  getTableMeta: async (t: string) => mocks.metas.get(t),
  clearTableMetaCache: () => {},
}))

import { registerTestDatabases } from "./fixtures/database.js"
import { defineManifest, extendManifest, rule, verifyManifest } from "../index.js"
import type { ManifestEntries } from "../index.js"

const withOneChild = defineManifest((m) =>
  m
    .dbTable("parent", "primary", "parents", { id: 7 })
    .dbTable("child", "primary", "children", ({ ref }) => ({
      id: rule.autoIncrement(),
      parent_id: ref("parent", "id"),
      owner_id: 9,
      status: 1,
    })),
)
const states = extendManifest(withOneChild, (m) =>
  m
    .state("childApproved", { child: { status: 2 } })
    .state("secondChild")
    .dbTable("second", "primary", "children", ({ ref }) => ({
      id: rule.autoIncrement(),
      parent_id: ref("parent", "id"),
      owner_id: 9,
      status: 1,
    })),
)

/** Step 1 verified `child` and observed its PK (100). */
const afterStep1: ManifestEntries = [
  { key: "parent", address: "parents", columns: { id: 7 } },
  { key: "child", address: "children", columns: { id: 100, parent_id: 7, owner_id: 9, status: 1 } },
]

function liveChildren(...rows: Array<Record<string, unknown>>) {
  mocks.live.parents = [{ id: 7 }, { id: 8 }]
  mocks.live.owners = [{ id: 9 }]
  mocks.live.children = rows
}

describe("relation-scope completeness after identity binding (#20)", () => {
  beforeEach(() => registerTestDatabases())

  test.each(["full", "delta"] as const)(
    "an extra child created in the next step fails (depth: %s)",
    async (depth) => {
      liveChildren(
        { id: 100, parent_id: 7, owner_id: 9, status: 2 },
        { id: 101, parent_id: 7, owner_id: 9, status: 2 },
      )

      const result = await verifyManifest(states.childApproved, afterStep1, { depth })

      expect(result.passed).toBe(false)
      if (!result.passed) expect(result.failures[0]?.kind).toBe("scope_count")
    },
  )

  test("the observed child passes when it is the only row in its scope", async () => {
    liveChildren({ id: 100, parent_id: 7, owner_id: 9, status: 2 })

    const result = await verifyManifest(states.childApproved, afterStep1, { depth: "full" })

    expect(result.passed).toBe(true)
  })

  test("a mismatched column on the observed child is reported as a cell mismatch", async () => {
    liveChildren({ id: 100, parent_id: 7, owner_id: 9, status: 3 })

    const result = await verifyManifest(states.childApproved, afterStep1, { depth: "full" })

    expect(result.passed).toBe(false)
    if (!result.passed) {
      expect(result.failures.map((failure) => failure.kind)).toEqual(["cell_mismatch"])
      expect(result.failures[0]?.path).toBe("children[child].status")
    }
  })

  test("a missing previously observed child fails", async () => {
    liveChildren({ id: 101, parent_id: 7, owner_id: 9, status: 2 })

    const result = await verifyManifest(states.childApproved, afterStep1, { depth: "full" })

    expect(result.passed).toBe(false)
  })

  test("a child moved to a different parent fails", async () => {
    liveChildren({ id: 100, parent_id: 8, owner_id: 9, status: 2 })

    const result = await verifyManifest(states.childApproved, afterStep1, { depth: "full" })

    expect(result.passed).toBe(false)
  })

  test.each(["full", "delta"] as const)(
    "a new child declared by the later state passes and binds the other row (depth: %s)",
    async (depth) => {
      liveChildren(
        { id: 101, parent_id: 7, owner_id: 9, status: 1 },
        { id: 100, parent_id: 7, owner_id: 9, status: 1 },
      )

      const result = await verifyManifest(states.secondChild, afterStep1, { depth })

      expect(result.passed).toBe(true)
      const observed = Object.fromEntries(result.observations.map((e) => [e.key, e.columns.id]))
      expect(observed).toMatchObject({ child: 100, second: 101 })
    },
  )
})

describe("injective identity binding (#21)", () => {
  beforeEach(() => {
    registerTestDatabases()
    // Only ONE child row exists; setupManifest would create two rows for these manifests.
    liveChildren({ id: 100, parent_id: 7, owner_id: 9, status: 1 })
  })

  test("entries scoped by different ref columns cannot both bind one row", async () => {
    const manifest = defineManifest((m) =>
      m
        .dbTable("parent", "primary", "parents", { id: 7 })
        .dbTable("owner", "primary", "owners", { id: 9 })
        .dbTable("byParent", "primary", "children", ({ ref }) => ({
          id: rule.autoIncrement(),
          parent_id: ref("parent", "id"),
          owner_id: 9,
          status: 1,
        }))
        .dbTable("byOwner", "primary", "children", ({ ref }) => ({
          id: rule.autoIncrement(),
          owner_id: ref("owner", "id"),
          parent_id: 7,
          status: 1,
        })),
    )

    expect((await verifyManifest(manifest, [], {})).passed).toBe(false)
  })

  test.each([
    ["the PK entry first", ["known", "scoped"]],
    ["the scope entry first", ["scoped", "known"]],
  ])("a concrete-PK entry and a scope entry cannot both bind one row (%s)", async (_, order) => {
    const known = { id: 100, parent_id: 7, owner_id: 9, status: 1 }
    const manifest = defineManifest((m) => {
      const withParent = m.dbTable("parent", "primary", "parents", { id: 7 })
      return order[0] === "known"
        ? withParent
            .dbTable("known", "primary", "children", known)
            .dbTable("scoped", "primary", "children", ({ ref }) => ({
              id: rule.autoIncrement(),
              parent_id: ref("parent", "id"),
              owner_id: 9,
              status: 1,
            }))
        : withParent
            .dbTable("scoped", "primary", "children", ({ ref }) => ({
              id: rule.autoIncrement(),
              parent_id: ref("parent", "id"),
              owner_id: 9,
              status: 1,
            }))
            .dbTable("known", "primary", "children", known)
    })

    expect((await verifyManifest(manifest, [], {})).passed).toBe(false)
  })

  test("a concrete-PK entry and a scope entry pass with two genuine rows", async () => {
    liveChildren(
      { id: 100, parent_id: 7, owner_id: 9, status: 1 },
      { id: 101, parent_id: 7, owner_id: 9, status: 1 },
    )
    const manifest = defineManifest((m) =>
      m
        .dbTable("parent", "primary", "parents", { id: 7 })
        .dbTable("scoped", "primary", "children", ({ ref }) => ({
          id: rule.autoIncrement(),
          parent_id: ref("parent", "id"),
          owner_id: 9,
          status: 1,
        }))
        .dbTable("known", "primary", "children", { id: 100, parent_id: 7, owner_id: 9, status: 1 }),
    )

    const result = await verifyManifest(manifest, [], {})

    expect(result.passed).toBe(true)
    const observed = Object.fromEntries(result.observations.map((e) => [e.key, e.columns.id]))
    expect(observed).toMatchObject({ known: 100, scoped: 101 })
  })
})

describe("partially overlapping relation scopes", () => {
  beforeEach(() => {
    registerTestDatabases()
    // parent_id = 7 holds two rows; owner_id = 9 holds only one of them.
    liveChildren(
      { id: 100, parent_id: 7, owner_id: 9, status: 1 },
      { id: 101, parent_id: 7, owner_id: 8, status: 2 },
    )
  })

  const overlapping = (order: string) =>
    defineManifest((m) => {
      const base = m
        .dbTable("parent", "primary", "parents", { id: 7 })
        .dbTable("owner", "primary", "owners", { id: 9 })
      const ownerEntry = {
        id: rule.autoIncrement(),
        parent_id: 7,
        status: 1,
      }
      const parentEntry = { id: rule.autoIncrement(), owner_id: 8, status: 2 }
      return order === "owner-first"
        ? base
            .dbTable("byOwner", "primary", "children", ({ ref }) => ({
              ...ownerEntry,
              owner_id: ref("owner", "id"),
            }))
            .dbTable("byParent", "primary", "children", ({ ref }) => ({
              ...parentEntry,
              parent_id: ref("parent", "id"),
            }))
        : base
            .dbTable("byParent", "primary", "children", ({ ref }) => ({
              ...parentEntry,
              parent_id: ref("parent", "id"),
            }))
            .dbTable("byOwner", "primary", "children", ({ ref }) => ({
              ...ownerEntry,
              owner_id: ref("owner", "id"),
            }))
    })

  test.each([
    ["the owner-scoped entry first", "owner-first"],
    ["the parent-scoped entry first", "parent-first"],
  ])("the verdict does not depend on entry order (%s)", async (_, order) => {
    const result = await verifyManifest(overlapping(order), [], {})

    // Setup would create exactly these two rows, so verification must pass.
    expect(result.details).toBeUndefined()
    expect(result.passed).toBe(true)
    const observed = Object.fromEntries(result.observations.map((e) => [e.key, e.columns.id]))
    expect(observed).toMatchObject({ byOwner: 100, byParent: 101 })
  })

  test.each(["owner-first", "parent-first"])(
    "an undeclared row in the overlapping scopes fails in either order (%s)",
    async (order) => {
      mocks.live.children!.push({ id: 102, parent_id: 7, owner_id: 5, status: 2 })

      const result = await verifyManifest(overlapping(order), [], {})

      expect(result.passed).toBe(false)
      if (!result.passed) expect(result.failures[0]?.kind).toBe("scope_count")
    },
  )
})

describe("reference resolution timing and delta depth", () => {
  beforeEach(() => registerTestDatabases())

  test("a batched entry never resolves a ref through a stale value of a pending entry", async () => {
    // b's scope column refs p.code; the state changes p.code from 1 to 2.
    const base = defineManifest((m) =>
      m
        .dbTable("root", "primary", "parents", { id: 1, code: 0, root_id: 0 })
        .dbTable("a", "primary", "children", ({ ref }) => ({
          id: rule.autoIncrement(),
          parent_id: ref("root", "id"),
          owner_id: 9,
          status: 1,
        }))
        // Depends on root, so it is verified in the same wave as `a`, after it.
        .dbTable("p", "primary", "parents", ({ ref }) => ({
          id: 2,
          code: 1,
          root_id: ref("root", "id"),
        }))
        .dbTable("b", "primary", "children", ({ ref }) => ({
          id: rule.autoIncrement(),
          parent_id: ref("p", "code"),
          owner_id: 9,
          status: 1,
        })),
    )
    const changed = extendManifest(base, (m) => m.state("codeChanged", { p: { code: 2 } }))
    const precondition: ManifestEntries = [
      { key: "root", address: "parents", columns: { id: 1, code: 0, root_id: 0 } },
      { key: "p", address: "parents", columns: { id: 2, code: 1, root_id: 1 } },
    ]
    mocks.live.parents = [
      { id: 1, code: 0, root_id: 0 },
      { id: 2, code: 2, root_id: 1 },
    ]
    mocks.live.children = [
      { id: 100, parent_id: 1, owner_id: 9, status: 1 },
      // Stale link: still points at the old code.
      { id: 101, parent_id: 1, owner_id: 9, status: 1 },
    ]

    const result = await verifyManifest(changed.codeChanged, precondition, { depth: "full" })

    expect(result.passed).toBe(false)
  })

  test("under depth: delta, an inherited entry with an unknown row cannot be occupied by a new entry", async () => {
    const base = defineManifest((m) =>
      m
        .dbTable("parent", "primary", "parents", { id: 7 })
        .dbTable("old", "primary", "children", ({ ref }) => ({
          id: rule.autoIncrement(),
          parent_id: ref("parent", "id"),
          owner_id: 9,
          status: 1,
        })),
    )
    const added = extendManifest(base, (m) =>
      m.state("added").dbTable("fresh", "primary", "children", ({ ref }) => ({
        id: rule.autoIncrement(),
        parent_id: ref("parent", "id"),
        owner_id: 9,
        status: 1,
      })),
    )
    // The precondition does not know `old`'s row (e.g. its step was set up
    // without observing it), so its row is not excluded by primary key.
    const precondition: ManifestEntries = [
      { key: "parent", address: "parents", columns: { id: 7 } },
    ]
    mocks.live.parents = [{ id: 7 }]
    // Only one child exists: `fresh` must not pass by occupying `old`'s row.
    mocks.live.children = [{ id: 100, parent_id: 7, owner_id: 9, status: 1 }]

    const result = await verifyManifest(added.added, precondition, { depth: "delta" })

    expect(result.passed).toBe(false)
  })

  test("under depth: delta, an inherited entry whose omitted PK was observed is not re-verified", async () => {
    const base = defineManifest((m) =>
      m
        .dbTable("parent", "primary", "parents", { id: 7 })
        // The PK is omitted from the declaration; setup returns it.
        .dbTable("old", "primary", "children", { parent_id: 7, owner_id: 9, status: 1 }),
    )
    const added = extendManifest(base, (m) =>
      m.state("added").dbTable("fresh", "primary", "children", ({ ref }) => ({
        id: rule.autoIncrement(),
        parent_id: ref("parent", "id"),
        owner_id: 9,
        status: 1,
      })),
    )
    const precondition: ManifestEntries = [
      { key: "parent", address: "parents", columns: { id: 7 } },
      {
        key: "old",
        address: "children",
        columns: { id: 100, parent_id: 7, owner_id: 9, status: 1 },
      },
    ]
    mocks.live.parents = [{ id: 7 }]
    mocks.live.children = [
      { id: 100, parent_id: 7, owner_id: 9, status: 1 },
      { id: 101, parent_id: 7, owner_id: 9, status: 1 },
    ]

    const result = await verifyManifest(added.added, precondition, { depth: "delta" })

    expect(result.details).toBeUndefined()
    expect(result.passed).toBe(true)
    expect(result.observations.find((entry) => entry.key === "fresh")?.columns.id).toBe(101)
  })
})
