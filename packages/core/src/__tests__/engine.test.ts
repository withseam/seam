import { describe, expect, test, vi } from "vitest"
import {
  Instant,
  createSeam,
  defineManifest,
  expr,
  fixedClock,
  memoryStore,
  rule,
  seededRandom,
  type MemoryStore,
  type Manifest,
} from "../index.js"

const resources = {
  authors: { key: ["id"], generated: ["id"] },
  posts: { key: ["id"], generated: ["id"] },
  comments: { key: ["id"], generated: ["id"] },
}

function world() {
  const db = memoryStore(resources)
  const seam = createSeam({
    stores: { db },
    clock: fixedClock(Instant.parse("2026-06-01T10:00:00Z")),
    random: seededRandom(1),
  })
  return { db, seam }
}

const kinds = (result: { failures: readonly { kind: string }[] }) =>
  result.failures.map((f) => f.kind).sort()

const blog = defineManifest("draft", (s) => {
  s.entry("author", "db", "authors", { id: expr.generated(), name: "alice", token: rule.token() })
  s.entry("post", "db", "posts", {
    id: expr.generated(),
    author_id: expr.ref("author", "id"),
    status: "draft",
  })
  s.complete("db", "posts", { author_id: expr.ref("author", "id") })
})

describe("setup and verification agree (round trip)", () => {
  test("a state that was set up verifies, and generated values are observed", async () => {
    const { seam } = world()
    const fixture = await seam.setup(blog)
    expect(fixture.entries.post!.outcome).toBe("materialized")
    expect(fixture.entries.post!.fields.author_id!.value).toBe(
      fixture.entries.author!.fields.id!.value,
    )

    const result = await seam.verify(blog)
    expect(result.failures).toEqual([])
    expect(result.snapshot.entries.author!.outcome).toBe("verified")
    expect(result.snapshot.entries.author!.fields.token!.provenance).toBe("observed")
  })

  test("breaking a declared value fails the verification", async () => {
    const { db, seam } = world()
    await seam.setup(blog)
    db.update("posts", {}, { status: "published" })
    const result = await seam.verify(blog)
    expect(result.passed).toBe(false)
    // The failed post no longer accounts for its row, so the complete scope
    // reports it too: diagnosis never hides a decided failure (ADR 0010 §7).
    expect(kinds(result)).toEqual(["cell_mismatch", "unexpected"])
    expect(result.snapshot.entries.post!.outcome).toBe("failed")
    expect(result.snapshot.entries.post!.fields).toEqual({}) // #23: no declared values as facts
  })

  test("a declared literal on a generated field is written and checked (#7)", async () => {
    const { db, seam } = world()
    const manifest = defineManifest("s", (s) =>
      s.entry("a", "db", "authors", { id: 42, name: "x" }),
    )
    await seam.setup(manifest)
    expect(db.all("authors")[0]!.id).toBe(42)
    db.update("authors", {}, { id: 43 })
    expect((await seam.verify(manifest)).passed).toBe(false)
  })
})

