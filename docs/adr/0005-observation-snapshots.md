# ADR 0005 — Observations are provenance-tagged snapshots, separate from manifests

Status: accepted

## Context

drizzle-seam returned observations in the manifest's own shape. That caused:

- expectations filled in for unobserved columns (#23)
- unbound identities emitted as `null` (#22)
- failed entries passed on silently
- failed entries revived through later delta steps

## Decision

- A run returns an immutable `Snapshot`: `runId`, `lineage`, `state`, and per entry an outcome (`materialized`, `verified`, `failed`, `unbound`, `skipped`) plus fields with provenance (`materialized`, `observed`, `carried`).
- Failed entries carry no values. Unbound fields are absent: an unbound field is not `null`.
- `verify` checks the precondition's lineage.
- Inherited fields compare against carried observations only when the current layer did not rewrite them.

## Consequences

- Observations can be trusted as facts.
- Ambiguity survives across runs (`unbound`), so the reported failure kind stays `ambiguous_identity`.
- A snapshot is a new type: callers can no longer pass a manifest-shaped array as a precondition.
