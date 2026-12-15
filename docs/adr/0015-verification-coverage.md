# ADR 0015 — Verification coverage

Status: accepted (#55). Builds on ADR 0010 §7 and ADR 0011.

## Context

A `satisfied` verdict does not say what was checked. Seam is open-world and exhaustive only over its frame and its declared scopes (DESIGN.md §3). What a pass means depends on several things:

- what the manifest declared;
- which identities were decided;
- what `before` held fixed.

People reading a pass, and tools building on it (reporters, AI assistants, PBT and MBT harnesses), need those facts in machine-readable form, without being told more than the run established.

## Decision

`VerifyResult.coverage` is always present. It is derived from the plan and the frozen decision, after the decision.

- **No query, no search, no influence.** Computing it reads no store, runs no search, and cannot change the verdict. Explanation, which may query, never contributes to it.
- **No values.** It holds entry keys, field names, kinds, statuses and store and resource names. It never holds stored values, expected values, generated ids, secrets or resolved predicates. Entry keys and field names are chosen by authors and may themselves be sensitive, so coverage is not described as anonymous.
- **Only facts common to every solution (ADR 0011).**
  - An identity is `bound` only when every solution agrees, and `ambiguous` otherwise.
  - A run that is not satisfied claims no identity: `undecided`.
  - Candidate counts, locations and per-solution scope matches are never reported.
- **The verdict states what held.** `satisfied` means every listed constraint was evaluated and held. A violated or inconclusive run may have stopped early, so coverage lists what was **in scope** (`role: "checked"`), not what was confirmed. There is no "verified" status.
- **How a field was checked is separate from what it is:**
  - `expression`: the declared kind (`literal`, `rule`, `reference`, `generated`, `structure`);
  - `against`: whether it was checked against its expression, or held at the value `before` observed (the frame condition). References are always checked live, also inside a structure held at an observed value;
  - `redeclared`: declared again by a layer after `before`. This is an intended change, and the value may or may not differ;
  - `references`: the entries referenced;
  - `secret`: checked by the store, never observed.
- **Unconstrained fields are per entry.** When the store declares its fields, each entry lists the declared fields it does not constrain, so two entries of one type can differ. Without a schema the list is `"unknown"`, distinct from an empty list. Unknown, undeclared resources are never claimed to be absent. `resourceTypes` lists what was read, and the open world applies to everything else.
- **Inconclusive runs say where they stopped:** `witness` (no solution found or ruled out) or `identity` (a solution exists, identities undecided).
- **Not in v1:** `matched` counts for scopes. They are left out until they can be derived exactly from the decision without extra work, so "unknown" never reads as zero.

Two kinds of coverage stay out of Core: state and transition coverage of PBT/MBT runs (test code), and code or mutation coverage (tooling).

While this was being built, a related gap was found and fixed: a store that returns a secret field would have had its value recorded as an observation. Snapshots now drop secret fields whatever the store returns.

## Consequences

- **Cost:** a pass shows what it covered; tools can read it from `docs/coverage.schema.json`.
- **Measured:** on 10,000 entries, coverage takes about 65 ms and about 4 MB, against seconds for the decision itself.
- **API change:** adding a coverage status or field is a public API change, made deliberately.
