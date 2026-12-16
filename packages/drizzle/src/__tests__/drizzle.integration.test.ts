import { afterAll, beforeAll, describe, expect, test } from "vitest"
import * as my from "drizzle-orm/mysql-core"
import * as pg from "drizzle-orm/pg-core"
import { createSeam, defineManifest, defineStore, expr } from "@withseam/core"
import { sqlStore, type Dialect, type SqlTable } from "@withseam/sql"
import { databases, required } from "../../../sql/src/__tests__/dialects.js"
import { drizzleSchema, drizzleTables } from "../index.js"

const bytea = pg.customType<{ data: Buffer }>({ dataType: () => "bytea" })

// The fixture schema of the SQL suite, written as Drizzle tables.
const mysqlSchema = (() => {
  const blog_authors = my.mysqlTable("blog_authors", {
    id: my.bigint("id", { mode: "bigint" }).autoincrement().primaryKey(),
    name: my.varchar("name", { length: 100 }).notNull(),
    balance: my.decimal("balance", { precision: 12, scale: 2 }).notNull().default("0"),
    avatar: my.varbinary("avatar", { length: 64 }),
    profile: my.json("profile"),
    birthday: my.date("birthday", { mode: "string" }),
    last_seen: my.datetime("last_seen", { fsp: 3 }),
    created_at: my.timestamp("created_at", { fsp: 0 }).notNull().defaultNow(),
    big: my.bigint("big", { mode: "bigint" }),
    active: my.boolean("active").notNull().default(true),
  })
  const blog_posts = my.mysqlTable("blog_posts", {
    id: my.int("id").autoincrement().primaryKey(),
    author_id: my
      .bigint("author_id", { mode: "bigint" })
      .notNull()
      .references(() => blog_authors.id),
    title: my.varchar("title", { length: 100 }).notNull(),
    status: my.varchar("status", { length: 20 }).notNull().default("draft"),
  })
  const blog_post_tags = my.mysqlTable(
    "blog_post_tags",
    { post_id: my.int("post_id").notNull(), tag: my.varchar("tag", { length: 50 }).notNull() },
    (t) => [my.primaryKey({ columns: [t.post_id, t.tag] })],
  )
  return { blog_authors, blog_posts, blog_post_tags }
})()

const pgSchema = (() => {
  const blog_authors = pg.pgTable("blog_authors", {
    id: pg.bigint("id", { mode: "bigint" }).generatedByDefaultAsIdentity().primaryKey(),
    name: pg.varchar("name", { length: 100 }).notNull(),
    balance: pg.numeric("balance", { precision: 12, scale: 2 }).notNull().default("0"),
    avatar: bytea("avatar"),
    profile: pg.jsonb("profile"),
    birthday: pg.date("birthday"),
    last_seen: pg.timestamp("last_seen", { precision: 3 }),
    created_at: pg
      .timestamp("created_at", { precision: 0, withTimezone: true })
      .notNull()
      .defaultNow(),
    big: pg.bigint("big", { mode: "bigint" }),
    active: pg.boolean("active").notNull().default(true),
  })
  const blog_posts = pg.pgTable("blog_posts", {
    id: pg.integer("id").generatedByDefaultAsIdentity().primaryKey(),
    author_id: pg
      .bigint("author_id", { mode: "bigint" })
      .notNull()
      .references(() => blog_authors.id),
    title: pg.varchar("title", { length: 100 }).notNull(),
    status: pg.varchar("status", { length: 20 }).notNull().default("draft"),
  })
  const blog_post_tags = pg.pgTable(
    "blog_post_tags",
    { post_id: pg.integer("post_id").notNull(), tag: pg.varchar("tag", { length: 50 }).notNull() },
    (t) => [pg.primaryKey({ columns: [t.post_id, t.tag] })],
  )
  return { blog_authors, blog_posts, blog_post_tags }
})()

const comparable = (tables: SqlTable[]) =>
  tables.map((t) => ({
    name: t.name,
    primaryKey: t.primaryKey,
    columns: [...t.columns]
      .map((c) => ({
        name: c.name,
        type: c.type,
        nullable: c.nullable,
        generated: c.generated,
        precision: c.precision,
      }))
      .sort((a, b) => (a.name < b.name ? -1 : 1)),
  }))

