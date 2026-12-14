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
- **Verification**, per stratum and per resource type:
  - one bipartite matching over the stratum's entries plus the entries of the same type left unbound by earlier strata, against resources not reserved (Hopcroft–Karp). A resource is reserved when it is bound in this run, or carried as the location of an entry skipped under delta depth;
  - an entry is bound only through edges common to every maximum matching (#11);
  - completeness and absence are post-conditions checked after all strata.
- Unsupported combinations are rejected explicitly. Examples: a scope predicate that depends on an unbound entry, or an entry without any locator.

## Consequences

- Order independence and injectivity hold by construction, not through special cases.
- Completeness no longer depends on which stratum sees a row first.
- Authors declare scopes explicitly. A shorthand for "children of a parent" may come later.
