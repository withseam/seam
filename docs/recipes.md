# Recipes

## Decide what setup owns

Start with one disposable database per worker. Run migrations and application
seeding before Seam. SQL setup inserts each entry, including inherited ones.
`m.update` edits the expected state. It does not update a database row.

| Population | Who provisions and checks it? | Who changes and removes it? |
| --- | --- | --- |
| Application seed | Bootstrap script, then a readiness check | Application bootstrap or sandbox owner |
| Shared catalog | Environment owner, then a lookup by stable business key | Catalog owner only |
| Login and session | Authentication API, then a current-user check | Auth API logs out or expires the session |
| External parent | Its owner, then a scoped lookup or separate verification | Its owner only |
| Scenario PC and loans | Fixture or application API, then a state assertion | Application during the test, then the disposable sandbox owner |

Use explicit SQL for isolated preparation when no application hooks are
required and you control the schema. For pre-existing state that needs no
changes, verify it directly without setup.

If the PC already exists, check its tag and eligibility and use its current
ID as an input to the loan contract. Leave the PC out of setup. If the
test needs the application to issue a loan or run hooks, use the API and
verify the result. For a disposable graph, start without that PC and
declare both records, linking the loan with `expr.ref`. A literal ID is
valid only for the resolved target. On a fresh target, look it up again.
Stop on missing or ambiguous matches. Recheck external assumptions after
the action when they can change.

Two controls help choose the scope.

| Initial state and action | What can pass | What catches the problem |
| --- | --- | --- |
| Matching flag already exists, no action | A generated ID and `complete` on its tag | A separate initial `absent` check fails. If rows are allowed, compare isolated key sets. |
| Add an unlinked mark in the same zone | `complete` on edges alone | Also close the owned marks in that zone to reject the extra row. |

Even a new key cannot identify the writer under concurrency. Isolate workers
and keep independent response checks. Missing required inputs can be known
from schema metadata. Duplicate keys and races can still surface on insert.
Never remove shared seed to resolve a conflict. Choose a fresh namespace or
switch to verification. After [partial setup](api.md#recovering-after-a-failed-setup),
close and replace the worker's disposable database and rerun migrations and
seed if ownership or write outcomes are uncertain.

Before running, check the target, owners, login, external IDs and initial
absence. After running, check the response, scoped rows and independent
consumer. Repeat in a new sandbox with shifted IDs. See the
[executable loan example](../examples/sqlite/README.md#resume-a-loan).

## Reuse a Drizzle schema

For PostgreSQL, install the core, SQL and Drizzle packages with
`drizzle-orm` and `pg`. Until the beta is published, use the
[local tarballs](packages.md#install-in-an-existing-test-project). Migrate
a disposable test database and set `DATABASE_URL` to its connection string.
This example assumes schema exports named `orders` and `lines` with
generated primary keys. A Drizzle property such as `buyerEmail` maps to
the physical column `buyer_email` that the manifest uses.

```ts
import { createSeam, defineManifest, expr } from "@withseam/core"
import { defineDrizzleStore } from "@withseam/drizzle"
import { postgresDialect } from "@withseam/sql/postgres"
import * as schema from "./db/schema.js"

const db = defineDrizzleStore("db", schema)
const submitted = defineManifest("submitted", (m) => {
  const order = m.entry("order", db.resources.orders, {
    id: expr.generated(),
    buyer_email: "buyer@example.test",
    status: "submitted",
  })
  m.entry("line", db.resources.lines, {
    id: expr.generated(),
    order_id: expr.ref(order, "id"),
    sku: "green-mug",
  })
  m.complete(db.resources.lines, { order_id: expr.ref(order, "id") })
  return { order }
})

const dialect = postgresDialect({ connectionString: process.env.DATABASE_URL! })
const seam = createSeam({ stores: db.bind(dialect) })
try {
  await submitThroughTheApi("buyer@example.test")
  await seam.assert(submitted)
} finally {
  await dialect.close()
}
```

For MySQL, use your MySQL Drizzle tables, `mysql2` and
`mysqlDialect` from `@withseam/sql/mysql`. Resource keys follow table
exports. Fields follow database column names and Seam's SQL value types.
For Prisma, see the [Prisma generator guide](../packages/prisma/README.md).
For plain SQL, see the [SQLite quickstart](../examples/sqlite/README.md)
or [PostgreSQL introspection example](../examples/README.md#run-the-mysql-or-postgresql-fixture).

## Split a flow into separate tests

Define the expected result of each action with a manifest. Use a verified
snapshot to continue a full-flow test, or set up the preceding contract
in a fresh test to run an individual action.

```ts
const approved = submitted.extend("approved", (m) => {
  m.update(submitted.handles.order, { status: "approved" })
})
const before = await seam.setup(submitted)
const id = before.get(submitted.handles.order, "id")
if (id.status !== "observed") throw new Error("Expected an order ID")

await approveThroughTheApi(id.value)
await seam.assert(approved, { before })
```

See the [parking flow](../examples/parking-flow/README.md) for both styles
in one test suite.

## Check a row and its welcome email

Declare both stores in one manifest and take the recipient from the
user's declared email. A Mailpit fixture needs an explicit sender.
In this builder, `user` is the handle returned by the database entry.

```ts
m.entry("welcome", mail.messages, {
  id: expr.generated(),
  from: "noreply@shop.example",
  to: expr.array([expr.ref(user, "email")]),
  subject: "Welcome",
})
```

Configure Mailpit as a second store alongside the database. Capture an
`Instant` before the action and another after it, and pass them as
`window: { start, end }` to `seam.assert`. Setup sends fixture mail.
Seam excludes those fixture messages as evidence that the application
sent a new event.

See the [Mailpit adapter setup](../packages/mailpit/README.md) and the
[signup and upgrade tests](../examples/signup-flow/src/__tests__/scenarios.integration.test.ts).

## Isolate parallel tests and time-dependent state

Give each parallel test process or Playwright worker its own test database,
or use private namespaces and declare the matching scopes. A unique
customer ID does not isolate an inbox, cache or browser page by itself.
Use separate Chromium contexts and connect a fresh Runtime Bridge after
reloading a document.

Use `expr.generated()` for DB-assigned identities and defaults that only
need to be observed. Use `rule.uuid()` when the value must be a UUID.
Use `rule.instantInWindow()` for an absolute timestamp the application
writes during the test, with explicit window bounds. A zone-less SQL
timestamp is a `LocalDateTime` rather than an absolute instant.
