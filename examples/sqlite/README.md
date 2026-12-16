# SQLite getting started

This example creates an invoice fixture in an in-memory SQLite database.
The application marks the invoice paid, then Seam verifies the payment
against a child manifest.

From the repository root, with Node 22.13 or later in the Node 22 line or
Node 24:

```sh
vp install
vp run test packages/sql/src/__tests__/sqlite-getting-started.integration.test.ts
```

The example reuses one SQLite connection for the application and Seam.
`createSeam` allows this in-memory connection by default.

See the [runnable test](../../packages/sql/src/__tests__/sqlite-getting-started.integration.test.ts)
and the [SQLite adapter guarantees](../../docs/adapters.md#sqlite).
