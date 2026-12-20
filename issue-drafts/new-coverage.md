## Background

A capture diff ({{CLI}}) shows what changed. Verification coverage (ADR 0015, `VerifyResult.coverage`) shows what a passing run checked. Comparing the two finds changes that no test looks at. Example: an operation changes `applications`, `customers`, `parking_spaces`, `application_histories` and `email_queue`, but the Manifest only covers the first three. The last two are **unverified candidates**.

## Goal

A CLI report that lists changed resources and rows that a given verification did not cover, as candidates for review.

## Semantics to define first

- **Mentioned is not verified.** Coverage distinguishes entries bound by identity, fields checked against expressions or held at `before` values, complete scopes, absence constraints and resource types merely read. A table that appears only in `resourceTypes`, or a row matched by no entry and no complete scope, is not covered.
- **Granularity.** Coverage holds no locations or values, so the first version compares by resource type. Row-level comparison needs the satisfied Snapshot's locations. Snapshots are process-local (DESIGN.md §17). Decide whether a test may export a location list, without changing Snapshot semantics or adding values to coverage.
- **Not a failure.** Not every change must be verified. Candidates are reported and never fail a test or change a verdict. Verification never requires a capture.
- **What it guarantees.** It covers only the captured stores, only net changes between two endpoints, and only resources whose capture was `complete`. Uncertain capture data yields "unknown", never "covered".
- **Input.** Tests write `coverage` to a file themselves. The CLI reads it with the two captures. No test-runner integration.

## Non-goals

Changing the verdict; automatic Manifest edits; code or mutation coverage; PBT/MBT state coverage.

## Acceptance criteria

- [ ] A design note fixes the categories (verified by entry, inside a complete scope, read only, not covered, unknown) and their exact derivation from `docs/coverage.schema.json`.
- [ ] The parking-flow example reports an intentionally uncovered side table as a candidate. A declared complete scope moves it out of the candidates.
- [ ] Partial captures produce "unknown". Text and JSON outputs are documented.

## Priority and dependencies

**P1** (`priority: A`). Product work after {{CLI}} and #165 ship their first release. Independent of Skills (#167).
