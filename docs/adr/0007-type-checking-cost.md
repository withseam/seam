# ADR 0007 — Type-checking cost is a design constraint

Status: accepted

## Context

The legacy builder threaded deep conditional types (`DeepCellable`, marker unions) through every column. Two attempts to brand marker types with a class member made `tsc` run out of memory on the repository.

## Decision

- Field inputs are shallow: `T | Expr<T>`.
- No recursive conditional types over user data. Structures with expressions inside are explicit builder calls, typed per member.
- Store schemas map to flat field-type records.
- CI records type-check time and memory for the test suite and fails on large regressions.

## Consequences

- Some checks move from types to runtime validation at bind time, for example the shapes of deeply nested JSON.
- Type checking stays fast enough for editors and agents.
