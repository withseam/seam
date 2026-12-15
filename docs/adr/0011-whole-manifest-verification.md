# ADR 0011 — Verify the manifest as a whole

Status: proposed (#82). Refines ADR 0004 and ADR 0010.

## Context

Verification decides identity stratum by stratum (ADR 0004), so a reference can only use identities already fixed in earlier strata. #82 shows the consequence. Two `active` contracts and one invoice referencing `contractA`:

- **Setup** passes.
- **Verifying the same manifest** fails with `ambiguous_identity`.

Yet the manifest as a whole has exactly one valid assignment. A correct manifest fails because of the evaluation order. Design principle 5 requires fixing that.

This ADR is deliberately small. It defines three things and nothing more:

1. what verification decides;
2. how identity is separated from that decision;
3. how "cannot tell" is kept apart from "violated".

## 1. Verification is constraint satisfaction over the whole manifest

An **assignment** σ maps every verified entry to a resource of its type. σ is **valid** when all of the following hold:

1. **Injective:** distinct entries of one resource type map to distinct resources.
2. **Admissible:** σ(e) is a candidate of e:
   - its location is not reserved;
   - it respects e's pin (an identity the precondition determined, ADR 0010 §2; setup's location in the fixture check);
   - it passes the event gate (ADR 0010 §4).
3. **Satisfying:** every expression of e holds on σ(e), with inherited observed values carried (ADR 0013). A reference `ref(t, f)` in field `g` is the equality `σ(e).g = σ(t).f`. References are relations, not values resolved in an order.
4. **Complete:** for every complete scope, every resource satisfying its predicate under σ is in the image of σ, or is reserved.
5. **Absent:** for every absence constraint, no resource satisfies its predicate under σ.

Verification is **satisfied** iff a valid assignment exists.

## 2. Existence and identity are separate

Let V be the set of valid assignments.

- **The verdict depends only on existence:** V is non-empty.
- **An entry is `bound` to r iff σ(e) = r for every σ ∈ V.** Otherwise it is `unbound`.
- **Only bound entries are observed.** A bound entry's snapshot holds its location and its resource's fields. An unbound entry holds nothing.
  - Field-level determination for unbound entries, such as twins that share a label, is **deferred**. There is no new provenance.
  - Inside one run, references to unbound entries are still constraints within V. They only never leave the run as values.

**Continuity across runs.** Only identities a precondition determined carry: they are pinned. Unbound identities are never reconstructed. A layer after the precondition that **updates or removes** an inherited entry needs that entry's earlier identity. The precondition must have bound it, or the verification is refused before any I/O, as `remove` already is.

The reason is a false pass:

- A precondition leaves twin orders `a` and `b` (`status: "new"`) unbound over rows x and y.
- The next manifest updates `a` to `status: "paid"`.
- The application _inserts_ a new row z with `status: "paid"` instead of updating x or y.
- Without the rule, a = z, b = x is valid, and the insertion passes as an update.

With the rule, the manifest has to make the twins distinguishable first, by declaring a field that tells them apart (design principle 4).

## 3. Inconclusive is not violated

| Outcome        | Meaning                                                                                                | `passed` | Usable as precondition |
| -------------- | ------------------------------------------------------------------------------------------------------ | -------- | ---------------------- |
| `satisfied`    | A valid assignment exists, and every entry's identity is decided (bound or unbound).                   | true     | yes                    |
| `violated`     | No valid assignment exists (proven).                                                                   | false    | no                     |
| `inconclusive` | The search budget ran out, either before finding a valid assignment or before deciding every identity. | false    | no                     |

There is one budget. Running out anywhere is `inconclusive`. An inconclusive run never passes, and its snapshot is never a precondition (design principle 2). Raising the budget can only turn `inconclusive` into a decided result.

## Procedure

1. **Domains.** For each entry, the candidates that satisfy its reference-free constraints, its pin, the reservations, the event gate and its secret evidence. They are discovered with reference-free filters, so the reads are supersets (ADR 0006).
2. **Propagation.** Prune both sides of every reference equality to values with a partner, and repeat to a fixpoint. This never removes a member of V.
3. **Witness.** Branch only on the undetermined values of referenced fields. With those values fixed, each resource type is the existing assignment problem, so `solveAssignment` per component decides it, completeness included. The first valid branch proves `satisfied` (or ends the search with `violated`).
4. **Identity by counterexample.** For each entry e, search for a valid σ with σ(e) ≠ σ₀(e). Finding one means `unbound`; proving there is none means `bound`. Any σ found along the way settles every entry it differs on, without a dedicated search.
5. **Budget.** Exhausting it in step 3 or step 4 gives `inconclusive`.

Inside a branch, the per-type problem and the exact forced-edge test are unchanged. A faster forced-edge algorithm remains deferred.

**Proofs need complete reads.** `violated`, `bound`, completeness and absence are proofs about the store's contents. A store that cannot return every resource matching a query must refuse the query. It must not return a partial list (DESIGN.md §11).

## What changes

| Area                   | Change                                                                                                         |
| ---------------------- | -------------------------------------------------------------------------------------------------------------- |
| `engine.ts` `decide()` | Replace the stratum loop and final barrier with domains, propagation, witness and counterexamples.             |
| `assignment.ts`        | `solveAssignment` accepts forbidden edges, and returns a witness.                                              |
| `VerifyResult`         | Adds `verdict`. `passed` means `satisfied` and no failure.                                                     |
| Failures               | New kind `inconclusive`. `ambiguous_identity` no longer fails a satisfied verification.                        |
| `plan.ts`              | Strata become a search order. Inherited entries that are updated or removed must be bound in the precondition. |
| Snapshots              | Unchanged: bound entries are observed, unbound entries carry nothing.                                          |

## Oracle

An independent brute-force oracle is the specification for small manifests (≤ 6 entries, ≤ 6 resources per type):

- It enumerates every injective assignment.
- It checks conditions 1–5 literally.
- It derives the verdict and the bound entries from V by definition.

The engine is compared with it on generated manifests that include cross-type references, references between siblings, scopes and absences with references, pins and reservations.

## Consequences

- #82's example is satisfied, with both contracts bound.
- Correct manifests no longer fail because of stratum order. No guessing remains: only identities common to every valid assignment are bound.
- Search cost is bounded by an explicit budget. Running out of it is never a pass.
