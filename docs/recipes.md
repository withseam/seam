# Recipes

## Reuse a Drizzle schema

For PostgreSQL, install the core, SQL and Drizzle packages with
`drizzle-orm` and `pg`. Until the beta is published, use the
[local tarballs](packages.md#install-in-an-existing-test-project). Migrate
a disposable test database and set `DATABASE_URL` to its connection string.
This example assumes your schema exports a `users` table with a generated
`id` and an `email` column.

```ts
import { createSeam, defineManifest, expr } from "@withseam/core"
import { defineDrizzleStore } from "@withseam/drizzle"
import { postgresDialect } from "@withseam/sql/postgres"
import * as schema from "./db/schema.js"

const db = defineDrizzleStore("db", schema)
const signedUp = defineManifest("signedUp", (m) => ({
  user: m.entry("user", db.resources.users, {
    id: expr.generated(),
    email: "kim@example.test",
  }),
}))

const dialect = postgresDialect({ connectionString: process.env.DATABASE_URL! })
const seam = createSeam({ stores: db.bind(dialect) })
try {
  await signUpThroughTheApi("kim@example.test")
  await seam.assert(signedUp)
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
const before = await seam.setup(signedUp)
const id = before.get(signedUp.handles.user, "id")
if (id.status !== "observed") throw new Error("Expected a user ID")

await upgradeThroughTheApi(id.value)
await seam.assert(upgraded, { before })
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