describe("identity (ADR 0004)", () => {
  test("one resource never satisfies two entries (#21)", async () => {
    const { db, seam } = world()
    db.insert("authors", { name: "alice" })
    const manifest = defineManifest("s", (s) => {
      s.entry("a", "db", "authors", { id: expr.generated(), name: "alice" })
      s.entry("b", "db", "authors", { id: expr.generated(), name: "alice" })
    })
    const result = await seam.verify(manifest)
    expect(result.passed).toBe(false)
    expect(kinds(result)).toEqual(["identity_conflict"])
  })

  test("indistinguishable entries stay unbound; a ref to one fails instead of guessing (#22)", async () => {
    const { db, seam } = world()
    const author = db.insert("authors", { name: "alice" })
    db.insert("posts", { author_id: author.id!, status: "draft" })
    db.insert("posts", { author_id: author.id!, status: "draft" })
    const base = defineManifest("base", (s) => {
      s.entry("author", "db", "authors", { id: expr.generated(), name: "alice" })
      for (const key of ["p1", "p2"]) {
        s.entry(key, "db", "posts", {
          id: expr.generated(),
          author_id: expr.ref("author", "id"),
          status: "draft",
        })
      }
    })
    const step1 = await seam.verify(base)
    expect(step1.passed).toBe(true)
    expect(step1.snapshot.entries.p1).toMatchObject({ outcome: "unbound", fields: {} })

    // An orphan comment must not satisfy ref("p1", "id").
    db.insert("comments", { post_id: null, body: "hi" })
    const commented = base.extend("commented", (s) =>
      s.entry("comment", "db", "comments", {
        id: expr.generated(),
        post_id: expr.ref("p1", "id"),
        body: "hi",
      }),
    )
    const step2 = await seam.verify(commented, { precondition: step1.snapshot, depth: "delta" })
    expect(step2.passed).toBe(false)
    expect(kinds(step2)).toContain("ambiguous_identity")
  })

  test("injectivity holds across strata: three entries never pass against two resources", async () => {
    const { db, seam } = world()
    const author = db.insert("authors", { name: "alice" })
    db.insert("posts", { author_id: author.id!, title: "t" })
    db.insert("posts", { author_id: author.id!, title: "t" })
    const manifest = defineManifest("s", (s) => {
      s.entry("author", "db", "authors", { id: expr.generated(), name: "alice" })
      s.entry("a", "db", "posts", { id: expr.generated(), title: "t" })
      s.entry("b", "db", "posts", { id: expr.generated(), title: "t" })
      s.entry("c", "db", "posts", {
        id: expr.generated(),
        title: "t",
        author_id: expr.ref("author", "id"),
      })
    })
    const result = await seam.verify(manifest)
    expect(result.passed).toBe(false)
  })

  test("completeness decides identity: an entry is bound by the only valid assignment", async () => {
    const { db, seam } = world()
    const alice = db.insert("authors", { name: "alice" })
    const bob = db.insert("authors", { name: "bob" })
    db.insert("posts", { author_id: alice.id!, title: "hello" })
    db.insert("posts", { author_id: bob.id!, title: "hello" })
    const manifest = defineManifest("s", (s) => {
      s.entry("alice", "db", "authors", { id: expr.generated(), name: "alice" })
      s.entry("anyPost", "db", "posts", { id: expr.generated(), title: "hello" })
      s.complete("db", "posts", { author_id: expr.ref("alice", "id") })
    })
    const result = await seam.verify(manifest)
    expect(result.failures).toEqual([])
    expect(result.snapshot.entries.anyPost).toMatchObject({
      outcome: "verified",
      location: { id: 1 },
    })
  })

  test("a complete scope detects an extra resource even when every key is known (#20)", async () => {
    const { db, seam } = world()
    const manifest = defineManifest("s", (s) => {
      s.entry("author", "db", "authors", { id: 1, name: "alice" })
      s.entry("post", "db", "posts", { id: 10, author_id: 1 })
      s.complete("db", "posts", { author_id: 1 })
    })
    await seam.setup(manifest)
    expect((await seam.verify(manifest)).passed).toBe(true)
    db.insert("posts", { id: 11, author_id: 1 })
    const result = await seam.verify(manifest)
    expect(kinds(result)).toEqual(["unexpected"])
  })

  test("an empty complete scope requires that no resource matches", async () => {
    const { db, seam } = world()
    const manifest = defineManifest("s", (s) => s.complete("db", "posts", { author_id: 1 }))
    expect((await seam.verify(manifest)).passed).toBe(true)
    db.insert("posts", { author_id: 1 })
    expect(kinds(await seam.verify(manifest))).toEqual(["unexpected"])
  })

  test("the verdict does not depend on declaration order", async () => {
    const build = (order: string[]) =>
      defineManifest("s", (s) => {
        const defs: Record<string, () => void> = {
          author: () => s.entry("author", "db", "authors", { id: expr.generated(), name: "alice" }),
          a: () => s.entry("a", "db", "posts", { id: expr.generated(), title: "t" }),
          b: () =>
            s.entry("b", "db", "posts", {
              id: expr.generated(),
              author_id: expr.ref("author", "id"),
            }),
          scope: () => s.complete("db", "posts", { author_id: expr.ref("author", "id") }),
        }
        for (const key of order) defs[key]!()
      })
    const outcomes = []
    for (const order of [
      ["author", "a", "b", "scope"],
      ["scope", "b", "a", "author"],
      ["b", "author", "scope", "a"],
    ]) {
      const { db, seam } = world()
      const alice = db.insert("authors", { name: "alice" })
      db.insert("posts", { title: "t", author_id: 99 })
      db.insert("posts", { title: "x", author_id: alice.id! })
      const result = await seam.verify(build(order))
      outcomes.push({
        passed: result.passed,
        kinds: kinds(result),
        entries: Object.fromEntries(
          Object.entries(result.snapshot.entries).map(([k, e]) => [k, [e.outcome, e.location]]),
        ),
      })
    }
    expect(outcomes[1]).toEqual(outcomes[0])
    expect(outcomes[2]).toEqual(outcomes[0])
  })
})

