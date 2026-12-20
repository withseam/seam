# Concepts

## Describe one state at a time

A manifest declares entries and constraints. Each entry names a resource
such as a table or mailbox and describes one record using fields and
expressions. Use your application's Drizzle tables, generated Prisma
descriptors, or your own `resourceType` declarations to type-check fields
in TypeScript. At runtime, each store checks the declarations it receives
against the resource it exposes.

`setup` writes a fixture and verifies the state it produced. `assert`
checks the application state against the same declarations. A passing
assertion covers the entries, fields and scopes the manifest declares.
A fixture can satisfy its manifest even if the application could never
produce it.

## Values, references and scopes

- A literal requires an exact value. Seam distinguishes kinds such as
  `bigint`, `Decimal`, `Bytes`, `Instant` and `LocalDateTime`.
- `expr.generated()` delegates the field to the store during setup and
  observes it when verification binds the entry. Add a literal, reference
  or rule when the value itself has a requirement.
- `expr.ref(entry, "field")` copies an observed field during setup and
  checks equality during verification. It can connect records in different
  stores. Use `expr.array([...])` to put references inside an array.
- `expr.concat("uploads/", expr.ref(photo, "id"), ".png")` builds an exact
  string on a separate entry. Setup uses the ID assigned on this run.
  Verification checks the path and the photo together, even with `before`.
  Use literal text and references to non-null strings, bigints or safe
  integers. Numbers and bigints use decimal digits with a minus sign for
  negatives. No escaping or padding is applied. Keep required discovery
  partitions such as a bucket concrete. Cyclic references are rejected.
- A [rule](rules.md) describes acceptable values. Setup chooses a member
  where supported and verification checks membership.
- `m.complete(resource, filter)` requires every record in the scope to be
  accounted for by a declared entry. `m.absent(resource, filter)` requires
  the scope to be empty. Choose a scope the adapter supports.

## Observations and later states

Extend a manifest with `manifest.extend(name, builder)` and use
`m.update(handle, changes)` to say what changes. Pass the previous snapshot
with `{ before }` to check the carried identities and observed fields
that the later manifest leaves unchanged. This checks the lineage of
records even when the store generated the keys.

An observed field may legitimately contain `null`. Check the status
returned by `snapshot.get(handle, "field")` before using the value. See
the [API guide](api.md#snapshots) for the possible statuses.
