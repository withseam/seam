import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest"
import {
  Bytes,
  Decimal,
  Instant,
  LocalDate,
  LocalDateTime,
  SetupError,
  createSeam,
  defineManifest,
  defineStore,
  expr,
  resourceType,
  rule,
  type Seam,
  type SeamValue,
} from "@withseam/core"
import { valueEquals } from "@withseam/core/adapter"
import type { Dialect } from "../dialect.js"
import { sqlStore, type SqlStore } from "../store.js"
import { databases, required } from "./dialects.js"

const TABLES = ["blog_authors", "blog_posts", "blog_post_tags", "blog_events"]

// The fixture schema (dialects.ts), described by hand; binding checks it against introspection.
const db = defineStore("db", {
  blog_authors: resourceType<
    {
      id: bigint
      name: string
      balance: Decimal
      avatar: Bytes | null
      profile: SeamValue
      birthday: LocalDate | null
      last_seen: LocalDateTime | null
      created_at: Instant
      big: bigint | null
      active: boolean
    },
    "id" | "balance" | "created_at" | "active"
  >(),
  blog_posts: resourceType<
    { id: number; author_id: bigint; title: string; status: string },
    "id" | "status"
  >(),
  blog_post_tags: resourceType<{ post_id: number; tag: string }>(),
  blog_events: resourceType<{ id: string; kind: string }, "id">(),
})

