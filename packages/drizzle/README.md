# @withseam/drizzle

Use your Drizzle ORM tables to type-check manifests and provide SQL
metadata for PostgreSQL and MySQL. Import your application's schema module
and pass it to `defineDrizzleStore("db", schema)`. Access table handles as
`db.resources.users` for a table exported as `users`. Connect to a migrated
test database with `createSeam({ stores: db.bind(dialect) })`.

Manifest fields follow physical column names and Seam's SQL value types.
For example, a SQL `BIGINT` uses `bigint`. Client-side Drizzle defaults
need explicit fixture values.

- [Drizzle recipe](https://github.com/withseam/seam/blob/main/docs/recipes.md#reuse-a-drizzle-schema)
- [Runnable MySQL consumer](https://github.com/withseam/seam/tree/main/examples#run-the-mysql-or-postgresql-fixture)
- [Package installation](https://github.com/withseam/seam/blob/main/docs/packages.md)
