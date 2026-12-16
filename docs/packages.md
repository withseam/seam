# Build and install the packages locally

Run `vp run pack:packages` at the repository root. It produces a tarball for
each package in `dist/packages/`. Pass a directory as an argument to write
the tarballs somewhere else.

Tarballs contain ESM for Node 22 or newer, `.d.ts` files, the README and the
license. Public entry points such as `@withseam/core/testkit`, `@withseam/sql/sqlite`
and `@withseam/playwright/runtime` resolve to those built files. Workspace
dependencies use the exact versions of the corresponding tarballs. The
tarballs are private.

Install the tarballs you need together in a project outside this repository.
The following examples assume the tarballs are under `./packages` in that
project and use the workspace's current `0.2.0-beta.0` version:

```sh
# Memory store, with no database or ORM
npm install ./packages/withseam-core-0.2.0-beta.0.tgz

# SQLite, with no driver or Docker (Node 22.13+ or 24)
npm install ./packages/withseam-core-0.2.0-beta.0.tgz ./packages/withseam-sql-0.2.0-beta.0.tgz

# PostgreSQL, with no ORM
npm install ./packages/withseam-core-0.2.0-beta.0.tgz ./packages/withseam-sql-0.2.0-beta.0.tgz pg

# MySQL with Drizzle schema types
npm install ./packages/withseam-core-0.2.0-beta.0.tgz ./packages/withseam-sql-0.2.0-beta.0.tgz \
  ./packages/withseam-drizzle-0.2.0-beta.0.tgz mysql2 drizzle-orm

# PostgreSQL with Prisma 7 schema types
npm install --save-dev ./packages/withseam-core-0.2.0-beta.0.tgz ./packages/withseam-sql-0.2.0-beta.0.tgz \
  ./packages/withseam-prisma-0.2.0-beta.0.tgz pg prisma@7.10.1

# Redis or Valkey, with the client used by the runnable example
npm install ./packages/withseam-core-0.2.0-beta.0.tgz ./packages/withseam-redis-0.2.0-beta.0.tgz @redis/client@^5.12.5

# S3-compatible object storage, with the SDK used by the example
npm install ./packages/withseam-core-0.2.0-beta.0.tgz ./packages/withseam-s3-0.2.0-beta.0.tgz @aws-sdk/client-s3

# Chromium browser storage and the application Runtime Bridge
npm install ./packages/withseam-core-0.2.0-beta.0.tgz ./packages/withseam-playwright-0.2.0-beta.0.tgz playwright@^1.66.0
vp exec playwright install chromium
```

`@withseam/core` has no runtime dependencies. `@withseam/sql` has optional driver
peers, so install `mysql2` or `pg` according to the dialect you import.
`@withseam/drizzle` uses your installed `drizzle-orm` and the SQL package.
See the [Prisma generator guide](../packages/prisma/README.md) for generation
and the supported schema constructs.

The `@withseam/sql/sqlite` entry point uses Node's own SQLite driver. See the
[SQLite example](../examples/sqlite/README.md). TypeScript projects using
that entry point need `@types/node` as a development dependency and `"node"`
in their TypeScript `types` option.

After installing the core tarball, copy [`getting-started.mjs`](../examples/getting-started.mjs)
to the same project and run `node getting-started.mjs`. It sets up an open
shipment in memory, simulates the application shipping it, and checks the
result against the next contract. It needs no external services.
See [the example index](../examples/README.md) for the S3, browser storage
and Runtime Bridge examples and the services each one needs.

Run `vp run test:packages` to build the tarballs and check npm installation,
TypeScript declarations and ordinary Node ESM execution in fresh external
projects. Set `SEAM_TEST_MYSQL_URL` and `SEAM_TEST_POSTGRES_URL` to test
databases to run the SQL and Prisma examples. Set `SEAM_TEST_REDIS_URL` for
the Redis example and `SEAM_TEST_PLAYWRIGHT=1` for Chromium. Set
`SEAM_TEST_S3_URL` to a disposable test endpoint to exercise the S3 package
with real requests. Without it, the local S3 check covers imports and types
only. CI runs both the package check and the S3 integration suite against
RustFS.
