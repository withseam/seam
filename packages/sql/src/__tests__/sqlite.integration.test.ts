import { existsSync, linkSync, mkdtempSync, rmSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import {
  SetupError,
  Bytes,
  createSeam,
  defineManifest,
  expr,
  memoryStore,
  resource,
} from "@withseam/core"
import { KIT_RESOURCES } from "@withseam/core/testkit"
import { sqliteDialect, type SqliteDialect } from "../sqlite.js"
import { sqlStore } from "../store.js"
import { sqlConformance } from "./sql-conformance.js"

// The relational kit uses number-valued IDs; the introspected default is bigint.
sqlConformance({
  name: "sqlite",
  target: { kind: "memory" },
  connect: () => sqliteDialect(),
  ddl: KIT_RESOURCES.map(
    (table) =>
      `CREATE TABLE ${table} (id INTEGER PRIMARY KEY, label TEXT NOT NULL, code TEXT, parent INTEGER) STRICT`,
  ),
  mapTables: (tables) =>
    tables.map((table) => ({
      ...table,
      columns: table.columns.map((column) =>
        column.name === "id" || column.name === "parent" ? { ...column, type: "number" } : column,
      ),
    })),
})

const items = resource("db", "items")

describe("SQLite storage guarantees", () => {
  let dialect: SqliteDialect
  beforeEach(() => {
    dialect = sqliteDialect()
  })
  afterEach(async () => {
    await dialect.close()
  })

  test("a single physical row cannot satisfy two registrations of its table", async () => {
    dialect.database.exec(
      "CREATE TABLE items (id INTEGER PRIMARY KEY) STRICT; INSERT INTO items VALUES (1)",
    )
    const tables = await dialect.introspect(["items"])
    const seam = createSeam({
      stores: { db: sqlStore({ dialect, tables }), alias: sqlStore({ dialect, tables }) },
    })
    const second = resource("alias", "items")
    const manifest = defineManifest("two records", (m) => {
      m.entry("one", items, { id: 1n })
      m.entry("two", second, { id: 1n })
      m.complete(items, {})
      m.complete(second, {})
    })
    await expect(seam.verify(manifest)).rejects.toThrow(/stores "db" and "alias" overlap/)
  })

  test("case aliases of one SQLite table cannot be declared in a single SQL adapter", async () => {
    dialect.database.exec(
      "CREATE TABLE items (id INTEGER PRIMARY KEY) STRICT; INSERT INTO items VALUES (1)",
    )
    const [table] = await dialect.introspect(["items"])
    const alias = { ...table!, name: "ITEMS" }
    const seam = createSeam({ stores: { db: sqlStore({ dialect, tables: [table!, alias] }) } })
    const manifest = defineManifest("two names for the same row", (m) => {
      m.entry("first", items, { id: 1n })
      m.entry("second", resource("db", "ITEMS"), { id: 1n })
    })
    await expect(seam.verify(manifest)).rejects.toThrow(
      /store "db" declares overlapping physical resources/,
    )
  })

  test("two SQLite connections through hard links cannot register the same table", async () => {
    const dir = mkdtempSync(join(tmpdir(), "seam-sqlite-test-"))
    const primaryPath = join(dir, "primary_test.sqlite")
    const aliasPath = join(dir, "alias_test.sqlite")
    const first = sqliteDialect({ path: primaryPath })
    let second: SqliteDialect | undefined
    try {
      first.database.exec("CREATE TABLE items (id INTEGER PRIMARY KEY) STRICT")
      linkSync(primaryPath, aliasPath)
      second = sqliteDialect({ path: aliasPath })
      const tables = await first.introspect(["items"])
      const seam = createSeam({
        stores: {
          db: sqlStore({ dialect: first, tables }),
          alias: sqlStore({ dialect: second, tables }),
        },
      })
      const empty = defineManifest("empty", (m) => m.absent(items, {}))
      await expect(seam.verify(empty)).rejects.toThrow(/stores "db" and "alias" overlap/)
    } finally {
      await Promise.all([first.close(), second?.close()])
      rmSync(dir, { force: true, recursive: true })
    }
  })

  test("disjoint tables and independent in-memory databases can share a sandbox", async () => {
    const independent = sqliteDialect()
    try {
      dialect.database.exec(
        "CREATE TABLE items (id INTEGER PRIMARY KEY) STRICT; CREATE TABLE other (id INTEGER PRIMARY KEY) STRICT",
      )
      independent.database.exec("CREATE TABLE items (id INTEGER PRIMARY KEY) STRICT")
      const seam = createSeam({
        stores: {
          db: sqlStore({ dialect, tables: await dialect.introspect(["items"]) }),
          other: sqlStore({ dialect, tables: await dialect.introspect(["other"]) }),
          independent: sqlStore({
            dialect: independent,
            tables: await independent.introspect(["items"]),
          }),
        },
      })
      const manifest = defineManifest("disjoint", (m) => {
        m.entry("first", items, { id: 1n })
        m.entry("other", resource("other", "other"), { id: 1n })
        m.entry("independent", resource("independent", "items"), { id: 1n })
      })
      await expect(seam.setup(manifest)).resolves.toBeDefined()
      expect((await seam.verify(manifest)).passed).toBe(true)
    } finally {
      await independent.close()
    }
  })

  test("round-trips SQLite integer, real, blob, Unicode text and NULL without loss", async () => {
    dialect.database.exec(`
      CREATE TABLE items (id INTEGER PRIMARY KEY, score REAL, body TEXT NOT NULL, data BLOB, note TEXT) STRICT;
    `)
    const db = sqlStore({ dialect, tables: await dialect.introspect(["items"]) })
    const seam = createSeam({ stores: { db } })
    const manifest = defineManifest("exact values", (m) =>
      m.entry("sample", items, {
        id: 9_007_199_254_740_993n,
        score: 0.13579135791357913,
        body: "\uFEFF見本\0末尾",
        data: new Bytes([0, 128, 255]),
        note: null,
      }),
    )
    const setup = await seam.setup(manifest)
    expect(setup.entries.sample!.location).toEqual({ id: 9_007_199_254_740_993n })
    const result = await seam.verify(manifest)
    expect(result.snapshot.entries.sample!.fields.body!.value).toBe("\uFEFF見本\0末尾")
    expect(result.snapshot.verdict).toBe("satisfied")

    // The application writes the same prefix without the suffix: a reader
    // that truncates at NUL cannot tell these rows apart.
    await dialect.query("UPDATE items SET body = ?", ["\uFEFF見本"])
    expect((await seam.verify(manifest)).snapshot.verdict).toBe("violated")
  })

  test.each(["CAST(x'80' AS TEXT)", "x'76616c6964'"])(
    "a TEXT column storing %s aborts discovery rather than establishing absence",
    async (body) => {
      dialect.database.exec(`CREATE TABLE items (id INTEGER PRIMARY KEY, body TEXT NOT NULL);
        INSERT INTO items VALUES (1, ${body});
      `)
      const db = sqlStore({ dialect, tables: await dialect.introspect(["items"]) })
      const seam = createSeam({ stores: { db } })
      const manifest = defineManifest("empty", (m) => m.absent(items, {}))
      await expect(seam.verify(manifest)).rejects.toThrow(/body cannot be read losslessly/)
    },
  )

  test("selects from main even when a temporary table has the same name", async () => {
    dialect.database.exec(`
      CREATE TABLE items (id INTEGER PRIMARY KEY, body TEXT NOT NULL) STRICT;
      CREATE TEMP TABLE items (id INTEGER PRIMARY KEY, body TEXT NOT NULL) STRICT;
      INSERT INTO temp.items VALUES (1, 'temporary');
    `)
    const seam = createSeam({
      stores: { db: sqlStore({ dialect, tables: await dialect.introspect(["items"]) }) },
    })
    const manifest = defineManifest("main", (m) =>
      m.entry("sample", items, { id: 1n, body: "main" }),
    )
    await seam.setup(manifest)
    expect((await seam.verify(manifest)).passed).toBe(true)
    expect(dialect.database.prepare("SELECT body FROM temp.items").get()?.body).toBe("temporary")
  })

  test("checks later insert requirements before sampling or writing, only for setup", async () => {
    dialect.database.exec(`
      CREATE TABLE items (id INTEGER PRIMARY KEY, parent INTEGER, label TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'draft', display TEXT NOT NULL AS (upper(label))) STRICT;
    `)
    const tables = await dialect.introspect(["items"])
    const db = sqlStore({ dialect, tables })
    const insert = vi.spyOn(dialect, "insert")
    const sample = vi.fn(() => "first")
    const seam = createSeam({ stores: { db } })
    const partial = defineManifest("orders", (m) => {
      const first = m.entry("first", items, {
        id: expr.generated(),
        label: expr.rule({
          id: "label",
          valueType: "string",
          sample,
          member: (value) =>
            value === "first" ? { ok: true } : { ok: false, reason: "different label" },
        }),
      })
      return {
        child: m.entry("child", items, { id: expr.generated(), parent: expr.ref(first, "id") }),
      }
    })
    await expect(seam.setup(partial)).rejects.toThrow(/child.*db.items.*label/)
    expect(insert).not.toHaveBeenCalled()
    expect(sample).not.toHaveBeenCalled()
    expect(dialect.database.prepare("SELECT * FROM items").all()).toEqual([])
    const full = partial.extend("full", (m) => {
      m.update(partial.handles.child, { label: "second" })
    })
    await seam.setup(full)
    expect(sample).toHaveBeenCalledTimes(1)
    expect(insert).toHaveBeenCalledTimes(2)
    expect(dialect.database.prepare("SELECT state,display FROM items ORDER BY id").all()).toEqual([
      { state: "draft", display: "FIRST" },
      { state: "draft", display: "SECOND" },
    ])
    expect((await seam.verify(partial)).passed).toBe(true)
  })

  test("does not infer missing columns from a partial schema, refreshed metadata catches drift", async () => {
    dialect.database.exec("CREATE TABLE items(id INTEGER PRIMARY KEY) STRICT")
    const original = await dialect.introspect(["items"])
    dialect.database.exec("ALTER TABLE items ADD COLUMN label TEXT NOT NULL")
    const manifest = defineManifest("drift", (m) => m.entry("one", items, { id: 1n }))
    const insert = vi.spyOn(dialect, "insert")
    const stale = createSeam({ stores: { db: sqlStore({ dialect, tables: original }) } })
    await expect(stale.setup(manifest)).rejects.toMatchObject({
      name: "SetupError",
      cause: { message: expect.stringMatching(/NOT NULL/) },
    })
    expect(insert).toHaveBeenCalledTimes(1)
    const current = createSeam({
      stores: { db: sqlStore({ dialect, tables: await dialect.introspect(["items"]) }) },
    })
    await expect(current.setup(manifest)).rejects.toThrow(/one.*db.items.*label/)
    expect(insert).toHaveBeenCalledTimes(1)
  })

  test("a later SQL collision preserves the seed and reports the residual insert", async () => {
    dialect.database.exec(
      "CREATE TABLE items(id INTEGER PRIMARY KEY, label TEXT NOT NULL) STRICT; INSERT INTO items VALUES (2,'seed')",
    )
    const db = sqlStore({ dialect, tables: await dialect.introspect(["items"]) })
    const seam = createSeam({ stores: { db } })
    const manifest = defineManifest("conflict", (m) => {
      m.entry("first", items, { id: 1n, label: "private" })
      m.entry("second", items, { id: 2n, label: "replacement" })
      m.entry("third", items, { id: 3n, label: "never" })
    })
    const error: unknown = await seam.setup(manifest).catch((e: unknown) => e)
    if (!(error instanceof SetupError)) throw new Error("expected partial setup failure")
    expect(error.cause).toMatchObject({ message: expect.stringMatching(/UNIQUE/) })
    expect(error.message).toMatch(/first.*materialized.*cleanup unsupported/)
    expect(error.message).toMatch(/second.*outcome unknown/)
    expect(error.message).toMatch(/third.*not attempted/)
    expect(error.message).not.toMatch(/private|replacement/)
    expect((await seam.cleanup(error)).items.map((i) => i.status)).toEqual([
      "unconfirmed",
      "unsupported",
    ])
    expect(dialect.database.prepare("SELECT label FROM items ORDER BY id").all()).toEqual([
      { label: "private" },
      { label: "seed" },
    ])
  })

  test("classifies rowid aliases, defaults, generated expressions and composite keys", async () => {
    dialect.database.exec(`
      CREATE TABLE items (
        id INTEGER PRIMARY KEY,
        label TEXT NOT NULL DEFAULT 'draft',
        display TEXT AS ('item-' || label)
      ) STRICT;
      CREATE TABLE descending (id INTEGER NOT NULL PRIMARY KEY DESC, label TEXT NOT NULL);
      CREATE TABLE part (serial INTEGER, tenant TEXT, PRIMARY KEY (tenant, serial)) WITHOUT ROWID;
    `)
    const [itemsTable, descending, part] = await dialect.introspect(["items", "descending", "part"])
    expect(itemsTable?.columns).toEqual([
      { name: "id", type: "bigint", nullable: false, generated: true },
      { name: "label", type: "string", nullable: false, generated: true },
      { name: "display", type: "string", nullable: true, generated: true },
    ])
    expect(descending?.columns[0]?.generated).toBe(false)
    expect(part?.primaryKey).toEqual(["tenant", "serial"])
    expect(part?.columns.every((column) => !column.nullable && !column.generated)).toBe(true)
  })

  test("reads the values actually stored by an AFTER trigger across references in both directions", async () => {
    dialect.database.exec(`
      CREATE TABLE items (id INTEGER PRIMARY KEY, owner TEXT NOT NULL, label TEXT DEFAULT 'before') STRICT;
      CREATE TRIGGER update_label AFTER INSERT ON items
      BEGIN UPDATE items SET label = 'after' WHERE id = NEW.id; END;
    `)
    const db = sqlStore({ dialect, tables: await dialect.introspect(["items"]) })
    const cache = memoryStore({ sources: { key: ["id"] }, links: { key: ["id"] } })
    const seam = createSeam({ stores: { db, cache } })
    const sourceResource = resource("cache", "sources")
    const linkResource = resource("cache", "links")
    const manifest = defineManifest("after trigger", (m) => {
      const source = m.entry("source", sourceResource, { id: "person" })
      const item = m.entry("item", items, {
        id: expr.generated(),
        owner: expr.ref(source, "id"),
        label: expr.generated(),
      })
      m.entry("link", linkResource, {
        id: "link",
        itemId: expr.ref(item, "id"),
        label: expr.ref(item, "label"),
      })
    })
    const before = await seam.setup(manifest)
    expect(before.entries.item!.fields.label?.value).toBe("after")
    expect(cache.all("links")).toEqual([{ id: "link", itemId: 1n, label: "after" }])
    expect((await seam.verify(manifest)).passed).toBe(true)
  })

  test("rolls back if a trigger moves the returned key", async () => {
    dialect.database.exec(`
      CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT NOT NULL) STRICT;
      CREATE TRIGGER move_id AFTER INSERT ON items
      BEGIN UPDATE items SET id = NEW.id + 10 WHERE id = NEW.id; END;
    `)
    const store = sqlStore({ dialect, tables: await dialect.introspect(["items"]) })
    await expect(store.materialize("items", { id: 1n, label: "will roll back" })).rejects.toThrow(
      /cannot be read back/,
    )
    expect(dialect.database.prepare("SELECT * FROM items").all()).toEqual([])
  })

  test("does not let ON CONFLICT REPLACE consume existing data", async () => {
    dialect.database.exec(`
      CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT UNIQUE ON CONFLICT REPLACE) STRICT;
      INSERT INTO items VALUES (1, 'existing');
    `)
    const store = sqlStore({ dialect, tables: await dialect.introspect(["items"]) })
    await expect(store.materialize("items", { id: 2n, label: "existing" })).rejects.toThrow(
      /UNIQUE/,
    )
    expect(dialect.database.prepare("SELECT id FROM items").all()).toEqual([{ id: 1 }])
  })

  test("does not mistake a case-insensitive key comparison for the original key", async () => {
    dialect.database.exec(`
      CREATE TABLE items (id TEXT NOT NULL PRIMARY KEY COLLATE NOCASE) STRICT;
      CREATE TRIGGER rewrite_id AFTER INSERT ON items
      BEGIN UPDATE items SET id = upper(NEW.id) WHERE id = NEW.id; END;
    `)
    const store = sqlStore({ dialect, tables: await dialect.introspect(["items"]) })
    await expect(store.materialize("items", { id: "a" })).rejects.toThrow(/cannot be read back/)
    expect(dialect.database.prepare("SELECT id FROM items").all()).toEqual([])
  })

  test("honors foreign keys and the caller's transaction", async () => {
    dialect.database.exec(`
      CREATE TABLE parent (id INTEGER PRIMARY KEY) STRICT;
      CREATE TABLE items (id INTEGER PRIMARY KEY, parent INTEGER NOT NULL REFERENCES parent(id)) STRICT;
      BEGIN;
      INSERT INTO parent VALUES (1);
    `)
    const store = sqlStore({ dialect, tables: await dialect.introspect(["items"]) })
    await expect(store.materialize("items", { parent: 2n })).rejects.toThrow(/FOREIGN KEY/)
    await expect(store.materialize("items", { parent: 1n })).resolves.toEqual({
      id: 1n,
      parent: 1n,
    })
    dialect.database.exec("ROLLBACK")
    expect(dialect.database.prepare("SELECT id FROM items").all()).toEqual([])
  })

  test("refuses ambiguous storage types, nullable primary keys and non-table names", async () => {
    dialect.database.exec(`
      CREATE TABLE numbers (id INTEGER PRIMARY KEY, amount NUMERIC);
      CREATE TABLE names (name TEXT PRIMARY KEY);
      CREATE VIEW selected AS SELECT id FROM numbers;
    `)
    await expect(dialect.introspect(["numbers"])).rejects.toThrow(/column type "NUMERIC"/)
    await expect(dialect.introspect(["names"])).rejects.toThrow(/nullable primary key/)
    await expect(dialect.introspect(["selected"])).rejects.toThrow(/not a main database table/)
    await expect(dialect.introspect(["main.numbers"])).rejects.toThrow(/unsafe identifier/)
  })

  test("refuses unsupported malformed Unicode before writing", async () => {
    dialect.database.exec("CREATE TABLE items (id INTEGER PRIMARY KEY, body TEXT NOT NULL) STRICT")
    const store = sqlStore({ dialect, tables: await dialect.introspect(["items"]) })
    await expect(store.materialize("items", { id: 1n, body: "\uD800" })).rejects.toThrow(
      /body cannot be written losslessly/,
    )
    expect(dialect.database.prepare("SELECT id FROM items").all()).toEqual([])
  })

  test("refuses an unsafe integer when a hand-written schema opts into number", async () => {
    dialect.database.exec(
      "CREATE TABLE items (id INTEGER PRIMARY KEY) STRICT; INSERT INTO items VALUES (9007199254740993)",
    )
    const [table] = await dialect.introspect(["items"])
    const store = sqlStore({
      dialect,
      tables: [{ ...table!, columns: [{ ...table!.columns[0]!, type: "number" }] }],
    })
    await expect(store.discover("items", [{}])).rejects.toThrow(
      /id cannot be read losslessly as number/,
    )
  })

  test("refuses a database whose text is stored as UTF-16", async () => {
    dialect.database.exec(
      "PRAGMA encoding = 'UTF-16le'; CREATE TABLE items (id INTEGER PRIMARY KEY)",
    )
    await expect(dialect.introspect(["items"])).rejects.toThrow(/requires a UTF-8 database/)
  })
})

test("a filename stays subject to the connection guard even under a test directory", async () => {
  const directory = mkdtempSync(join(tmpdir(), "seam-test-"))
  const path = join(directory, "application.sqlite")
  const dialect = sqliteDialect({ path })
  try {
    dialect.database.exec("CREATE TABLE items (id INTEGER PRIMARY KEY, body TEXT NOT NULL) STRICT")
    const db = sqlStore({ dialect, tables: await dialect.introspect(["items"]) })
    expect(await db.target()).toMatchObject({
      kind: "external",
      system: "sqlite",
      endpoint: path,
      names: ["application.sqlite"],
    })
    const manifest = defineManifest("application", (m) =>
      m.entry("sample", items, { id: 1n, body: "fixture" }),
    )
    await expect(createSeam({ stores: { db } }).setup(manifest)).rejects.toThrow(
      /targets do not allow/,
    )
    expect(dialect.database.prepare("SELECT id FROM items").all()).toEqual([])
    const allowed = createSeam({ stores: { db }, targets: [{ system: "sqlite", endpoint: path }] })
    expect((await allowed.setup(manifest)).verdict).toBe("satisfied")
  } finally {
    await dialect.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

test("a denied SQLite target is resolved without creating the database", async () => {
  const directory = mkdtempSync(join(tmpdir(), "seam-test-"))
  const path = join(directory, "application.sqlite")
  const dialect = sqliteDialect({ path })
  try {
    const db = sqlStore({
      dialect,
      tables: [
        {
          name: "items",
          primaryKey: ["id"],
          columns: [{ name: "id", type: "bigint", generated: false, nullable: false }],
        },
      ],
    })
    const manifest = defineManifest("application", (m) => m.entry("sample", items, { id: 1n }))
    await expect(createSeam({ stores: { db } }).setup(manifest)).rejects.toThrow(
      /targets do not allow/,
    )
    expect(existsSync(path)).toBe(false)

    dialect.database.exec("CREATE TABLE items (id INTEGER PRIMARY KEY)")
    const link = join(directory, "seam-test.sqlite")
    symlinkSync(path, link)
    const alias = sqliteDialect({ path: link })
    try {
      expect(await alias.target()).toMatchObject({ endpoint: path, names: ["application.sqlite"] })
    } finally {
      await alias.close()
    }
  } finally {
    await dialect.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

test("an approved path cannot be redirected before its first SQLite open", async () => {
  const directory = mkdtempSync(join(tmpdir(), "seam-test-"))
  const path = join(directory, "seam-test.sqlite")
  const other = join(directory, "application.sqlite")
  const dialect = sqliteDialect({ path })
  const application = sqliteDialect({ path: other })
  try {
    application.database.exec("CREATE TABLE items (id INTEGER PRIMARY KEY)")
    const db = sqlStore({
      dialect,
      tables: [
        {
          name: "items",
          primaryKey: ["id"],
          columns: [{ name: "id", type: "bigint", generated: false, nullable: false }],
        },
      ],
    })
    const seam = createSeam({ stores: { db } })
    expect((await seam.verify(defineManifest("empty", () => {}))).passed).toBe(true)
    expect(existsSync(path)).toBe(false)
    symlinkSync(other, path)

    const fixture = defineManifest("fixture", (m) => m.entry("item", items, { id: 1n }))
    await expect(seam.setup(fixture)).rejects.toMatchObject({
      name: "SetupError",
      cause: { message: expect.stringMatching(/SQLite target path changed/) },
    })
    expect(application.database.prepare("SELECT id FROM items").all()).toEqual([])
  } finally {
    await dialect.close()
    await application.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
