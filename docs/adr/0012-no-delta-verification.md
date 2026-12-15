# ADR 0012 — Every persistent entry is verified on every run

Status: accepted. Supersedes the delta-depth parts of ADR 0005 and ADR 0010 §1.

## Context

`verify(manifest, { depth: "delta" })` verified only the entries that a layer after the precondition added or changed, and carried the rest. Making that sound took a series of additions:

- dirtiness propagated through references;
- the locations of skipped entries were reserved;
- skipped entries that something referenced were read again;
- per-entry versus per-field propagation became a policy question.

Each addition fixed a way delta could pass on stale state while full depth failed.

Measured on PostgreSQL, full verification of a manifest after a one-entry change takes:

| Entries | Setup    | Full   | Delta |
| ------- | -------- | ------ | ----- |
| 100     | 59 ms    | 12 ms  | 2 ms  |
| 1,000   | 688 ms   | 95 ms  | 8 ms  |
| 5,000   | 2,388 ms | 924 ms | 55 ms |

Full verification is always faster than setup. For the manifests end-to-end tests use (tens to hundreds of entries), its cost is tens of milliseconds, negligible next to the application steps between seams.

## Decision

- `depth` is removed. Every persistent entry is verified on every run, like setup's fixture check.
- **Kept:**
  - manifest composition (`extend`, `update`, `remove`, constraints);
  - preconditions and their checks: passed, sandbox, manifest identity;
  - pins for identities the precondition located (ADR 0010 §2);
  - carried events: an inherited event happened in an earlier run, so it is carried with its outcome and never re-verified;
  - the removal check, which requires the precondition to have located the entry.
- **Removed:** dirtiness propagation, reservations of skipped persistent entries, and the refresh of referenced skipped entries. Each existed only for delta.
- `VerifyResult.skipped` becomes `carried`. It lists only carried events.

## Consequences

- One verification semantics instead of two. There is no longer a stale-state path in which delta passes while full fails.
- Verification and setup's fixture check cover the same entries.
- Very large manifests pay full verification each run. If a measured need appears, the answer is a faster engine, not a weaker check.
- The question of comparing inherited fields with carried observations (the `carry` step) is independent of this decision, and is reviewed separately.
