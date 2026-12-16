# Runnable Seam examples

Start with [the local tarball instructions](../docs/packages.md). Each example
uses the same manifest for fixture setup and verification.

| Start with | Example |
| --- | --- |
| No database | [Memory shipment quickstart](../docs/packages.md#run-the-quickstarts) |
| SQL without Docker | [SQLite invoice](sqlite/README.md) |
| MySQL with Drizzle | [Typed MySQL table](../scripts/package-smoke/mysql.ts) |
| PostgreSQL without an ORM | [SQL introspection](../scripts/package-smoke/postgres.ts) |
| PostgreSQL with Drizzle | [Bind an application schema](../docs/recipes.md#reuse-a-drizzle-schema) |
| Prisma | [Generate schema types for MySQL or PostgreSQL](../packages/prisma/README.md) |
| Redis or Valkey | [Cache entry and its expiration](redis-cache.mjs) |
| S3-compatible object storage | [Upload a receipt against RustFS](../packages/s3/README.md) |
| Chromium browser state | [Cart in session storage](playwright-browser-state/README.md) |
| Vue and React application state | [Pinia and Zustand runtime bridge](runtime-bridge/README.md) |
| Nuxt application state | [Hydrated Nuxt `useState`](runtime-nuxt/README.md) |

## Run the MySQL or PostgreSQL fixture

Install the matching tarballs and driver as described in the package guide.
Copy `mysql.ts` or `postgres.ts` to the root of your external project. The
examples use a disposable database named, for example, `seam_test`. They
create and drop one unique table for the run.

Set `SEAM_SQL_EXAMPLE` to `mysql` or `postgres`, and `SEAM_SQL_URL` to your
test database's connection string. Run this from the example's project on
Node 24:

```sh
npm pkg set type=module
node --input-type=module <<'EOF'
const { SEAM_SQL_EXAMPLE: example, SEAM_SQL_URL: url } = process.env
if (!url || !["mysql", "postgres"].includes(example)) {
  throw new Error("Set SEAM_SQL_EXAMPLE and SEAM_SQL_URL for your test database")
}
const { main } = await import(`./${example}.ts`)
await main(url)
EOF
```

For a longer business scenario, see the [parking flow](parking-flow/README.md)
or [PostgreSQL and Mailpit signup tests](signup-flow/src/__tests__/scenarios.integration.test.ts).
