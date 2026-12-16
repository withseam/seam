# SQLite without Docker

[`invoice.mjs`](invoice.mjs) creates a draft invoice fixture in an in-memory
SQLite database, reads its generated ID, and checks that the application
marked that invoice paid. The application and Seam share one connection.

Use Node 22.13 or newer. Follow the [local tarball quickstart](../../docs/packages.md#run-the-quickstarts)
to build and run it today. Once the beta is published, you can copy
`invoice.mjs` into a project and install from npm:

```sh
npm install -D @withseam/core@0.2.0-beta.0 @withseam/sql@0.2.0-beta.0
node invoice.mjs
node invoice.mjs --wrong
```

The first run prints `Invoice 1 verified.` The second exits with a
`VerificationError` at `invoice.status`.

See the [SQLite adapter guarantees](../../docs/adapters.md#sqlite) for
supported schemas and file databases.
