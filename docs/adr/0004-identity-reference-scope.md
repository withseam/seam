# ADR 0004 — Identity, reference and scope are separate; identity is matched globally

Status: accepted

## Context

drizzle-seam inferred everything from direct `ref()` columns: the locator, the completeness scope and the matching group. It matched per scope group and fell back to a PK lookup once a key was known. That caused a series of issues, each patched separately:

- completeness lost once the PK was known (#20)
- non-injective binding (#21)
- order-dependent verdicts for overlapping scopes
- stale reference values during batching
- delta-depth occupancy
- false failures across reference strata

## Decision

- **Identity:** each entry declares a locator: key fields (possibly `generated()`), or a selector.
- **Reference:** `ref(entry, field)` resolves only through observations: bound in an earlier stratum of this run, or carried over from the precondition. Never through declarations.
- **Scope:** `complete(resource, where)` and `absent(resource, where)` are explicit.
- **Verification** treats identity as an assignment problem per resource type:
  - Entries sit on one side, resources on the other. A resource is required when it lies in a complete scope.
  - A valid assignment is a matching that covers every entry and every required resource. Completeness is part of validity, not a later check.
  - An entry is bound only when every valid assignment gives it the same resource.
  - Per stratum, earlier unbound entries take part again. The adapter is queried with the union of every participant's filter. A participant without a pushable equality makes the query an unfiltered scan, or is rejected by an adapter that cannot scan.
  - Complete scopes take part once no later stratum has entries of their type. A final solve covers all entries and all scopes.
  - Reserved resources leave the graph: those bound in this run, and the carried locations of skipped entries. They still count as covering the required resources they hold.
- Unsupported combinations are rejected explicitly. Examples: a scope predicate that depends on an unbound entry, or an entry without any locator.

## Consequences

- Order independence and injectivity hold by construction, not through special cases.
- Identity is decided by assignments that satisfy every constraint, completeness included, so it never depends on which stratum sees a row first.
- Authors declare scopes explicitly. A shorthand for "children of a parent" may come later.
