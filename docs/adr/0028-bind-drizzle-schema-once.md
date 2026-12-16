# ADR 0028 — Bind one Drizzle schema to a named store

Status: proposed.

## Context

Typed manifests and the SQL adapter both consume a Drizzle schema. Passing
the schema twice lets its typed handles describe tables the configured adapter
cannot see. The typed conversion understood non-table exports such as
relations, but the SQL conversion expected an array of tables. The store name
also had to be repeated in the adapter registration.

## Decision

`defineDrizzleStore(name, schema)` accepts a schema module. It selects table
exports once and exposes typed handles through `resources`. `bind(dialect)`
converts the same tables to SQL metadata and returns a named adapter binding
for the `stores` option. This keeps manifest definitions independent of
connections while keeping their resource names and SQL metadata in agreement.
A manifest can use the same resources with any matching test database.

The adapter still uses physical table and column names. Non-table exports
are ignored, and conflicting definitions of the same physical table or
tables from the wrong dialect are refused. A table re-exported under several
names has one SQL resource.

## Consequences

- Applications passing a schema module can include relations and enums.
- The Drizzle package composes the existing Core and SQL APIs. Neither Core
  nor SQL depends on Drizzle.
- Each table's field types are still evaluated when a manifest names that
  table, preserving the design and type-cost limit in ADR 0018.
