import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest"
import {
  Bytes,
  Decimal,
  Instant,
  LocalDate,
  LocalDateTime,
  SetupError,
  createSeam,
  defineState,
  expr,
  rule,
  valueEquals,
  type Seam,
  type SeamValue,
} from "seam-core"
import type { Dialect } from "../dialect.js"
import { sqlStore, type SqlStore } from "../store.js"
import { databases, required } from "./dialects.js"

const TABLES = ["authors", "posts", "post_tags", "events"]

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
      for (const table of ["post_tags", "posts", "authors", "events"]) {
        await dialect.query(`DELETE FROM ${table}`, [])
      }
      seam = createSeam({ stores: { db: store } })
    })

    const blog = defineState("draft", (s) => {
      s.entry("author", "db", "authors", { id: expr.generated(), name: "alice" })
      s.entry("post", "db", "posts", {
        id: expr.generated(),
        author_id: expr.ref("author", "id"),
        title: "hello",
        status: "draft",
      })
      s.entry("tagA", "db", "post_tags", { post_id: expr.ref("post", "id"), tag: "a" })
      s.entry("tagB", "db", "post_tags", { post_id: expr.ref("post", "id"), tag: "b" })
      s.complete("db", "post_tags", { post_id: expr.ref("post", "id") })
      s.absent("db", "posts", { status: "deleted" })
    })

    test("introspection maps column types, keys and generated columns", () => {
      const authors = store.resources.authors!
      expect(authors.key).toEqual(["id"])
      expect(authors.fields).toMatchObject({
        id: { type: "bigint", nullable: false },
        balance: { type: "decimal" },
        avatar: { type: "bytes", nullable: true },
        profile: { type: "json" },
        birthday: { type: "localDate" },
        last_seen: { type: "localDateTime" },
        created_at: { type: "instant" },
        active: { type: "boolean" },
      })
      expect(authors.generated).toEqual(
        expect.arrayContaining(["id", "balance", "created_at", "active"]),
      )
      expect(authors.precision?.created_at).toEqual({
        nanos: 1_000_000_000n,
        mode: database.name === "mysql" ? "either" : "round",
      })
      expect(store.resources.post_tags!.key).toEqual(["post_id", "tag"])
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
      expect(result.snapshot.entries.tagB!.outcome).toBe("verified")
    })

    test("a change the application did not make fails verification", async () => {
      await seam.setup(blog)
      await sql("UPDATE posts SET title = ?", ["changed"])
      const result = await seam.verify(blog)
      expect(result.failures.map((f) => [f.path, f.kind])).toContainEqual([
        "post.title",
        "cell_mismatch",
      ])
    })

    test("completeness over a composite key and absence are verified", async () => {
      const fixture = await seam.setup(blog)
      const postId = fixture.entries.post!.fields.id!.value as number
      await sql("INSERT INTO post_tags (post_id, tag) VALUES (?, ?)", [postId, "extra"])
      expect((await seam.verify(blog)).failures.map((f) => f.kind)).toEqual(["unexpected"])
      await sql("DELETE FROM post_tags WHERE tag = ?", ["extra"])
      const authorId = String(fixture.entries.author!.fields.id!.value)
      await sql("INSERT INTO posts (author_id, title, status) VALUES (?, ?, ?)", [
        authorId,
        "x",
        "deleted",
      ])
      expect((await seam.verify(blog)).failures.map((f) => f.kind)).toEqual(["unexpected"])
    })

    test("a later state verifies what the application did, from the fixture", async () => {
      const published = blog.extend("published", (s) => {
        s.update("post", { status: "published" })
        s.entry("tagC", "db", "post_tags", { post_id: expr.ref("post", "id"), tag: "c" })
      })
      const fixture = await seam.setup(blog)
      const postId = fixture.entries.post!.fields.id!.value as number
      // The application under test:
      await sql("UPDATE posts SET status = ? WHERE id = ?", ["published", postId])
      await sql("INSERT INTO post_tags (post_id, tag) VALUES (?, ?)", [postId, "c"])
      const result = await seam.verify(published, { precondition: fixture, depth: "delta" })
      expect(result.failures).toEqual([])
      expect(result.skipped).toEqual(["author", "tagA", "tagB"])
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
      const state = defineState("typed", (s) =>
        s.entry("author", "db", "authors", { id: expr.generated(), name: "typed", ...values }),
      )
      const fixture = await seam.setup(state)
      for (const [field, value] of Object.entries(values)) {
        expect(valueEquals(fixture.entries.author!.fields[field]!.value, value), field).toBe(true)
      }
      expect(fixture.entries.author!.fields.balance!.value).toEqual(new Decimal("12.5"))
      expect((await seam.verify(state)).failures).toEqual([])
      // One different byte is a mismatch.
      await sql("UPDATE authors SET avatar = ?", [Buffer.from([0xff, 0xfe, 0x00, 0x02])])
      expect((await seam.verify(state)).failures.map((f) => f.path)).toEqual(["author.avatar"])
    })

    test("a database timestamp written by the application is in the window", async () => {
      const state = defineState("stamped", (s) =>
        s.entry("author", "db", "authors", {
          id: expr.generated(),
          name: "t",
          created_at: rule.instantInWindow(),
        }),
      )
      const start = Instant.fromEpochMilliseconds(Date.now())
      await sql("INSERT INTO authors (name) VALUES (?)", ["t"])
      const end = Instant.fromEpochMilliseconds(Date.now())
      expect((await seam.verify(state, { window: { start, end } })).failures).toEqual([])
    })

    test("literals of another type are refused before any I/O", async () => {
      const state = defineState("typed", (s) =>
        s.entry("author", "db", "authors", { id: 1, name: "x" }),
      )
      await expect(seam.verify(state)).rejects.toThrow(/the literal is a number \(write 1n\)/)
    })

    test("existing rows in a complete scope fail setup", async () => {
      const state = defineState("s", (s) => {
        s.entry("author", "db", "authors", { id: 1n, name: "alice" })
        s.complete("db", "authors", { name: "alice" })
      })
      await sql("INSERT INTO authors (id, name) VALUES (?, ?)", ["2", "alice"])
      await expect(seam.setup(state)).rejects.toBeInstanceOf(SetupError)
    })

    if (database.name === "postgres") {
      test("a database-generated UUID key is observed", async () => {
        const state = defineState("e", (s) =>
          s.entry("event", "db", "events", { id: expr.generated(), kind: "signup" }),
        )
        const fixture = await seam.setup(state)
        expect(fixture.entries.event!.fields.id!.value).toMatch(/^[0-9a-f-]{36}$/)
        expect((await seam.verify(state)).failures).toEqual([])
      })
    } else {
      test("a generated key MySQL cannot report is refused", async () => {
        const state = defineState("e", (s) =>
          s.entry("event", "db", "events", { id: expr.generated(), kind: "signup" }),
        )
        await expect(seam.setup(state)).rejects.toThrow(/cannot report the generated key/)
      })
    }
  })
}