describe("observations and preconditions (ADR 0005)", () => {
  const chain = () => {
    const root = defineManifest("root", (s) => {
      s.entry("author", "db", "authors", {
        id: expr.generated(),
        name: "alice",
        token: rule.token(),
      })
      s.entry("post", "db", "posts", {
        id: expr.generated(),
        author_id: expr.ref("author", "id"),
        status: "draft",
      })
    })
    const mid = root.extend("mid", (s) => s.update("post", { status: "review" }))
    const leaf = mid.extend("leaf", (s) =>
      s.entry("comment", "db", "comments", {
        id: expr.generated(),
        post_id: expr.ref("post", "id"),
        body: "ok",
      }),
    )
    const sibling = root.extend("sibling", (s) => s.update("post", { status: "archived" }))
    return { root, mid, leaf, sibling }
  }

  test("a failed run's snapshot is never a precondition", async () => {
    const { db, seam } = world()
    const { root, mid } = chain()
    await seam.setup(root)
    db.update("posts", {}, { status: "broken" })
    const failed = await seam.verify(root)
    await expect(seam.verify(mid, { precondition: failed.snapshot })).rejects.toThrow(
      /did not pass/,
    )
  })

  test("a sibling's snapshot is rejected", async () => {
    const { seam } = world()
    const { mid, sibling } = chain()
    const fixture = await seam.setup(sibling)
    await expect(seam.verify(mid, { precondition: fixture })).rejects.toThrow(
      /not "mid" or one of its ancestors/,
    )
    await expect(
      seam.verify(
        defineManifest("other", () => {}),
        { precondition: fixture },
      ),
    ).rejects.toThrow(/lineage/)
  })

  test("delta from an ancestor verifies changes made by every layer since then", async () => {
    const { db, seam } = world()
    const { root, leaf } = chain()
    const fixture = await seam.setup(root)
    // The app adds the comment but never moves the post to review.
    const post = db.all("posts")[0]!
    db.insert("comments", { post_id: post.id!, body: "ok" })
    const result = await seam.verify(leaf, { precondition: fixture, depth: "delta" })
    expect(result.passed).toBe(false)
    expect(result.failures.map((f) => [f.path, f.kind])).toEqual([
      ["post.status", "cell_mismatch"],
      // The comment references the failed post: a failed entry is no observation.
      ["comment.post_id", "unresolved"],
    ])
    expect(result.skipped).toEqual(["author"])
  })

  test("an inherited field compares against its observation; a newer layer wins", async () => {
    const { db, seam } = world()
    const { root, mid } = chain()
    const fixture = await seam.setup(root)
    db.update("posts", {}, { status: "review" })
    expect((await seam.verify(mid, { precondition: fixture })).passed).toBe(true)
    // A different token still satisfies rule.token(), but not the observed fact.
    db.update("authors", {}, { token: "Z".repeat(32) })
    const result = await seam.verify(mid, { precondition: fixture })
    // The post's reference to the failed author is live, so it fails too
    // (ADR 0010 §1); it is never satisfied by a carried value.
    expect(result.failures.map((f) => f.path)).toEqual(["author.token", "post.author_id"])
  })

  test("a skipped entry's resource is reserved: a new entry cannot claim it", async () => {
    const { seam } = world()
    const root = defineManifest("root", (s) =>
      s.entry("a", "db", "authors", { id: expr.generated(), name: "alice" }),
    )
    const next = root.extend("next", (s) =>
      s.entry("b", "db", "authors", { id: expr.generated(), name: "alice" }),
    )
    const fixture = await seam.setup(root)
    const result = await seam.verify(next, { precondition: fixture, depth: "delta" })
    expect(result.passed).toBe(false)
    expect(result.skipped).toEqual(["a"])
    expect(result.snapshot.entries.a).toEqual(fixture.entries.a) // carried unchanged
  })

  test("an inherited entry the precondition did not locate is verified again under delta", async () => {
    const { db, seam } = world()
    db.insert("authors", { name: "alice" })
    db.insert("authors", { name: "alice" })
    const root = defineManifest("root", (s) => {
      s.entry("a", "db", "authors", { id: expr.generated(), name: "alice" })
      s.entry("b", "db", "authors", { id: expr.generated(), name: "alice" })
    })
    const next = root.extend("next", (s) =>
      s.entry("c", "db", "posts", { id: expr.generated(), title: "t" }),
    )
    const step1 = await seam.verify(root)
    expect(step1.snapshot.entries.a!.outcome).toBe("unbound")
    db.insert("posts", { title: "t" })
    db.delete("authors", { id: 2 })
    const step2 = await seam.verify(next, { precondition: step1.snapshot, depth: "delta" })
    expect(step2.skipped).toEqual([])
    expect(step2.passed).toBe(false)
  })

  test("a removed entry must be gone", async () => {
    const { db, seam } = world()
    const root = defineManifest("root", (s) =>
      s.entry("a", "db", "authors", { id: expr.generated(), name: "alice" }),
    )
    const gone = root.extend("gone", (s) => s.remove("a"))
    const fixture = await seam.setup(root)
    expect(kinds(await seam.verify(gone, { precondition: fixture }))).toEqual(["unexpected"])
    db.delete("authors", {})
    const result = await seam.verify(gone, { precondition: fixture })
    expect(result.passed).toBe(true)
    expect(result.snapshot.entries).not.toHaveProperty("a")
  })

  test("an absence constraint fails when a resource matches", async () => {
    const { db, seam } = world()
    const manifest = defineManifest("s", (s) => s.absent("db", "posts", { status: "deleted" }))
    expect((await seam.verify(manifest)).passed).toBe(true)
    db.insert("posts", { status: "deleted" })
    expect(kinds(await seam.verify(manifest))).toEqual(["unexpected"])
  })

  test("a store value shaped like an expression resolves through ref() as data", async () => {
    const { db, seam } = world()
    db.insert("authors", { name: "alice", meta: { kind: "ref", key: "x", column: "y" } })
    db.insert("posts", { meta: { kind: "ref", key: "x", column: "y" } })
    const manifest = defineManifest("s", (s) => {
      s.entry("a", "db", "authors", { id: expr.generated(), name: "alice" })
      s.entry("p", "db", "posts", { id: expr.generated(), meta: expr.ref("a", "meta") })
    })
    expect((await seam.verify(manifest)).failures).toEqual([])
  })
})

