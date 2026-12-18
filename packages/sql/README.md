# @withseam/sql

Set up and check database rows using the application's schema. Create a
dialect, describe tables with `dialect.introspect(["table_name"])` or reuse
metadata from Drizzle or Prisma, then pass the dialect and tables to
`sqlStore`.

| Entry point | Driver |
| --- | --- |
| `@withseam/sql/postgres` | `pg` 8.23.1 or a compatible 8.x release |
| `@withseam/sql/mysql` | `mysql2` |
| `@withseam/sql/sqlite` | Node's built-in `node:sqlite` (Node 22.13+) |

Use a migrated test database and close the dialect after the test.
The SQLite quickstart opens an in-memory database and shares the
connection directly with the application.

- [SQLite invoice quickstart](https://github.com/withseam/seam/tree/main/examples/sqlite)
- [MySQL and PostgreSQL examples](https://github.com/withseam/seam/tree/main/examples#run-the-mysql-or-postgresql-fixture)
- [SQL adapter guarantees](https://github.com/withseam/seam/blob/main/docs/adapters.md#bundled-adapters)
- [Package installation](https://github.com/withseam/seam/blob/main/docs/packages.md)

## Required fixture inputs

Before the first insert, setup checks every entry against the supplied table
metadata. Supply a value, a reference or a rule with a valid sample for each
non-nullable column the database does not generate. Application defaults
(such as a client-side UUID factory) do not run during SQL inserts. Omit a
database default to leave it to SQL, or use `expr.generated()` to require
a returned generated field. Verification can still check a partial row.

Keep metadata current after migrations. Describe trigger-supplied values as
generated in the table metadata if introspection cannot see them. Preflight
adds no queries and cannot establish key availability. Duplicate keys,
concurrent writes and constraints unknown to the schema can still fail after
earlier writes. Recover or recreate the isolated target before retrying.
