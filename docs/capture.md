# Capture

Capture. Declare. Resume. Run part of a business flow by hand or with any
tool, capture the state before and after, and read what changed. Then write
the part you care about as a Seam manifest and use it for setup and
verification in your tests. A capture is never an expectation: Seam does not
turn observed data into expected values (ADR 0032).

```sh
npm install -D @withseam/cli@0.2.0
npx seam capture before
# operate the application
npx seam capture inquiry-created
npx seam diff before inquiry-created
```

Each command runs once and exits. There are no sessions, watchers or
background processes.

## Configuration

The CLI reads `seam.config.ts` (or `.mts`, `.js`, `.mjs`) in the current
directory, or the file passed with `--config`. Its default export is what
your tests pass to `createSandbox`: the options object, or a function that
returns it. Import the same module from your tests, so the CLI and the tests
use the same stores and the same connection guard.

```ts
// seam.config.ts
import { sqlStore } from "@withseam/sql"
import { postgresDialect } from "@withseam/sql/postgres"

export default () => ({
  stores: {
    db: sqlStore({
      dialect: postgresDialect({ connectionString: process.env.DATABASE_URL! }),
      tables: [],
    }),
  },
})

export const capture = {
  redact: ["customers.email"],
  exclude: ["schema_migrations"],
}
```

The connection guard (ADR 0017) runs before anything is read. Without
`targets`, only databases whose names contain `test` are allowed.

Node loads a TypeScript configuration natively from Node 22.18. On older
Node versions, use `seam.config.mjs`. Native loading does not rewrite
imports, so a TypeScript configuration that imports other local TypeScript
files must name them with their `.ts` extension.

`capture` settings narrow what the CLI reads. They never add connections.

| Setting    | Meaning                                                                                         |
| ---------- | ----------------------------------------------------------------------------------------------- |
| `stores`   | Store names to capture. Default: every store.                                                   |
| `include`  | Tables to capture, as `"table"` or `"store.table"`, or a RegExp tested on `"store.table"`.      |
| `exclude`  | Tables to leave out, in the same form. Excluded tables are still listed.                        |
| `redact`   | Columns kept only as a keyed digest: `"table.column"`, `"store.table.column"` or a RegExp.      |
| `digest`   | Tables kept as their primary key and a keyed digest per row. Changes are detected, values not. |
| `maxRows`  | Rows per table. Default 100,000.                                                                |
| `maxBytes` | Encoded bytes per table. Default 64 MiB.                                                        |

A `redact` or `digest` pattern that matches nothing stops the capture, so a
misspelled name cannot leave values unredacted.

## What is read

For MySQL and PostgreSQL, a capture reads every table of the connected
namespace (the database, or the first schema on the search path) in one
read-only, repeatable-read transaction on one connection. Different stores
are read one after another, not at the same instant.

Every table gets a status. Nothing is dropped silently.

| Status       | Meaning                                                                                         |
| ------------ | ----------------------------------------------------------------------------------------------- |
| `complete`   | Every row and column was read.                                                                  |
| `partial`    | Read, but not completely: over a limit, a column of an unsupported type, row-level security, or a non-transactional MySQL engine. Over a limit, no rows are kept. |
| `unreadable` | The table exists but could not be read, usually for lack of `SELECT`.                           |
| `excluded`   | Left out by the settings.                                                                       |

A store is `excluded` by `capture.stores`, `unsupported` when its adapter
cannot be captured yet (currently everything but MySQL and PostgreSQL), or
`failed` with the error it raised.

MySQL needs `SELECT` on the whole database (`GRANT SELECT ON db.*`), granted
to the user directly, so the CLI can show that it saw every table. Without it,
the capture of that store fails. PostgreSQL lists tables from the catalog, so
a table without `SELECT` is reported as `unreadable`.

`seam capture` exits with 0 when everything not excluded on purpose is
complete, 2 when something is not, and 1 on errors.

## Diff

`seam diff a b` compares the end states of two captures: rows inserted,
updated and deleted, by primary key, or as a multiset for tables without
one. It cannot show transient changes, order or causes. Updated rows list
their unchanged values, and changed rows show the rows their foreign keys
point to, with that row's own state.

A table that was not read completely on either side, a store that is missing
or failed, a schema change, or different redaction settings make the diff
**uncertain**. It is reported as such and never as "no change". `seam diff`
exits with 2 when the result is uncertain.

Pass `--json` for the `seam-diff/1` format, which an agent can read to draft
a manifest. A person decides what the manifest expects.

## Storage and secrets

Captures are written to `.seam/captures/<name>.json` with mode 0600, and
`.seam/.gitignore` keeps the whole directory out of git. An existing name is
not replaced without `--force`. `seam list` lists captures and `seam rm`
deletes one. Captures have no expiry: delete them when you are done, or
delete `.seam/`.

Columns named like passwords, secrets, tokens, salts, credentials or API and
private keys are always stored as a keyed digest, as are the columns in
`redact`. The digest key is `.seam/key`, created per checkout. Equal values
have equal digests, so changes are still detected. Captures can still hold
personal data in other columns: redact or digest them, and do not pass
capture files to tools you would not give the database to.
