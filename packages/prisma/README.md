# Seam for Prisma ORM 7

`@withseam/prisma` is a Prisma ORM 7 generator for MySQL and PostgreSQL. It reads
Prisma's schema metadata at generation time and writes a TypeScript module
for `@withseam/core` and `@withseam/sql`. Seam uses the existing SQL dialect and
requires no Prisma Client in the tests.

Use Node 22.12 or newer on the 22.x line, or Node 24 or newer. Install
the Seam generator and its SQL and core dependencies with Prisma CLI
7.10.1 and your SQL driver. For example, on PostgreSQL:

```sh
npm install -D @withseam/prisma@0.2.0-beta.0 @withseam/core@0.2.0-beta.0 \
  @withseam/sql@0.2.0-beta.0 prisma@7.10.1 'pg@^8.23.1'
```

Add the generator next to your existing generators in `schema.prisma`:

```prisma
generator seam {
  provider = "seam-prisma"
  output   = "../test/generated/seam"
}
```

Run `npm exec -- prisma generate` (select `--generator seam` if you want to emit
only the Seam schema). Import the two exports from the generated file:

```ts
import { createSeam, defineManifest, defineStore, expr } from "@withseam/core"
import { sqlStore } from "@withseam/sql"
import { postgresDialect } from "@withseam/sql/postgres"
import { prismaSchema, prismaTables } from "./generated/seam/schema.js"

const db = defineStore("db", prismaSchema)
const dialect = postgresDialect({ connectionString: process.env.DATABASE_URL! })
const seam = createSeam({ stores: { db: sqlStore({ dialect, tables: prismaTables }) } })

const signedUp = defineManifest("signedUp", (m) =>
  m.entry("user", db.User, { user_id: expr.generated(), email: "kim@example.test" }),
)

try {
  await seam.setup(signedUp)
  await seam.assert(signedUp)
} finally {
  await dialect.close()
}
```

Here the Prisma model is `User`, the primary key uses
`@map("user_id")`, and its default is `autoincrement()`. Resource handles use
the model names. Fields, references and enum values use their database names.
Declare fixture values for Prisma-only defaults such as `uuid()` and
`cuid()`, and for `@updatedAt` fields without a database default.

Prisma's default PostgreSQL `timestamp(3)` and MySQL `DATETIME(3)` use
Seam's `LocalDateTime`. PostgreSQL `@db.Timestamptz` and MySQL
`@db.Timestamp` use `Instant`. Migrate the test database before running the
tests and regenerate after updating the schema.

The generator covers the columns Prisma exposes in its generator metadata.
Prisma omits ignored and unsupported fields, and relation objects are not
columns. An explicit join model can be represented using its physical
columns. Scalar lists, explicit database namespaces, models without a
primary key, and types unsupported by `@withseam/sql` are refused. Prisma ORM 8
uses a different generator interface.

For a local build of the generator, follow the
[package build guide](https://github.com/withseam/seam/blob/main/docs/packages.md).
Install the core, SQL and Prisma tarballs together with the driver for
your database.
