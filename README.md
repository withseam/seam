# Seam

> Define your expected state once. Use it for both setup and verification.

End-to-end and API tests usually describe the same state twice: once as
fixture data to start from, and again as assertions about what the
application wrote. Seam replaces both with one **manifest**, a typed
declaration of the state at a point in a scenario, across databases and other
stores.

- **Verify** a real run against it. Generated ids and timestamps are observed,
  not guessed, and references between rows, even across stores, are checked.
- **Set it up** as the fixture of the next scenario, so a long business flow
  can be tested one step at a time without replaying the earlier steps.
- **Reuse your schema.** Field names and types come from your Drizzle tables
  or generated Prisma descriptors, or from a typed description you supply.
  TypeScript checks the manifest against those types.

Seam is not released yet ([status](#status)).

## Getting started

Build and install [a local tarball](./docs/packages.md), then run the
[one-file example](./examples/getting-started.mjs) with Node 22 or 24. It
uses memory, so you can try setup and verification without a database.

The [in-memory SQLite example](examples/sqlite/README.md) uses a real SQL
database without a driver dependency or Docker.

## Example: PostgreSQL, Drizzle and Mailpit

```ts
import {
  Instant,
  createSeam,
  defineManifest,
  defineStore,
  expr,
  rule,
  testTargets,
} from "@withseam/core"
import { drizzleSchema, drizzleTables } from "@withseam/drizzle"
import { mailpitSchema, mailpitStore } from "@withseam/mailpit"
import { sqlStore } from "@withseam/sql"
import { postgresDialect } from "@withseam/sql/postgres"
import * as schema from "./db/schema" // your Drizzle tables

// What manifests may name: your tables and the mailbox, with their types.
const db = defineStore("db", drizzleSchema(schema))
const mail = defineStore("mail", mailpitSchema)

// The state after a visitor signs up, declared once.
const signedUp = defineManifest("signedUp", (m) => {
  const user = m.entry("user", db.users, {
    id: expr.generated(), // the database assigns it; verification observes it
    email: "kim@example.test",
    plan: "free",
    created_at: rule.instantInWindow(),
  })
  m.entry("welcome", mail.messages, {
    id: expr.generated(),
    to: expr.array([expr.ref(user, "email")]), // a reference across stores
    subject: "Welcome",
  })
  // Exactly one user with this address.
  m.complete(db.users, { email: "kim@example.test" })
  return { user }
})

// Where the stores are, for this test run.
const seam = createSeam({
  stores: {
    db: sqlStore({
      dialect: postgresDialect({ connectionString: process.env.DATABASE_URL! }),
      tables: drizzleTables(Object.values(schema)),
    }),
    mail: mailpitStore({ url: "http://127.0.0.1:8025" }),
  },
  // Databases named as test ones (seam_test) are allowed by default; a mailbox
  // has no name, so it is allowed explicitly.
  targets: [testTargets, { system: "mailpit", endpoint: "127.0.0.1:8025" }],
})
const now = () => Instant.fromEpochMilliseconds(Date.now())

// Scenario A: drive the application, then check the state it left.
const start = now()
await signUpThroughTheApi("kim@example.test")
const result = await seam.verify(signedUp, { window: { start, end: now() } })
expect(result.passed).toBe(true)

// Scenario B: in a separate test with fresh stores, build the fixture directly.
const fixture = await seam.setup(signedUp)
const id = fixture.get(signedUp.handles.user, "id")
if (id.status === "observed") console.log(id.value)
```

A later state extends an earlier one and names the entries it changes:

```ts
const upgraded = signedUp.extend("upgraded", (m) => {
  m.update(signedUp.handles.user, { plan: "pro" })
})
```

What the pieces mean:

- **`expr.generated()`**: a value the store assigns at setup. Verification
  cannot predict it and records the observed value when the entry is bound.
- **`rule.*`**: a set of acceptable values. Setup picks one member;
  verification checks membership. See [built-in and custom rules](./docs/rules.md).
- **`expr.ref(entry, field)`**: the value of another entry's field. Setup
  copies what it wrote; verification checks equality.
- **`complete` / `absent`**: what else must or must not exist. Anything a
  manifest does not declare is not checked.
- **Plain values** are compared exactly: `bigint`, `Decimal`, `Bytes`,
  `Instant` and local dates and times are distinct kinds.
- **Verdict**: `satisfied`, `violated` or `inconclusive`. `result.failures`
  names each failing path.

Without Drizzle, describe a table by hand with `resourceType`, or use
`resource(store, name)` for a store without static types. The store still
checks the manifest when it is bound.

`snapshot.get(entry, field)` returns a typed observation with its provenance.
An observed `null` is a value. The other statuses are `unobserved` (the field
was not read), `ambiguous` (more than one identity fits), `absent` (the
snapshot has no such declaration), and `secret` (the field is private).
When you describe a resource by hand, its field types must match the values
the adapter returns, including fields that the manifest leaves unconstrained.

More [runnable examples](./examples/README.md), including independent package
installs and the services each test needs:

- [examples/signup-flow](./examples/signup-flow): sign-up and upgrade, stitched by one contract, across PostgreSQL and MailPit, without an ORM.
- [examples/parking-flow](./examples/parking-flow): a longer business flow (propose, re-propose, register) whose steps also run alone from fixtures.

## More

- **Chaining scenarios.** `verify(next, { before: result.snapshot, window })`
  also checks that what the earlier run observed stayed as it was, unless the
  newer manifest declares a change.
- **Coverage.** `result.coverage` states what the verification checked: each
  entry's identity, how each field was checked, the scopes and the resource
  types read. It holds no values and never changes the verdict
  ([ADR 0015](./docs/adr/0015-verification-coverage.md)).
- **Cleaning up fixtures.** `await seam.cleanup(fixture)` removes owned fixture
  data on supported resources. Pass the original `SetupError` to clean up a
  failed setup. The result lists what remains. The memory adapter supports
  cleanup for persistent resources ([ADR 0020](./docs/adr/0020-setup-owned-cleanup.md)).
- **Connection guard.** Every run first checks what each store is connected
  to. It catches configuration mistakes; it does not replace separate
  credentials ([ADR 0017](./docs/adr/0017-connection-guard.md)).
- **What a pass means.** A fixture satisfies its contract, but it is not
  necessarily a state the application itself would produce, and a pass covers
  only what the manifest declares ([DESIGN.md](./DESIGN.md) §3).
- **Client app state.** The [Runtime Bridge](./docs/adapters.md#application-runtime-state)
  reads and restores state the app explicitly exposes in a test build.
  Examples use [Pinia and Zustand](./examples/runtime-bridge/README.md)
  and [hydrated Nuxt state](./examples/runtime-nuxt/README.md).

## Advanced: sharing a sandbox

`createSeam({ stores })` gives each instance its own sandbox. Instances that
work against the same stores can share a sandbox to see each other's setup
and verification history. Pass `createSandbox({ stores })` to each instance
as `createSeam({ sandbox })`. Runs are serialized within a shared sandbox.
See [DESIGN.md](./DESIGN.md) §12.

## Packages

| Package         | What it is                                                                                                                                    |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `@withseam/core`     | Manifests, values, rules, setup and verification; a memory store; the adapter conformance kit (`@withseam/core/testkit`). No runtime dependencies. |
| `@withseam/sql`      | Relational stores and schema introspection (`@withseam/sql/mysql`, `@withseam/sql/postgres`, `@withseam/sql/sqlite`).                                        |
| `@withseam/drizzle`  | Typed resources and the relational schema from Drizzle tables.                                                                                |
| `@withseam/prisma`   | [Prisma 7 generator](./packages/prisma/README.md) for typed resources and SQL metadata for MySQL and PostgreSQL.                               |
| `@withseam/mailpit`  | MailPit messages, as event resources.                                                                                                         |
| `@withseam/playwright` | [Scoped Chromium cookies and Web Storage](./examples/playwright-browser-state/README.md), plus a [test-only Runtime Bridge](./docs/adapters.md#application-runtime-state). |
| `@withseam/gcs`      | Google Cloud Storage objects.                                                                                                                 |
| `@withseam/s3`       | S3-compatible object storage, verified against RustFS.                                                                                         |
| `@withseam/firebase` | Firestore documents and Firebase Auth users.                                                                                                  |
| `@withseam/redis`    | Namespaced Redis and Valkey string keys with exact expiry. [Example](./examples/redis-cache.mjs).                                             |

Seam is not an ORM, a test runner or an environment provisioner. It works next
to them, and its core depends on none of them. The architecture is in
[DESIGN.md](./DESIGN.md), the decisions in [docs/adr](./docs/adr), and the
guide for writing adapters in [docs/adapters.md](./docs/adapters.md).

## Status

Seam has not been released, and its packages are not published yet. The
roadmap is [#19](https://github.com/withseam/seam/issues/19).

Seam was formerly **drizzle-seam**, redesigned from first principles without
backward compatibility. The drizzle-seam implementation is frozen on the
[`legacy/drizzle-seam`](https://github.com/withseam/seam/tree/legacy/drizzle-seam)
branch; the `drizzle-seam` npm package (0.1.x) stays published but receives no
new versions.

## License

MIT
