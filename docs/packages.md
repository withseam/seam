# Install Seam packages

The npm beta is pending. Use the source checkout and local tarballs today.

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
  ./packages/withseam-drizzle-*.tgz pg drizzle-orm
```

- Core provides ESM and declarations for Node 22 or newer and has no
  runtime dependencies.
- SQL uses optional driver peers. Install `pg` for PostgreSQL or `mysql2`
  for MySQL. SQLite uses `node:sqlite`. TypeScript projects that import
  `@withseam/sql/sqlite` need `@types/node` and `"node"` in their configured
  TypeScript `types` list if they set one.
- For Prisma, install the Prisma tarball with the core and SQL tarballs,
  the appropriate driver, and Prisma CLI. See the
  [Prisma generator guide](../packages/prisma/README.md).
- See the [example index](../examples/README.md) for other adapters and
  their dependencies.

## Check the tarballs

`vp run test:packages` builds tarballs, installs them into fresh projects,
checks their TypeScript declarations, and executes the consumers with
Node. For live adapter checks, set `SEAM_TEST_MYSQL_URL`,
`SEAM_TEST_POSTGRES_URL`, `SEAM_TEST_REDIS_URL` and `SEAM_TEST_S3_URL` to
disposable services. Set `SEAM_TEST_PLAYWRIGHT=1` to exercise Chromium.
