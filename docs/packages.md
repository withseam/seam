# Install Seam packages

Install the published packages in a Node 22+ test project. Use the same version
of every Seam package in your project.

```sh
npm install -D @withseam/core@0.2.0
```

For SQLite on Node 22.13 or newer, also install `@withseam/sql@0.2.0`.
For a PostgreSQL project using Drizzle, install:

```sh
npm install -D @withseam/core@0.2.0 @withseam/sql@0.2.0 \
  @withseam/drizzle@0.2.0 'pg@^8.23.1' drizzle-orm
```

To capture MySQL or PostgreSQL state, add `@withseam/cli@0.2.0` and see the
[capture guide](capture.md).
For Prisma, see the [generator guide](../packages/prisma/README.md). The
remaining build and tarball instructions are for checkout and local testing.

## Use candidate tarballs you already have

In a fresh Node 24 project, copy the archives and the
[standalone Memory script](../examples/getting-started.mjs) into the
project, then run:

```sh
npm init -y
npm install -D ./withseam-core-0.2.0.tgz
node getting-started.mjs
node getting-started.mjs --wrong
```

The last command deliberately fails at `shipment.status`. For an existing
Drizzle test project, add the matching SQL and Drizzle archives and a driver
as in the [install command below](#install-in-an-existing-test-project).

## Run the quickstarts

Use Node 22.13 or newer to run both examples, and run these commands from a
checkout of [withseam/seam](https://github.com/withseam/seam) with Vite+
(`vp`) installed. The commands create a fresh project outside the checkout.

```sh
demo="$(mktemp -d)"
vp install
vp run pack:packages "$demo/packages"
cp examples/getting-started.mjs examples/sqlite/invoice.mjs "$demo/"

cd "$demo"
npm init -y
npm install -D ./packages/withseam-core-*.tgz
node getting-started.mjs
node getting-started.mjs --wrong
```

The first run prints `Shipment verified.` The second exits with a
`VerificationError` at `shipment.status`. Now try SQLite in the same project:

```sh
npm install -D ./packages/withseam-sql-*.tgz
node invoice.mjs
node invoice.mjs --wrong
```

The first run prints `Invoice 1 verified.` The second exits with a
`VerificationError` at `invoice.status`.

## Install in an existing test project

Run `vp run pack:packages` at the repository root to build all the tarballs
into `dist/packages/`. You can pass a fresh output directory as an argument.
Use matching tarballs from the same build, and install an adapter and its
Seam dependencies together from that directory. For example, for
PostgreSQL with Drizzle and tarballs copied under `./packages`:

```sh
npm install -D ./packages/withseam-core-*.tgz ./packages/withseam-sql-*.tgz \
  ./packages/withseam-drizzle-*.tgz 'pg@^8.23.1' drizzle-orm
```

- Core provides ESM and declarations for Node 22 or newer and has no
  runtime dependencies.
- SQL uses optional driver peers. Install `pg@^8.23.1` for PostgreSQL or `mysql2`
  for MySQL. SQLite uses `node:sqlite`. TypeScript projects that import
  `@withseam/sql/sqlite` need `@types/node` and `"node"` in their configured
  TypeScript `types` list if they set one.
- For Prisma, install the Prisma tarball with the core and SQL tarballs,
  the appropriate driver, and Prisma CLI. See the
  [Prisma generator guide](../packages/prisma/README.md).
- See the [example index](../examples/README.md) for other adapters and
  their dependencies.

For TypeScript tests in a Node ESM project, use `strict`, `module: "NodeNext"`
and `noEmit` in `tsconfig.json`. Check with the TypeScript compiler in addition
to running the tests. Node can strip TypeScript syntax without checking it.
Set `allowImportingTsExtensions: true` if tests use explicit `.ts` import
paths and you run them directly on Node 24.
With a minimal Drizzle install, `skipLibCheck: true` avoids type errors from
Drizzle's optional driver declarations while keeping checks on your test code.

## Check the tarballs

`vp run test:packages` builds tarballs, installs them into fresh projects,
checks their TypeScript declarations, and executes the consumers with
Node. For live adapter checks, set `SEAM_TEST_MYSQL_URL`,
`SEAM_TEST_POSTGRES_URL`, `SEAM_TEST_REDIS_URL` and `SEAM_TEST_S3_URL` to
disposable services. The GCS, Firestore, Firebase Auth and Mailpit package
checks use `SEAM_TEST_GCS_URL`, `SEAM_TEST_FIRESTORE_URL`,
`SEAM_TEST_FIREBASE_AUTH_URL` and `SEAM_TEST_MAILPIT_URL` on loopback.
Set `SEAM_TEST_PLAYWRIGHT=1` to exercise Chromium.

For release candidates and the isolated registry audit, see
[Releasing Seam](releasing.md).
