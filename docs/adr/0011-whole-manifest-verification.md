# ADR 0011 — Verify the manifest as a whole

Status: proposed (#82). Refines ADR 0004, ADR 0005 and ADR 0010. Uses the terms of ADR 0014.

## Context

Verification decides identity stratum by stratum (ADR 0004), so a reference can only use identities already fixed in earlier strata. #82 shows the consequence. Two `active` contracts and one invoice referencing `contractA`:

- **Setup** passes.
- **Verifying the same manifest** fails with `ambiguous_identity`.

Yet the manifest as a whole has exactly one solution. A correct manifest fails because of the evaluation order, and design principle 5 requires fixing that.

This ADR is deliberately small. It defines three things:

1. what verification decides;
2. how identity is separated from that decision;
3. how "cannot tell" is kept apart from "violated".

It states them as a constraint satisfaction problem (CSP) and uses the standard terms.

## 1. Verification is constraint satisfaction over the whole manifest

| CSP term     | In Seam                                                                                  |
| ------------ | ---------------------------------------------------------------------------------------- |
| variable     | a verified entry                                                                         |
| value        | a resource of the entry's type in the sandbox                                            |
| domain D(e)  | the resources admissible for e (below)                                                   |
| assignment σ | a total map from entries to values with σ(e) ∈ D(e); it need not satisfy the constraints |
| constraint   | conditions 1–4 below                                                                     |
| solution     | an assignment that satisfies every constraint                                            |

**Domains.** r ∈ D(e) iff r is admissible for e:

- its location is not reserved;
- it respects e's pin: an identity the `before` snapshot determined (ADR 0010 §2), or setup's location in the fixture check;
- it passes the event gate (ADR 0010 §4) and the secret check;
- it satisfies every reference-free expression of e, with inherited observed values carried (ADR 0013).

**Constraints.**

1. **All-different:** distinct entries of one resource type take distinct resources.
2. **Reference equality:** a reference `ref(t, f)` in field `g` of e is the binary constraint `σ(e).g = σ(t).f`. A reference is a relation, not a value resolved in an order (ADR 0014).
3. **Completeness:** for every complete scope, every resource that satisfies its predicate under σ is in the image of σ, or is reserved.
4. **Absence:** for every absence constraint, no resource satisfies its predicate under σ.

Verification is **satisfied** iff a solution exists.

## 2. Existence and identity are separate

Let S be the set of solutions.

- **The verdict depends only on existence:** S is non-empty.
- **Identity is the backbone.** An entry is **bound** to r iff σ(e) = r for every σ ∈ S. Otherwise it is **ambiguous**. This replaces `unbound` (ADR 0014).
- **Only bound entries are observed.** A bound entry's snapshot holds its location and its resource's fields. An ambiguous entry holds neither.
  - Field-level determination for ambiguous entries, such as twins that share a label, is **deferred**. There is no new provenance.
  - Inside one run, references to ambiguous entries are still constraints over S. They only never leave the run as values.

**Continuity across runs.** Only identities a `before` snapshot bound carry: they are pinned. Ambiguous identities are never reconstructed. A layer after the snapshot's manifest that **updates or removes** an inherited entry needs that entry's earlier identity. The snapshot must have bound it, or verification is refused before any I/O, as `remove` already is.

The reason is a false pass:

- A `before` snapshot leaves twin orders `a` and `b` (`status: "new"`) ambiguous over rows x and y.
- The next manifest updates `a` to `status: "paid"`.
- The application _inserts_ a new row z with `status: "paid"` instead of updating x or y.
- Without the rule, σ = {a ↦ z, b ↦ x} is a solution, and the insertion passes as an update.

With the rule, the author first has to make the twins distinguishable, by declaring a field that tells them apart (design principle 4).

## 3. Inconclusive is not violated

| Verdict        | Meaning                                                                   | `passed` | Usable as `before` |
| -------------- | ------------------------------------------------------------------------- | -------- | ------------------ |
| `satisfied`    | S ≠ ∅ is proven, and every entry is decided: bound or ambiguous.          | true     | yes                |
| `violated`     | S = ∅ is proven.                                                          | false    | no                 |
| `inconclusive` | The search budget ran out before S = ∅ was proven or every entry decided. | false    | no                 |

There is one budget. Running out anywhere is `inconclusive`. An inconclusive run never passes (design principle 2). Raising the budget can only turn `inconclusive` into a decided verdict.

The three verdicts correspond to satisfiable, unsatisfiable and unknown in CSP solvers, and to TTCN-3's pass, fail and inconc.

## 4. One type per question

Today `Outcome` (`"materialized" | "verified" | "failed" | "unbound"`) answers three questions in one field:

- **What setup did** (`materialized`). Field provenance already records it.
- **Whether verification held** (`verified`, `failed`). After this ADR the verdict belongs to the whole manifest, not to an entry: when S = ∅, no entry is at fault on its own, and per-entry blame is diagnosis (`failures`).
- **Whether the identity is decided** (`unbound`).

It is replaced by the minimum that keeps the questions apart:

```ts
type Verdict = "satisfied" | "violated" | "inconclusive"

interface Snapshot {
  verdict: Verdict // replaces `passed`
  // runId, manifest, manifestId, sandbox, sandboxId, entries: unchanged
}

type EntryObservation =
  | { identity: "bound"; location: Record_; run: string; store: string; resource: string; fields: … }
  | { identity: "ambiguous"; run: string; store: string; resource: string }
```

- **Setup's snapshot** is the fixture check's verdict, with every entry bound at the location setup wrote. Its fields have provenance `materialized`. That provenance, not an outcome, is how later runs recognise setup-created events.
- **A snapshot that is not `satisfied`** holds no entry observations. It is returned for diagnosis together with `failures`, and it is never accepted as `before`.
- `VerifyResult.passed` stays, as `verdict === "satisfied"`.

No other type is added.

## Procedure

1. **Domains.** Compute D(e) for every entry with reference-free filters, so the reads are supersets (ADR 0006).
2. **Propagation.** Make the reference constraints **arc consistent**: remove a value from D(e) when no value in the other entry's domain satisfies the equality, and repeat to a fixpoint. This is arc consistency on the binary reference constraints only. All-different, completeness and absence are not propagated here. Arc consistency removes no value that belongs to a solution.
3. **Witness.** Branch only on the undetermined values of referenced fields. With those values fixed, each resource type is the existing assignment problem: a matching that covers the entries and the required resources. `solveAssignment` per component decides it, completeness included. The first solution found is the witness and proves `satisfied`. An exhausted search proves `violated`.
4. **Backbone by counterexample.** For each entry e, search for a solution σ with σ(e) ≠ σ₀(e), where σ₀ is the witness. Finding one makes e ambiguous; proving there is none makes e bound. Any solution found along the way decides every entry it differs on.
5. **Budget.** Exhausting it in step 3 or step 4 gives `inconclusive`.

Inside a branch, the per-type problem and the exact forced-edge test are unchanged. A faster forced-edge algorithm remains deferred.

**Proofs need complete reads.** `violated`, bound identities, completeness and absence are proofs about the store's contents. A store that cannot return every resource matching a query must refuse the query, not return a partial list (DESIGN.md §11).

## What changes

| Area                   | Change                                                                                                              |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `engine.ts` `decide()` | Replace the stratum loop and final barrier with domains, propagation, witness and backbone search.                  |
| `assignment.ts`        | `solveAssignment` accepts forbidden edges, and returns a witness.                                                   |
| `snapshot.ts`          | `Verdict` replaces `passed`. `identity: "bound" \| "ambiguous"` replaces `Outcome`.                                 |
| Failures               | New kind `inconclusive`. `ambiguous_identity` no longer fails a satisfied verification.                             |
| `plan.ts`              | Strata become a search order. An inherited entry that is updated or removed must be bound in the `before` snapshot. |

## Oracle

An independent brute-force oracle is the specification for small manifests (≤ 6 entries, ≤ 6 resources per type):

- It enumerates every assignment.
- It checks constraints 1–4 literally, and keeps the solutions.
- It derives the verdict and the backbone from S by definition.

The engine is compared with it on generated manifests that include cross-type references, references between siblings, scopes and absences with references, pins and reservations.

## Consequences

- #82's example is satisfied, with both contracts bound.
- Correct manifests no longer fail because of stratum order. No guessing remains: only backbone identities are bound.
- Search cost is bounded by an explicit budget. Running out of it is never a pass.
- The snapshot answers one question per field: the verdict, each entry's identity, and each field's provenance.
