# Seam

Seam is a state contract engine for end-to-end and API integration tests.
Describe what your application should leave behind in a **manifest**. Verify
a real run against it, or use the same manifest to set up the starting
state of the next test. A manifest can cover rows, emails, objects, and
other state across stores.

In a test with your application's actions and manifests:

```ts
await signUpThroughTheApi()
const before = await seam.assert(signedUp)

await upgradeThroughTheApi()
await seam.assert(upgraded, { before })
```

Here `upgraded` extends `signedUp` with the changes the upgrade should make.
`assert` checks the manifest and returns a snapshot you can pass forward.
To test the upgrade on its own, start with
`const before = await seam.setup(signedUp)` in fresh test stores.

## Try it

Use Node 22 or newer. Install Seam in your test project:

```sh
npm install -D @withseam/core@0.2.0
```

See the [package guide](docs/packages.md) for adapters, local tarballs,
and contributor quickstarts.

Run the [standalone memory example](examples/getting-started.mjs) with
`node getting-started.mjs`. It creates an open shipment, simulates the
application shipping it, and asserts the resulting state. Run it with
`--wrong` to see a failed assertion.

For real SQL without Docker, run the [SQLite invoice example](examples/sqlite/README.md)
with Node 22.13 or newer. It uses Node's built-in SQLite and shows how to
read a generated primary key from a fixture snapshot.

## Use Seam in your tests

- [Concepts](docs/concepts.md) explains manifests, generated values,
  references, scopes and how snapshots carry observations forward.
- [Recipes](docs/recipes.md) shows how to connect Drizzle to PostgreSQL or
  MySQL, split a flow into fixtures, and check mail alongside database rows.
- [API guide](docs/api.md) covers the assertion, verification, setup and
  cleanup calls and their results.
- [Capture](docs/capture.md) reads the current state of your stores and
  shows what a business step changed, before you declare it.
- [Runnable examples](examples/README.md) includes SQL introspection,
  browser and application state, Redis and object storage.

## Packages

| Package                                                 | Use it for                                                      |
| ------------------------------------------------------- | --------------------------------------------------------------- |
| [`@withseam/core`](packages/core/README.md)             | Manifests, snapshots, the memory store, and the adapter testkit |
| [`@withseam/sql`](packages/sql/README.md)               | PostgreSQL, MySQL and SQLite                                    |
| [`@withseam/drizzle`](packages/drizzle/README.md)       | Typed PostgreSQL and MySQL resources from Drizzle tables        |
| [`@withseam/prisma`](packages/prisma/README.md)         | Generate typed PostgreSQL and MySQL resources from Prisma ORM 7 |
| [`@withseam/mailpit`](packages/mailpit/README.md)       | Mailpit messages                                                |
| [`@withseam/playwright`](packages/playwright/README.md) | Chromium cookies, Web Storage and test-only application state   |
| [`@withseam/gcs`](packages/gcs/README.md)               | Google Cloud Storage objects                                    |
| [`@withseam/s3`](packages/s3/README.md)                 | S3-compatible object storage, tested with RustFS                |
| [`@withseam/firebase`](packages/firebase/README.md)     | Firestore documents and Firebase Auth users                     |
| [`@withseam/redis`](packages/redis/README.md)           | Redis and Valkey string keys and their expiration               |
| [`@withseam/cli`](packages/cli/README.md)               | `seam capture` and `seam diff` for MySQL and PostgreSQL         |

See [adapter guarantees and authoring](docs/adapters.md) and the
[engine design](DESIGN.md).

## Project status

Follow the [roadmap](https://github.com/withseam/seam/issues/19). The earlier
`drizzle-seam` 0.1.x implementation is frozen on the
[`legacy/drizzle-seam` branch](https://github.com/withseam/seam/tree/legacy/drizzle-seam).
The new engine uses manifests and the `@withseam` packages.

MIT