for (const database of databases) {
  const name = `${database.name} (SEAM_TEST_${database.name.toUpperCase()}_URL)`
  describe.skipIf(!required(name, database.url))(`SQL adapter on ${database.name}`, () => {
    let dialect: Dialect
    let store: SqlStore
    let seam: Seam
    // Tests write `?` placeholders; PostgreSQL gets $n.
    const sql = (text: string, params: unknown[] = []) => {
      let i = 0
      const query = database.name === "postgres" ? text.replace(/\?/g, () => `$${++i}`) : text
      return dialect.query(query, params)
    }

    beforeAll(async () => {
      dialect = database.connect()
      for (const statement of database.ddl) await dialect.query(statement, [])
      store = sqlStore({ dialect, tables: await dialect.introspect(TABLES) })
    })
    afterAll(async () => {
      await dialect?.close()
    })
    beforeEach(async () => {
      for (const table of ["blog_post_tags", "blog_posts", "blog_authors", "blog_events"]) {
        await dialect.query(`DELETE FROM ${table}`, [])
      }
      seam = createSeam({ stores: { db: store } })
    })

    const blog = defineManifest("draft", (s) => {
      const author = s.entry("author", db.blog_authors, { id: expr.generated(), name: "alice" })
      const post = s.entry("post", db.blog_posts, {
        id: expr.generated(),
        author_id: expr.ref(author, "id"),
        title: "hello",
        status: "draft",
      })
      s.entry("tagA", db.blog_post_tags, { post_id: expr.ref(post, "id"), tag: "a" })
      s.entry("tagB", db.blog_post_tags, { post_id: expr.ref(post, "id"), tag: "b" })
      s.complete(db.blog_post_tags, { post_id: expr.ref(post, "id") })
      s.absent(db.blog_posts, { status: "deleted" })
      return { post }
    })

    test("introspection maps column types, keys and generated columns", () => {
      const blog_authors = store.resources.blog_authors!
      expect(blog_authors.key).toEqual(["id"])
      expect(blog_authors.fields).toMatchObject({
        id: { type: "bigint", nullable: false },
        balance: { type: "decimal" },
        avatar: { type: "bytes", nullable: true },
        profile: { type: "json" },
        birthday: { type: "localDate" },
        last_seen: { type: "localDateTime" },
        created_at: { type: "instant" },
        active: { type: "boolean" },
      })
      expect(blog_authors.generated).toEqual(
        expect.arrayContaining(["id", "balance", "created_at", "active"]),
      )
      expect(blog_authors.precision?.created_at).toEqual({
        nanos: 1_000_000_000n,
        mode: database.name === "mysql" ? "either" : "round",
      })
      expect(store.resources.blog_post_tags!.key).toEqual(["post_id", "tag"])
    })

    test("setup and verification round-trip, with database-generated keys observed", async () => {
      const fixture = await seam.setup(blog)
      const authorId = fixture.entries.author!.fields.id!.value
      expect(typeof authorId).toBe("bigint")
      expect(fixture.entries.post!.fields.author_id!.value).toBe(authorId)
      expect(fixture.entries.tagA!.location).toEqual({
        post_id: fixture.entries.post!.fields.id!.value,
        tag: "a",
      })
      const result = await seam.verify(blog)
      expect(result.failures).toEqual([])
      expect(result.snapshot.entries.tagB!.identity).toBe("bound")
    })

    test("a change the application did not make fails verification", async () => {
      await seam.setup(blog)
      await sql("UPDATE blog_posts SET title = ?", ["changed"])
      const result = await seam.verify(blog)
      expect(result.failures.map((f) => [f.path, f.kind])).toContainEqual([
        "post.title",
        "cell_mismatch",
      ])
    })

    test("completeness over a composite key and absence are verified", async () => {
      const fixture = await seam.setup(blog)
      const postId = fixture.entries.post!.fields.id!.value as number
      await sql("INSERT INTO blog_post_tags (post_id, tag) VALUES (?, ?)", [postId, "extra"])
      expect((await seam.verify(blog)).failures.map((f) => f.kind)).toEqual(["unexpected"])
      await sql("DELETE FROM blog_post_tags WHERE tag = ?", ["extra"])
      const authorId = String(fixture.entries.author!.fields.id!.value)
      await sql("INSERT INTO blog_posts (author_id, title, status) VALUES (?, ?, ?)", [
        authorId,
        "x",
        "deleted",
      ])
      expect((await seam.verify(blog)).failures.map((f) => f.kind)).toEqual(["unexpected"])
    })

    test("a later state verifies what the application did, from the fixture", async () => {
      const published = blog.extend("published", (s) => {
        const { post } = blog.handles
        s.update(post, { status: "published" })
        s.entry("tagC", db.blog_post_tags, { post_id: expr.ref(post, "id"), tag: "c" })
      })
      const fixture = await seam.setup(blog)
      const postId = fixture.entries.post!.fields.id!.value as number
      // The application under test:
      await sql("UPDATE blog_posts SET status = ? WHERE id = ?", ["published", postId])
      await sql("INSERT INTO blog_post_tags (post_id, tag) VALUES (?, ?)", [postId, "c"])
      const result = await seam.verify(published, { before: fixture })
      expect(result.failures).toEqual([])
      // Every persistent entry is verified again (ADR 0012).
      expect(result.carried).toEqual([])
    })

    test("DECIMAL, BIGINT, binary, JSON, dates and times round-trip losslessly", async () => {
      const values: Record<string, SeamValue> = {
        balance: new Decimal("12.50"),
        avatar: new Bytes([0xff, 0xfe, 0x00, 0x01]),
        profile: { tags: ["x", "y"], nested: { n: 1.5, none: null } },
        birthday: new LocalDate("2026-02-28"),
        last_seen: new LocalDateTime("2026-06-01T10:00:00.125"),
        big: 9007199254740993n,
      }
      const manifest = defineManifest("typed", (s) =>
        s.entry("author", db.blog_authors, { id: expr.generated(), name: "typed", ...values }),
      )
      const fixture = await seam.setup(manifest)
      for (const [field, value] of Object.entries(values)) {
        expect(valueEquals(fixture.entries.author!.fields[field]!.value, value), field).toBe(true)
      }
      expect(fixture.entries.author!.fields.balance!.value).toEqual(new Decimal("12.5"))
      expect((await seam.verify(manifest)).failures).toEqual([])
      // One different byte is a mismatch.
      await sql("UPDATE blog_authors SET avatar = ?", [Buffer.from([0xff, 0xfe, 0x00, 0x02])])
      expect((await seam.verify(manifest)).failures.map((f) => f.path)).toEqual(["author.avatar"])
    })

    test("a database timestamp written by the application is in the window", async () => {
      const manifest = defineManifest("stamped", (s) =>
        s.entry("author", db.blog_authors, {
          id: expr.generated(),
          name: "t",
          created_at: rule.instantInWindow(),
        }),
      )
      const start = Instant.fromEpochMilliseconds(Date.now())
      await sql("INSERT INTO blog_authors (name) VALUES (?)", ["t"])
      const end = Instant.fromEpochMilliseconds(Date.now())
      expect((await seam.verify(manifest, { window: { start, end } })).failures).toEqual([])
    })

    test("literals of another type are refused before any I/O", async () => {
      // The types refuse it too; the runtime check must not rely on them.
      const manifest = defineManifest("typed", (s) =>
        // @ts-expect-error -- id is a bigint: write 1n
        s.entry("author", db.blog_authors, { id: 1, name: "x" }),
      )
      await expect(seam.verify(manifest)).rejects.toThrow(/the literal is a number \(write 1n\)/)
    })

    test("existing rows in a complete scope fail setup", async () => {
      const manifest = defineManifest("s", (s) => {
        s.entry("author", db.blog_authors, { id: 1n, name: "alice" })
        s.complete(db.blog_authors, { name: "alice" })
      })
      await sql("INSERT INTO blog_authors (id, name) VALUES (?, ?)", ["2", "alice"])
      await expect(seam.setup(manifest)).rejects.toBeInstanceOf(SetupError)
    })

    test("a JSON string value is a string, not parsed again", async () => {
      const manifest = defineManifest("j", (s) =>
        s.entry("author", db.blog_authors, {
          id: expr.generated(),
          name: "j",
          profile: "hello",
        }),
      )
      const fixture = await seam.setup(manifest)
      expect(fixture.entries.author!.fields.profile!.value).toBe("hello")
      expect((await seam.verify(manifest)).failures).toEqual([])
    })

    if (database.name === "mysql") {
      test("a column mysql2 cannot read back is refused before anything is written", async () => {
        await dialect.query("DROP TABLE IF EXISTS blog_odd", [])
        await dialect.query(
          "CREATE TABLE blog_odd (id INT PRIMARY KEY, `__proto__` VARCHAR(10) NULL)",
          [],
        )
        const odd = sqlStore({ dialect, tables: await dialect.introspect(["blog_odd"]) })
        await expect(odd.materialize("blog_odd", { id: 1 })).rejects.toThrow(/__proto__/)
        expect(await sql("SELECT COUNT(*) AS n FROM blog_odd")).toEqual([{ n: "0" }]) // COUNT is a BIGINT, read as text
        await dialect.query("DROP TABLE blog_odd", [])
      })
    }

    if (database.name === "postgres") {
      test("a constraint with the same name on another table is not part of the key", async () => {
        await dialect.query("DROP TABLE IF EXISTS blog_children, blog_parents", [])
        await dialect.query("CREATE TABLE blog_parents (id INTEGER PRIMARY KEY)", [])
        await dialect.query(
          "CREATE TABLE blog_children (parent_id INTEGER CONSTRAINT blog_parents_pkey REFERENCES blog_parents (id))",
          [],
        )
        const [parents] = await dialect.introspect(["blog_parents"])
        expect(parents!.primaryKey).toEqual(["id"])
        await dialect.query("DROP TABLE blog_children, blog_parents", [])
      })

      test("a database-generated UUID key is observed", async () => {
        const manifest = defineManifest("e", (s) =>
          s.entry("event", db.blog_events, { id: expr.generated(), kind: "signup" }),
        )
        const fixture = await seam.setup(manifest)
        expect(fixture.entries.event!.fields.id!.value).toMatch(/^[0-9a-f-]{36}$/)
        expect((await seam.verify(manifest)).failures).toEqual([])
      })
    } else {
      test("a generated key MySQL cannot report is refused", async () => {
        const manifest = defineManifest("e", (s) =>
          s.entry("event", db.blog_events, { id: expr.generated(), kind: "signup" }),
        )
        await expect(seam.setup(manifest)).rejects.toMatchObject({
          name: "SetupError",
          cause: { message: expect.stringMatching(/cannot report the generated key/) },
        })
        // Refused before the insert: nothing was written.
        expect(await sql("SELECT * FROM blog_events")).toEqual([])
      })
    }
  })
}
