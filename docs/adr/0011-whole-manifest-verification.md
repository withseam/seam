# ADR 0011 — Verify the manifest as a whole

Status: accepted (#82, #87). Refines ADR 0004, ADR 0005 and ADR 0010. Uses the terms of ADR 0014.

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
| constraint   | conditions 1–5 below                                                                     |
| solution     | an assignment that satisfies every constraint                                            |

**Domains.** r ∈ D(e) iff r is admissible for e:

- its location is not reserved;
- it respects e's pin: an identity the `before` snapshot determined (ADR 0010 §2), or setup's location in the fixture check;
- it passes the event gate (ADR 0010 §4) and the secret check;
- it satisfies every reference-free expression of e, with inherited observed values carried (ADR 0013).

**Constraints.**

1. **All-different:** distinct entries of one resource type take distinct resources.
2. **Reference equality:** a reference `ref(t, f)` at path p of e (a field, or a leaf inside an `object` or `array` in a field) is the constraint `σ(e).p = σ(t).f`. The structure around p still holds as declared: object keys and array lengths must match, and the other leaves keep their own expressions. A reference is a relation, not a value resolved in an order (ADR 0014).
3. **Completeness:** for every complete scope, every resource that satisfies its predicate under σ is in the image of σ, or is reserved.
4. **Absence:** for every absence constraint, no resource satisfies its predicate under σ.
5. **Removal:** for every removal newer than the `before` snapshot, no resource exists at the location that snapshot bound. A removal does not depend on σ, but it is part of the contract: if it fails, no assignment is a solution.

**The contract holds** iff a solution exists. This is the mathematical condition. What the engine may report is a separate question (§3).

**Where references occur.** A reference is a constraint wherever it appears, and the solution is decided over all of them:

- a field of an entry;
- a leaf of a nested `object` or `array` expression, constrained leaf by leaf;
- the `where` of a `complete` scope: the scope's predicate depends on σ, so which resources it requires depends on σ;
- the `where` of an `absent` constraint, in the same way.

**References to values not re-evaluated in this run.** A carried event (ADR 0012) is not a variable. Its location is fixed and reserved, and its values are the carried observations. A reference to it is an equality with that constant, as today. A reference to a removed entry is rejected when the manifest is composed.

## 2. Existence and identity are separate

Let S be the set of solutions.

- **The verdict depends only on existence:** S is non-empty.
- **Identity is the backbone.** An entry is **bound** to r iff σ(e) = r for every σ ∈ S. Otherwise it is **ambiguous**. This replaces `unbound` (ADR 0014).
- **Only bound entries are observed.** A bound entry's snapshot holds its location and its resource's fields. An ambiguous entry holds neither.
  - Field-level determination for ambiguous entries, such as twins that share a label, is **deferred**. There is no new provenance.
  - Inside one run, references to ambiguous entries are still constraints over S. They only never leave the run as values.
  - **This replaces a guarantee.** DESIGN.md §3 property 5 says that anything depending on an unbound identity fails explicitly. That rule existed because a reference was resolved as a value: a reference to an undecided entry had no value to resolve. As a constraint, it needs none. Two orders and two invoices, each invoice referencing its order, with two solutions, now pass with all four entries ambiguous. That is correct: the state satisfies the manifest, nothing is guessed, and no identity is recorded. What stays is "no guessing": an ambiguous identity is never recorded and never pins a later run. DESIGN.md §3 is updated with the implementation.

**Continuity across runs.** Only identities a `before` snapshot bound carry: they are pinned. Ambiguous identities are never reconstructed. A layer after the snapshot's manifest that **updates or removes** an inherited entry needs that entry's earlier identity. The snapshot must have bound it, or verification is refused before any I/O, as `remove` already is.

The reason is a false pass:

- A `before` snapshot leaves twin orders `a` and `b` (`status: "new"`) ambiguous over rows x and y.
- The next manifest updates `a` to `status: "paid"`.
- The application _inserts_ a new row z with `status: "paid"` instead of updating x or y.
- Without the rule, σ = {a ↦ z, b ↦ x} is a solution, and the insertion passes as an update.

With the rule, the author first has to make the twins distinguishable, by declaring a field that tells them apart (design principle 4).

**A later binding is not retroactive.** An entry ambiguous in the `before` snapshot may become bound in a later run, for example because a newer layer adds a new entry that references it (a new entry is not an update of the ambiguous one, so the continuity rule allows it), or in a state check without `before`. That binding is about this run's state only. It does not prove that the entry was the same resource in the earlier scenario. The entry's observation records this run, and only an identity bound in the `before` snapshot is a pin.

**State checks and transition checks guarantee different things.**

|                                  | Without `before` (a state check)                                                    | With `before` (a transition check)                                                                                                                                 |
| -------------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| What is checked                  | The current state satisfies the manifest.                                           | The current state satisfies the manifest, and is reached from the `before` state.                                                                                  |
| Inherited fields                 | Checked against their expressions.                                                  | Pinned resources keep their observed values unless a change is declared (frame condition, ADR 0013).                                                               |
| Update of an inherited entry     | Indistinguishable from inserting a look-alike and deleting or keeping the original. | The pinned resource itself must carry the update. An entry ambiguous in `before` is refused.                                                                       |
| Continuity of an unchanged entry | Not checked.                                                                        | Checked only for entries bound in `before` (pins). An entry ambiguous in `before` and unchanged since may be satisfied by a look-alike that replaced the original. |
| Removal                          | Refused: nothing locates the entry.                                                 | Checked at the pinned location. An entry ambiguous in `before` is refused.                                                                                         |

## 3. Inconclusive is not violated

The verdict is what the engine can **safely report**, which is stricter than the contract holding. A `satisfied` snapshot records each entry's identity, so the engine reports it only when it has also decided every identity.

| Verdict        | Condition                                                                                                              | `passed` | Usable as `before` |
| -------------- | ---------------------------------------------------------------------------------------------------------------------- | -------- | ------------------ |
| `satisfied`    | S ≠ ∅ is proven, **and** every entry is decided: bound or ambiguous.                                                   | true     | yes                |
| `violated`     | S = ∅ is proven.                                                                                                       | false    | no                 |
| `inconclusive` | The budget ran out before S ≠ ∅ or S = ∅ was proven, or after a solution was found but before every entry was decided. | false    | no                 |

- **The contract may hold, and the verdict still be `inconclusive`.** A witness proves that the contract holds. If the backbone search then runs out of budget, the run is `inconclusive`, not `satisfied`: an undecided identity can be neither recorded as bound nor safely left out.
- **No identity is decided when S = ∅.** Over an empty set every entry would trivially be "bound" to anything. A `violated` run binds nothing and skips the backbone search entirely.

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
  | { identity: "ambiguous"; run: string; store: string; resource: string; location?: undefined; fields: Readonly<Record<string, undefined>> } // always empty; reads must check
```

- **Setup's snapshot** is the fixture check's verdict, with every entry bound at the location setup wrote. Its fields have provenance `materialized`. That provenance, not an outcome, is how later runs recognise setup-created events.
- **Setup's write receipt.** When setup writes resources and its fixture check then fails, `SetupError` keeps what it wrote, with locations, for cleanup. It is a plain record of writes, not a snapshot, so it can never be passed as `before`.
- **A snapshot that is not `satisfied`** holds no entry observations, including when the contract held but the run was `inconclusive`. It is returned for diagnosis together with `failures`, and it is never accepted as `before`.
- `VerifyResult.passed` stays, as `verdict === "satisfied"`.

No other type is added.

## Procedure

1. **Domains.** Compute D(e) for every entry with reference-free filters, so the reads are supersets (ADR 0006).
2. **Propagation.** Make the reference constraints **arc consistent**: remove a value from D(e) when no value in the other entry's domain satisfies the equality, and repeat to a fixpoint. This is arc consistency on the binary reference constraints only. All-different, completeness and absence are not propagated here. Arc consistency removes no value that belongs to a solution.
3. **Witness.** Branch only on the undetermined values of referenced fields. With those values fixed, each resource type is the existing assignment problem: a matching that covers the entries and the required resources. `solveAssignment` per component decides it, completeness included. Absence (constraint 4) is checked in the same branch, after the referenced values are fixed and before the branch counts as a solution; removals (constraint 5) are checked once. The first solution found is the witness: it proves that the contract holds, which is necessary for `satisfied` but not sufficient (§3). An exhausted search without a solution proves `violated`.
4. **Backbone by counterexample.** Each candidate counterexample is checked against constraints 1–5 exactly as a witness is. For each entry e, search for a solution σ with σ(e) ≠ σ₀(e), where σ₀ is the witness. Finding one makes e ambiguous; proving there is none makes e bound. Any solution found along the way decides every entry it differs on.
5. **Budget.** Exhausting it in step 3 or step 4 gives `inconclusive`. Step 4 runs only after a witness exists: a `violated` run decides no identity.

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
- It checks constraints 1–5 literally, and keeps the solutions.
- It derives the verdict and the backbone from S by definition.

The engine is compared with it on generated manifests that include cross-type references, references between siblings, scopes and absences with references, pins and reservations.

## Consequences

- #82's example is satisfied, with both contracts bound.
- Correct manifests no longer fail because of stratum order. No guessing remains: only backbone identities are bound.
- Search cost is bounded by an explicit budget. Running out of it is never a pass.
- The snapshot answers one question per field: the verdict, each entry's identity, and each field's provenance.
