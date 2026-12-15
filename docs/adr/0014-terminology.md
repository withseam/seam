# ADR 0014 — Terminology: standard concepts in the design, Seam's names in the API

Status: accepted (#86). Refines ADR 0005 and ADR 0009.

## Context

A terminology review (#86) compared Seam's vocabulary with established terms: Design by Contract, Hoare logic, frame conditions, model-based and database testing, constraint satisfaction, graph matching, TCA's exhaustive testing, and open-world and closed-world assumptions. Several Seam terms matched an established concept closely. Some names suggested a different meaning:

- The `precondition` option took a snapshot, while in Design by Contract a precondition is a predicate.
- `Snapshot` collides with snapshot testing, where a stored output becomes the oracle.
- `ref` reads as a value lookup, while verification needs an equality constraint.
- `unbound` means "not yet assigned" in logic programming, while Seam means "not unique".

## Decision

**Public API.**

- **The `precondition` option is renamed `before`.** _Precondition_ stays as a design term: the manifest a scenario starts from. The `before` snapshot is the evidence that it held.
- **`expr.ref()` stays.** Setup looks the value up. Verification treats it as an equality constraint. DESIGN.md states both.
- **`Snapshot` stays.** DESIGN.md states how it differs from snapshot testing: the manifest is always the oracle.
- **`unbound` becomes `ambiguous`**, together with the separation of verdicts and identity in ADR 0011, not before.
- **`Manifest`, `entry`, observation, scope and `complete` stay.**

**Design documents.**

- DESIGN.md explains the correspondence with precondition and postcondition, frame conditions, exhaustive verification, the open world and the local closed world.
- Where Seam guarantees less than the formal concept, the difference is stated. For example, the frame covers only the observed fields of declared entries.
- DESIGN.md lists what verification detects and what it does not, as a table.
- Academic terms are not brought into the public API.
- ADR 0011 uses standard constraint-satisfaction terms. A term with a mathematical property, such as arc consistency, is used only where the property holds.

No new feature or abstraction is added to adopt a standard term.

## Consequences

- `verify(manifest, { before: snapshot })` replaces `{ precondition: snapshot }`. There is no alias (ADR 0008).
- Accepted ADRs keep their wording. In them, "the precondition" passed to `verify` means the `before` snapshot.
