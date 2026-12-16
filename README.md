# Seam

> A state contract engine for testing.
> Stitch independent test scenarios together with verifiable state contracts.

**Formerly drizzle-seam.** Seam is an ORM-independent state contract engine
for testing. It is being redesigned from first principles; there is no
backward compatibility with drizzle-seam.

- The drizzle-seam implementation is frozen on the
  [`legacy/drizzle-seam`](https://github.com/yoshinoriishii/seam/tree/legacy/drizzle-seam)
  branch. The `drizzle-seam` npm package (0.1.x) stays published but receives
  no new versions.
- Seam has not been released yet. The architecture is in [DESIGN.md](./DESIGN.md),
  the decisions behind it in [docs/adr](./docs/adr), and the roadmap in
  [#19](https://github.com/yoshinoriishii/seam/issues/19).

## Packages

The packages are not published yet.

| Package         | What it is                                                                                                                                                         |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `seam-core`     | States, values, rules, identity, observations, setup and verification; a memory store; the adapter conformance kit (`seam-core/testkit`). No runtime dependencies. |
| `seam-sql`      | One relational store adapter, with MySQL (`seam-sql/mysql`) and PostgreSQL (`seam-sql/postgres`) dialects and schema introspection.                                |
| `seam-drizzle`  | Builds the relational schema from Drizzle table definitions, for either engine.                                                                                    |
| `seam-mailpit`  | MailPit messages, as event resources.                                                                                                                              |
| `seam-gcs`      | Google Cloud Storage objects (JSON API).                                                                                                                           |
| `seam-firebase` | Firestore documents and Firebase Auth users (with the password as a secret field).                                                                                 |

## Getting started

```ts
import { createSeam, defineManifest, expr, rule, testTargets } from "seam-core"
import { sqlStore } from "seam-sql"
import { postgresDialect } from "seam-sql/postgres"
import { mailpitStore } from "seam-mailpit"

const dialect = postgresDialect({ connectionString: process.env.DATABASE_URL! })
const seam = createSeam({
  stores: {
    // The schema comes from the database itself; seam-drizzle can build it from Drizzle tables instead.
    db: sqlStore({ dialect, tables: await dialect.introspect(["users"]) }),
    mail: mailpitStore({ url: "http://127.0.0.1:8025" }),
  },
  // The connection guard allows databases named as test ones (seam_test) by default.
  // A mailbox has no name, so it is allowed explicitly (ADR 0017).
  targets: [testTargets, { system: "mailpit", endpoint: "127.0.0.1:8025" }],
})

// The state contract at a seam, declared once as a manifest.
const signedUp = defineManifest("signedUp", (m) => {
  m.entry("user", "db", "users", { id: expr.generated(), email: "kim@example.test", plan: "free" })
  m.entry("welcome", "mail", "messages", {
    id: expr.generated(),
    to: expr.array([expr.ref("user", "email")]),
    subject: "Welcome",
  })
  m.complete("db", "users", { email: "kim@example.test" })
})

// Scenario A drives the real application, then checks the contract.
const start = now()
await signUpThroughTheUi("kim@example.test")
const verified = await seam.verify(signedUp, { window: { start, end: now() } })
verified.snapshot.entries.user?.fields.id?.value // the id the database generated (undefined if ambiguous)

// Scenario B starts at the same seam without replaying A.
const fixture = await seam.setup(signedUp)
```

What the pieces mean:

- **Values.** Plain values are literals, compared exactly and without loss:
  `bigint`, `Decimal`, `Bytes`, `Instant` and the local date-time types are
  their own kinds.
- **Rules.** `rule.*` declares a set of acceptable values. Setup samples one
  member; verification checks membership.
- **References.** `expr.ref(entry, field)` is a lookup in setup (it copies
  the value setup wrote) and an equality in verification, even across stores.
- **Verdict.** A verification is `satisfied`, `violated` or `inconclusive`
  (`result.snapshot.verdict`). An entry is bound only when every way of
  matching the manifest to the stores gives it the same resource; otherwise
  it is ambiguous and nothing about it is recorded. Only a satisfied
  snapshot can be passed as `before`.
- **Constraints.** `complete` and `absent` declare what else must or must
  not exist.

- **Coverage.** `result.coverage` states what the verification checked and
  what it did not: each entry's identity (bound, ambiguous, or undecided when
  the run did not pass), whether `before` pinned it, how each field was checked
  (against its expression, or held at the value `before` observed), the scopes,
  removals and resource types read. For a run that did not pass, it lists what
  was in scope, not what held: only `satisfied` establishes that every listed
  constraint was evaluated and held. It holds no values, makes no query and
  never changes the verdict ([ADR 0015](./docs/adr/0015-verification-coverage.md),
  schema in [docs/coverage.schema.json](./docs/coverage.schema.json)).

A complete, runnable example is in
[examples/signup-flow](./examples/signup-flow). It shows a sign-up scenario
and an upgrade scenario stitched by one contract, across PostgreSQL and
MailPit.
[examples/parking-flow](./examples/parking-flow) is a longer business flow
(proposal, re-proposal, registration) whose steps also run independently from
fixtures. The architecture is in [DESIGN.md](./DESIGN.md), and the guide for
writing adapters is in [docs/adapters.md](./docs/adapters.md).

## What Seam does

A **seam** is the boundary between two test scenarios. The state at that
boundary is declared once, as a **state manifest**, and the same declaration
is used in two directions:

- **setup** materializes it as a **fixture**, so a scenario can start at the
  boundary without replaying earlier steps;
- **verification** checks that a real application run (UI or API) produced
  it, and records the values the run generated (IDs, tokens) as
  **observations** that later scenarios can reference, across stores.

Because the fixture a later scenario starts from comes from the same contract
an earlier scenario verified, the contract cannot silently drift from what the
application really writes. A fixture satisfies that contract, but it is not
necessarily a state the application itself would produce. A rule can accept
values the application never writes, and setup picks one of them
([DESIGN.md](./DESIGN.md) §3).

Seam is not an ORM, a test runner or an environment provisioner. It works next
to environment provisioners, browser automation, test runners, ORMs, emulators
and mock servers, and its core depends on none of them.

## License

MIT