for (const database of databases) {
  const name = `${database.name} (SEAM_TEST_${database.name.toUpperCase()}_URL)`
  describe.skipIf(!required(name, database.url))(`Drizzle schema on ${database.name}`, () => {
    let dialect: Dialect
    const schema = database.name === "mysql" ? mysqlSchema : pgSchema

    beforeAll(async () => {
      dialect = database.connect()
      for (const statement of database.ddl) await dialect.query(statement, [])
    })
    afterAll(async () => {
      await dialect?.close()
    })

    test("Drizzle tables describe the database exactly as introspection does", async () => {
      const introspected = await dialect.introspect([
        "blog_authors",
        "blog_posts",
        "blog_post_tags",
      ])
      expect(comparable(drizzleTables(Object.values(schema)))).toEqual(comparable(introspected))
    })

    // PostgreSQL only: MySQL enums are column types, covered by drizzleTables' enum() mapping.
    if (database.name === "postgres")
      test("a pgEnum column: Drizzle and introspection agree, and values round-trip", async () => {
        const status = pg.pgEnum("blog_label_status", ["open", "closed"])
        const labels = pg.pgTable("blog_labels", {
          id: pg.serial("id").primaryKey(),
          status: status("status").notNull(),
        })
        await dialect.query("DROP TABLE IF EXISTS blog_labels", [])
        await dialect.query("DROP TYPE IF EXISTS blog_label_status", [])
        await dialect.query("CREATE TYPE blog_label_status AS ENUM ('open', 'closed')", [])
        await dialect.query(
          "CREATE TABLE blog_labels (id SERIAL PRIMARY KEY, status blog_label_status NOT NULL)",
          [],
        )
        try {
          // A same-named type in another schema must not change what a column is.
          await dialect.query("DROP SCHEMA IF EXISTS seam_shadow_test CASCADE", [])
          await dialect.query("CREATE SCHEMA seam_shadow_test", [])
          await dialect.query("CREATE TYPE seam_shadow_test.int4 AS ENUM ('x')", [])
          try {
            expect(comparable(drizzleTables([labels]))).toEqual(
              comparable(await dialect.introspect(["blog_labels"])),
            )
          } finally {
            await dialect.query("DROP SCHEMA seam_shadow_test CASCADE", [])
          }
          const seam = createSeam({
            stores: { db: sqlStore({ dialect, tables: drizzleTables([labels]) }) },
          })
          const db = defineStore("db", drizzleSchema({ labels }))
          const open = defineManifest("open", (m) =>
            m.entry("label", db.labels, { id: expr.generated(), status: "open" }),
          )
          await seam.setup(open)
          expect((await seam.verify(open)).failures).toEqual([])
          const closed = defineManifest("closed", (m) =>
            m.entry("label", db.labels, { id: expr.generated(), status: "closed" }),
          )
          expect((await seam.verify(closed)).passed).toBe(false)
        } finally {
          await dialect.query("DROP TABLE IF EXISTS blog_labels", [])
          await dialect.query("DROP TYPE IF EXISTS blog_label_status", [])
        }
      })

    test("parent and child rows, a composite key, entries made in a loop, and a removal", async () => {
      const store = sqlStore({ dialect, tables: drizzleTables(Object.values(schema)) })
      const seam = createSeam({ stores: { db: store } })
      const db = defineStore("db", drizzleSchema(schema))
      for (const table of ["blog_post_tags", "blog_posts", "blog_authors"])
        await dialect.query(`DELETE FROM ${table}`, [])

      const draft = defineManifest("draft", (m) => {
        const author = m.entry("author", db.blog_authors, { id: expr.generated(), name: "drizzle" })
        const post = m.entry("post", db.blog_posts, {
          id: expr.generated(),
          author_id: expr.ref(author, "id"),
          title: "t",
        })
        // Entries made in a loop are ordinary entries.
        const tags = ["x", "y", "z"].map((tag) =>
          m.entry(`tag-${tag}`, db.blog_post_tags, { post_id: expr.ref(post, "id"), tag }),
        )
        m.complete(db.blog_post_tags, { post_id: expr.ref(post, "id") })
        return { author, post, firstTag: tags[0]! }
      })
      await seam.setup(draft)
      const before = await seam.verify(draft)
      expect(before.failures).toEqual([])

      // A child manifest removes one tag; the database must agree.
      const untagged = draft.extend("untagged", (m) => m.remove(draft.handles.firstTag))
      const options = { before: before.snapshot }
      expect((await seam.verify(untagged, options)).passed).toBe(false)
      await dialect.query(`DELETE FROM blog_post_tags WHERE tag = 'x'`, [])
      expect((await seam.verify(untagged, options)).failures).toEqual([])
    })
  })
}
