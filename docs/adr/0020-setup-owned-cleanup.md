# ADR 0020 — Clean up only setup-owned insertions

Status: proposed (#13). Extends the resource protocol in ADR 0019.

## Context

A fixture can span independent stores. An error during a later write or
readback can leave some resources behind. The resources observed by setup
have locations, but a location or a copy of the stored values cannot prove
that the original insertion still exists there. After deletion and reuse of
a key, even an exact value comparison can identify the wrong resource.

## Decision

`seam.cleanup(source)` takes the original snapshot returned by `setup` or
the original `SetupError` after a write attempt. Setup attaches an opaque
receipt in memory to that object. It belongs to the sandbox that performed
the setup and uses the same serialized run queue and connection guard as
setup and verification. `SetupError.materialized` still describes the
concrete observations made before failure, including when later expression
evaluation or fixture readback failed. Only the opaque receipt authorizes
cleanup.

A persistent resource declares `capabilities.cleanup: true` when the adapter
can prove ownership of a created insertion. It reports an opaque token from
`materialize` immediately upon confirmed creation, before any separately
fallible work. The token identifies that insertion in its original namespace.
`cleanup(resource, token)` uses one atomic conditional operation
to remove that insertion without deleting or changing other resources. It
may instead prove that the original insertion is gone. An inability to prove
either outcome leaves the write unresolved. An adapter must decline support
for overwrites, unverifiable server responses, key-only deletion, and cleanup
with cascading effects.

The receipt records attempts in setup order, including writes whose responses
were lost. Cleanup traverses it in reverse order. When a dependent write
remains unresolved, entries it references in the manifest stay in place.
The adapter remains responsible for other constraints and refusing deletes
that would have side effects. Independent deletions can proceed. The
per-entry result identifies blockers, unsupported
resources, unconfirmed writes, ownership refusals and adapter failures.
Once an insertion is deleted or proved gone, another cleanup call skips its
adapter operation. A transient failure can be retried with the same receipt.
These are compensating operations on individual resources. Setup and cleanup
can both leave partial state across stores.

## Consequences

- Memory supports cleanup of persistent resources. An insertion has its own
  token, which survives in-place updates and disappears from the live row
  when the row is deleted. An identical replacement receives its own
  identity. Event history remains outside cleanup.
- The SQL adapter has no insertion identity beyond its primary key. A
  transaction around a subsequent deletion still cannot distinguish key
  reuse before that transaction. Supporting SQL requires a durable
  store-backed ownership check and guarantees about foreign-key cascades
  and triggers. Seam also declines a cross-store transaction guarantee.
- GCS can use a create precondition and capture the generation from the
  upload response, then condition deletion on that generation. Its current
  upload can overwrite a live object and reads the generation afterward.
  Cleanup support requires a create-only write and tested generation
  preconditions for the write and deletion.
  [Cloud Storage request preconditions](https://docs.cloud.google.com/storage/docs/request-preconditions)
  [Cloud Storage object deletion](https://docs.cloud.google.com/storage/docs/json_api/v1/objects/delete)
- Firestore can capture the document name and `updateTime` from creation
  and require `currentDocument.updateTime` on deletion. The current adapter
  discards the timestamps. A conditional deletion would conservatively
  refuse a changed document, and support requires testing stale and reused
  document IDs against the service.
  [Firestore document version fields](https://firebase.google.com/docs/firestore/reference/rest/v1/projects.databases.documents)
  [Firestore document deletion](https://firebase.google.com/docs/firestore/reference/rest/v1/projects.databases.documents/delete)
