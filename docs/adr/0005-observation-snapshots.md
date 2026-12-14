# ADR 0005 — Observations are provenance-tagged snapshots, separate from manifests

Status: accepted

## Context

drizzle-seam returned observations in the manifest's own shape. That caused:

- expectations filled in for unobserved columns (#23)
- unbound identities emitted as `null` (#22)
- failed entries passed on silently
- failed entries revived through later delta steps

## Decision

- A run returns an immutable `Snapshot`: `runId`, `passed`, `lineage`, `state`, and per entry an outcome (`materialized`, `verified`, `failed`, `unbound`), the run that established it, and fields with provenance (`materialized`, `observed`, `carried`).
- Skipping is not an outcome. A skipped entry keeps its earlier outcome and run, and the run report lists it as skipped. An unbound inherited entry is always verified again.
- Failed entries carry no values. Unbound fields are absent: an unbound field is not `null`.
- `verify` accepts a precondition only when it passed, has the same lineage, and belongs to the verified state or one of its ancestors. A sibling's snapshot is rejected.
- Fields written at or above the precondition's state compare against carried observations. Every layer after that state is new: its changes are verified under every depth, including delta.

## Consequences

- Observations can be trusted as facts.
- Ambiguity survives across runs (`unbound`), so the reported failure kind stays `ambiguous_identity`.
- A snapshot is a new type: callers can no longer pass a manifest-shaped array as a precondition.
