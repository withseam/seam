# SQLite without Docker

[`invoice.mjs`](invoice.mjs) creates a draft invoice fixture in an in-memory
SQLite database, reads its generated ID, and checks that the application
marked that invoice paid. The application and Seam share one connection.

Use Node 22.13 or newer. For the published beta, copy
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

## Resume a loan

Copy [reuse.ts](reuse.ts) into a fresh directory with the packages above.
Use Node 22.13+ and a module project. For a source checkout, the SQLite
consumer in the [package tests](../../docs/packages.md) also runs this file.

```sh
npm init -y
npm pkg set type=module
npm install -D @withseam/core@0.2.0-beta.0 @withseam/sql@0.2.0-beta.0 typescript@5.9.3 @types/node@24
npx tsc --strict --target ES2022 --module NodeNext reuse.ts
node reuse.js
```

Each run migrates a fresh in-memory database, seeds a user and binds a
local session through a small in-process API. This models a login boundary
without a network server or credential handling. Run the fixture path first
to prove that no earlier checkout is needed.

- **API path.** Checkout generates a ticket and uses the database default
  for status. Assert the resulting loan, including two prior renewals.
  After a successful check-in on the unshifted API path, deliberately reset
  the counter. Both the independent join and the contract must reject it.
- **Same object.** Setup uses that exact manifest with a sampled ticket,
  an explicit status and a generated PC key. Both paths check in by ticket,
  inspect the response and join the persisted loan to its PC. Coverage
  shows the observed ticket was carried and status was redeclared.
  Completeness covers only this employee's loans.
- **Negative control.** With a spare PC at ID 1, the API path resolves to
  PC-A at ID 2. Setup and readback also pass on the shifted fixture, but
  its sampled path points to the spare. The example asserts that this
  independent check fails. Check-in still works because it uses the ticket.
  A passing pattern only checks the spelling of the path.
- **Rebuilt contract.** Employee 9 needs a fresh builder call. No snapshot
  crosses databases and no SQL repair is applied.

Expect five lines. Only the shifted fixture prints `path resolved to spare`.
Direct setup skips checkout hooks. Verify any email, files or other effects
separately, or use the API to create them. These checks cover one successor,
not every state the application can reach. See [ownership](../../docs/recipes.md#decide-what-setup-owns).