describe("configuration errors come before any I/O", () => {
  test("a rule that judges time needs a window", async () => {
    const { db, seam } = world()
    const discover = vi.spyOn(db, "discover")
    const manifest = defineManifest("s", (s) =>
      s.entry("a", "db", "authors", { id: expr.generated(), at: rule.instantInWindow() }),
    )
    await expect(seam.verify(manifest)).rejects.toThrow(/judges time/)
    expect(discover).not.toHaveBeenCalled()
  })

  test("setup rejects assertion-only rules, unknown generated fields and unresolvable refs", async () => {
    const { seam } = world()
    await expect(
      seam.setup(
        defineManifest("s", (s) =>
          s.entry("a", "db", "authors", { id: 1, name: rule.matches(/a/) }),
        ),
      ),
    ).rejects.toThrow(/assertion-only/)
    await expect(
      seam.setup(
        defineManifest("s", (s) =>
          s.entry("a", "db", "authors", { id: 1, name: expr.generated() }),
        ),
      ),
    ).rejects.toThrow(/generated\(\) needs a field the store generates/)
    await expect(
      seam.setup(
        defineManifest("s", (s) => {
          s.entry("a", "db", "authors", { id: 1 })
          s.entry("b", "db", "posts", { id: 2, author: expr.ref("a", "missing") })
        }),
      ),
    ).rejects.toThrow(/ref\("a", "missing"\) is not available/)
  })

  test("definitions reject refs to unknown entries and entries nothing can locate", () => {
    expect(() =>
      defineManifest("s", (s) =>
        s.entry("b", "db", "posts", { id: 1, author_id: expr.ref("nobody", "id") }),
      ),
    ).toThrow(/targets no entry/)
    expect(() =>
      defineManifest("s", (s) => s.entry("b", "db", "posts", { id: expr.generated() })),
    ).toThrow(/nothing can locate/)
  })
})

// Run isolation: two instances never share stores or observations.
test("instances are isolated", async () => {
  const one = world()
  const two = world()
  await one.seam.setup(blog)
  expect(two.db.all("authors")).toEqual([])
  expect((await two.seam.verify(blog)).passed).toBe(false)
})

void (null as unknown as Manifest | MemoryStore)
