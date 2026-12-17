# Seam 0.2.0-beta.0

Seam is a state contract engine for end-to-end and API integration tests.
Define your expected state once. Use it for both setup and verification.
Check what your application did, then use the same manifest to set up
the next test. A single manifest can cover state across multiple stores.

```ts
await signUpThroughTheApi();
const before = await seam.assert(signedUp);

await upgradeThroughTheApi();
await seam.assert(upgraded, { before });
```

To run the upgrade on its own, start with `seam.setup(signedUp)` in fresh
test stores. Seam can observe generated IDs, check references between
records and carry earlier observations forward.

## Install the beta

```sh
npm install -D @withseam/core@0.2.0-beta.0
```

Copy [`getting-started.mjs`](https://github.com/withseam/seam/blob/seam-v0.2.0-beta.0/examples/getting-started.mjs)
into your project and run `node getting-started.mjs`. Add `--wrong` to
see the assertion fail.

The packages use the npm `beta` tag. Install the same version of each
Seam adapter you use. Core uses Node 22 or newer. The SQLite adapter uses
Node's built-in SQLite and needs Node 22.13 or newer.

- [SQLite invoice example](https://github.com/withseam/seam/tree/seam-v0.2.0-beta.0/examples/sqlite)
- [PostgreSQL and MySQL recipes](https://github.com/withseam/seam/blob/seam-v0.2.0-beta.0/docs/recipes.md)

## Packages in this release

- `@withseam/core` provides manifests, setup, assertion, snapshots and the
  in-process memory store.
- `@withseam/sql` supports PostgreSQL, MySQL and SQLite.
  `@withseam/drizzle` reuses your Drizzle schema for PostgreSQL and MySQL.
  `@withseam/prisma` generates Seam metadata for PostgreSQL and MySQL
  from Prisma ORM 7. The generator is named `seam-prisma`.
- `@withseam/mailpit` covers mail, `@withseam/redis` covers Redis and
  Valkey string keys, and `@withseam/playwright` covers Chromium storage
  and explicitly registered test-only application state.
- `@withseam/gcs` covers Google Cloud Storage, `@withseam/s3` covers
  S3-compatible storage tested with RustFS, and `@withseam/firebase`
  covers Firestore documents and Firebase Auth users.

This is the first beta of the redesigned Seam engine. Existing
`drizzle-seam` tests need to be rewritten as manifests and moved to the
`@withseam` packages. The `drizzle-seam` 0.1.x implementation is available
on the [legacy branch](https://github.com/withseam/seam/tree/legacy/drizzle-seam).

Please report problems with a minimal manifest and the affected adapter.
[Open an issue](https://github.com/withseam/seam/issues/new).
