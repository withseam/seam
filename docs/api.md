# Seam API guide

## A test run

| Call | Result |
| --- | --- |
| `createSeam({ stores, targets? })` | An instance backed by a private sandbox |
| `seam.setup(manifest)` | Writes and verifies a fixture, then returns its snapshot. A failed setup throws. |
| `seam.assert(manifest, options?)` | Returns the verified snapshot. Throws `VerificationError` for a violated or inconclusive verification, with a verdict and failure paths that omit stored values. |
| `seam.verify(manifest, options?)` | Returns `{ passed, snapshot, failures, coverage }` for reporting or programmatic inspection. The snapshot verdict is `satisfied`, `violated` or `inconclusive`. Only `satisfied` passes. Adapter and configuration errors can still throw. |
| `seam.cleanup(fixtureOrSetupError)` | Attempts to remove owned fixtures and reports what remains. Use the original setup snapshot or `SetupError`. Cleanup is available only for adapters and resources that support it. |

Both verification calls accept `before` for a previous snapshot and
`window: { start, end }` with `Instant` bounds. Use an explicit window
to cover application actions when checking events or time-based rules.
Coverage describes the identities, fields and scopes checked without
including stored values.

For example, a failing assertion might report:

```text
[seam] verification of "submitted": violated
  line.sku: the observed field does not satisfy the manifest
```

For more than ten findings the message counts each kind, shows an example
of every kind and gives distinct unexpected paths priority in the remaining
space. Inspect `error.failures` for all paths in their original order without
running the test again. A field mismatch and a scope violation can have
different causes, even if they refer to the same resource.

The path points to the manifest field. Inspect the expectation and the app
or test store to determine which value needs correction. Where diagnostic
output may safely include values from non-secret fields, inspect
`(await seam.verify(submitted)).failures`. In this case the literal mismatch
can say `line.sku: expected "green-mug", got "wrong-sku"`. A violated or
inconclusive snapshot has no observations, so `snapshot.get` cannot
recover the actual SKU from that run.

## Snapshots

`snapshot.get(handle, field)` returns a typed observation with provenance.
Handle the status before reading its value.

| Status | Meaning |
| --- | --- |
| `observed` | The snapshot exposes the value, which can be `null`. |
| `unobserved` | The field wasn't read. |
| `ambiguous` | The entry's identity couldn't be uniquely resolved. |
| `absent` | The snapshot has no matching entry declaration. |
| `secret` | The adapter treats the field as private. |

## Stores and isolation

Create separate stores or namespaces for parallel tests. Register a
physical store under one name. Separate connections through proxies or
aliases may hide the fact that they share a backend.

For multiple Seam instances working against the same stores, create one
`createSandbox({ stores, targets })` and pass it to each as
`createSeam({ sandbox })`. Runs are serialized within a sandbox and share
fixture event history.

The connection guard checks external targets against the allowlist before
the first read or write. By default, named targets must contain `test` or
`tests` as a word, as in `seam_test`. Pass explicit target patterns for
services such as Mailpit whose adapters report an endpoint without a
namespace. Use isolated test services and credentials.

See [adapter capabilities](adapters.md#bundled-adapters) for discovery,
scope and cleanup support.

## Recovering after a failed setup

Binding or sampling can fail before the first write. After a write attempt,
keep the original `SetupError` and the same sandbox. Read `error.message`
for the stage and the evidence available for each entry. Keep secrets out
of declaration names and paths. The full error, including `cause`,
`materialized` and detailed `failures`, may contain values. Avoid logging
the whole exception or its cause chain.

A materialized entry returned a row or resource. An adapter may also
confirm creation before readback fails. An unknown outcome can mean the
write succeeded and its response was lost. Never infer ownership from a
primary key, or retry an insert blindly.

For example, in a harness with disposable targets, after catching a
`SetupError` and deciding to remove this fixture:

```ts
const result = await seam.cleanup(error)
if (!result.complete) {
  // Harness operation. Provision a fresh target, seed and sandbox.
  seam = await replaceIsolatedTarget()
}
// Retry only after fixing the input and checking external prerequisites.
const fixture = await seam.setup(correctedManifest)
```

Conditional cleanup can still fail or be blocked by unresolved dependents.
Retry cleanup on the original error after resolving a transient failure.
A complete result covers tracked writes only. Check external effects and
event history separately. If cleanup throws, a receipt is lost or SQL
writes remain uncertain, discard the disposable target. Stop for operator
review on shared targets. Never delete a seed to make a retry pass.
