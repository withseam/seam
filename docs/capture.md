# Capture

Capture. Declare. Resume. Run part of a business flow by hand or with any
tool, capture the state before and after, and read what changed. Then write
the part you care about as a Seam manifest and use it for setup and
verification in your tests. A capture is never an expectation: Seam does not
turn observed data into expected values (ADR 0032).

```sh
npm install -D @withseam/cli@0.2.0 @withseam/core@0.2.0 @withseam/sql@0.2.0 'pg@^8.23.1'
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
| `partial`    | Read, but not completely. With a column of an unsupported or single-precision floating-point type (not captured, since values can be rounded when read) or a JSON `null` that cannot be told apart from SQL `NULL`, every row is kept and the reason names the columns. Over a limit, under row-level security, or on a non-transactional MySQL engine, the set of rows is not known and no rows are kept. |
| `unreadable` | The table exists but could not be read, usually for lack of `SELECT`.                           |
| `excluded`   | Left out by the settings.                                                                       |

A store is `excluded` by `capture.stores`, `unsupported` when its adapter
cannot be captured yet (currently everything but MySQL and PostgreSQL), or
`failed` with the error it raised.

MySQL needs `SELECT` on the whole database (`GRANT SELECT ON db.*`), granted
to the user directly, so the CLI can show that it saw every table. A global
grant counts only when `partial_revokes` is off. Without such a grant, the
capture of that store fails. PostgreSQL lists tables from the catalog, so a
table without `SELECT` is reported as `unreadable`. The first schema on the
search path must exist; only a missing `"$user"` schema is skipped, and one
that exists but cannot be used is refused. Each table
is read with only its own rows: inheriting tables are read separately, and
partitions through their topmost ancestor in the schema, which also carries
their foreign keys and unique indexes; a reference to a partition names that
ancestor. Before its snapshot,
a PostgreSQL capture locks the readable tables in `ACCESS SHARE` mode, so DDL
that rewrites a table cannot make it read as empty; if tables appear or
disappear meanwhile, the capture fails and can be run again.

Unique keys include unique indexes that no constraint owns. Each is saved
with a keyed digest of its full definition, because a predicate or an
expression can quote stored values; only plain column lists are kept as
names (not prefixes, expressions, predicates or `NULLS NOT DISTINCT`). The
definition includes the index name, so renaming an index makes a diff
uncertain. A JSON object
that repeats a member name, which a PostgreSQL `json` column can hold, makes
its table unreadable rather than losing one of the members.

Error messages from the database or from value mapping can quote stored
values, so a capture keeps only the error code and the column name.

`seam capture` exits with 0 when everything not excluded on purpose is
complete, 2 when something is not, and 1 on errors.

## Diff

`seam diff a b` compares the end states of two captures: rows inserted,
updated and deleted, by primary key, or as a multiset for tables without
one. It cannot show transient changes, order or causes. Updated rows list
their unchanged values, and changed rows show the rows their foreign keys
point to, with that row's own state.

The diff is **uncertain** when anything could not be compared completely:

- a table or store that was not read completely, failed, is missing, or was
  excluded on one side only;
- any change to a table's recorded schema: columns, types, nullability,
  primary, unique or foreign keys;
- missing or repeated primary key values (rows are then matched by value);
- different redaction or digest settings, a different redaction key, or a
  different target (system, endpoint, database or schema). In the last two
  cases rows are not compared at all.

An uncertain result is reported as such and never as "no change". `seam diff`
exits with 2 when the result is uncertain. A related row whose state cannot be
established, for example because the database matches references
case-insensitively, is shown as `unknown`, and so is every row in a table outside the captured
namespace.

Pass `--json` for the `seam-diff/1` format, which an agent can read to draft
a manifest. A person decides what the manifest expects.

## Storage and secrets

Captures are written to `.seam/captures/<name>.json` with mode 0600, as a new
file renamed into place, and every capture rewrites `.seam/.gitignore` so that
git ignores the whole directory. An existing name is not replaced without
`--force`. `seam list` lists captures and `seam rm`
deletes one. Captures have no expiry: delete them when you are done, or
delete `.seam/`.

Columns whose names contain password, passwd, passphrase, pwd, secret, token,
salt, credential, apikey, privatekey, accesskey or signingkey (ignoring case
and separators), or the word pass, are always stored as a keyed digest, as are
the columns in `redact` and the columns whose foreign keys refer to any of
them; a reference to a table in another schema is redacted when the
referenced column's name looks like a secret. NULL stays NULL. The digest key
is `.seam/key`, created per checkout with mode 0600; the
CLI refuses a key that others can read. Equal values have equal digests, so
changes are still detected. Captures taken with different keys are not
compared.

The name rules cannot find every secret. A value copied into a column with an
ordinary name, a generated column derived from a secret, or a secret inside a
JSON document is stored as it is. Captures can also hold personal data. Redact
or digest such columns, and do not pass capture files to tools you would not
give the database to.

Both limits are checked in the database before a table's rows are transferred:
`maxBytes` against the text form of each row (PostgreSQL) or the byte length
of each value (MySQL), and again against the encoded rows that would be kept.
A table over either limit is `partial` and keeps no rows.
