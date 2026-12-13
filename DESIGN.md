# drizzle-seam — design properties

Companion to [README.md](./README.md) (the map of modules and pipelines).
This document records the engine's load-bearing properties and the
trade-offs behind them, so future changes can be judged against the model
instead of against habit. Vocabulary: a cell denotes a **set of acceptable
values**; setup = **sample** a point, verification = **membership** test
(see README "The model").

## 1. Verification and identity binding are separate questions

For rows whose PK is store-assigned (`rule.autoIncrement()` on rows the app
creates), the verifier locates candidates by relation scope and then answers
two different questions:

- **Verification** — is the state correct? True iff the expected rows and
  the candidate rows can be paired one-to-one (a perfect matching exists in
  the compatibility graph). Rows that are identical except for their PK are
  a legal state and verify fine.
- **Binding** — which live row is which entry? An identity observation is
  recorded only when it is _forced_: when every valid pairing assigns the
  same actual row to an entry (computed by peeling degree-1 vertices from
  both sides of the graph). Nothing is ever guessed.

Entries whose identity stays ambiguous are verified but **unbound**: they
carry no PK observation, and a later `ref()` to them fails lazily with an
explicit ambiguity error ("add a distinguishing column"), at the point where
the identity is actually needed — not before. This keeps two invariants at
once: legal duplicate rows are expressible, and a wrong id can never leak
into the observation chain.

## 2. The attributability regime (why exact counts, and what they assume)

A relation-scope verification requires the scope's candidate row count to equal the
expected row count. This is not optional strictness — it is what makes the
declared state a _complete_ contract at the row-set level (duplicate-INSERT bugs
are detectable) and what keeps identity binding sound (a foreign row could
otherwise capture a binding).

Two invariants keep the count meaningful:

- **A known primary key does not shrink a scope.** Once a row's PK has been
  observed, later verifications still count and match the whole scope; the PK
  only pins which scope row the entry is.
- **Binding is injective across a verification.** Distinct entries never bind
  the same live row, even when their scopes overlap or one of them is located
  by primary key: setup creates one row per entry, so verification requires
  one row per entry (`identity_conflict` otherwise).
- **Overlapping scopes are matched jointly.** When one live row lies in
  several declared scopes, those scopes form one group: their union of rows
  must pair one-to-one with their union of entries. A row declared by any
  entry is accounted for, so the verdict does not depend on which scope is
  processed first. Disjoint scopes are still counted separately.
- **References resolve before batching.** An entry whose `ref()` target is
  verified later in the same run waits for its own turn instead of joining an
  earlier batch, so it never resolves through a stale precondition value.
  Limit: such an entry is matched in a later batch, and an earlier batch
  cannot know which of its scope rows the later entry will claim. That case
  can fail as a count mismatch; it cannot pass falsely.

The engine cannot guarantee the precondition this needs — that every row in
the scope is attributable to (precondition + the step under verification). The
operating conventions manufacture that attributability:

- **Unique generated data, not cleanup** — scope keys are freshly generated
  parent ids, so scopes start empty by construction; leftover rows from
  earlier runs live in other scopes. (Workspace disposability and the DB
  reset absorb the resulting growth.)
- **Declare every row the app writes into a declared scope** — undeclared
  _tables_ are entirely ignored (declare only what the test cares
  about); but once a scope is touched, it is all-or-nothing, by design.
- **Writes must be persisted by verification time** — row presence has no leeway
  window; asynchronous persistence must be awaited by the step itself.

Within a declared scope, violating a convention turns verification red
(count mismatch, ambiguity, identity conflict); it does not pass silently.
Outside declared scopes the engine sees nothing, so some violations stay
green:

- writes into undeclared tables, stores or scopes are invisible (#9);
- a pre-existing row from another run that happens to match an expected row
  in a scope whose keys were not freshly generated can satisfy that row.

The conventions are therefore part of what `passed: true` means, not only
what keeps runs operable. See "Guarantee scope" below.

This is the intrinsic price of asserting through the UI against a shared
live runtime, where transaction-level isolation is impossible. The classic
alternatives (rollback-wrapped tests, per-test databases, subset semantics)
each give up the thing this engine exists for.

## 3. Fixtures reuse verified contracts

The same definition that inserts a fixture (`setupManifest`) is verified as an
expectation (`verifyManifest`) after the real UI/API flow that produces it.
When a test chain verifies manifest _N_ and a later test starts from a fixture
of manifest _N_, the fixture is generated from a **contract that a real run of
the application satisfied**, as recently as that chain last passed. It is not
an author's guess about what the app writes, and the contract cannot drift
from the application without a verification failing.

What this does **not** guarantee is that every concrete state the manifest
can produce is reachable by the application. Two properties must be kept
apart:

1. **Contract reuse (guaranteed for verified entries).** The constraints the
   fixture is generated from (literals, rules, refs, declared rows and scopes)
   were satisfied by a real run of the earlier scenario, for every entry that
   run actually verified. Under `depth: "delta"` (§6), inherited entries are
   not re-checked at this seam: they were verified at an earlier one, and a
   change to them since then (for example a deleted parent) is not detected.
   Verify with `depth: "full"` at a flow boundary to extend the guarantee to
   every persistent-store entry. Inherited entries of test-window stores
   (MailPit) are skipped even then: an event is verified once, in the step
   that produced it.
2. **Reachability of every concrete state (not guaranteed).** Setup _samples_
   a concrete point from each rule's set (a token, an email, a timestamp, an
   integer), and undeclared columns take database defaults (see the fidelity
   gaps below). The app produced _some_ member of each set, not necessarily
   the sampled one, and it may never produce particular combinations of them.

Tighter manifests (more literals, narrower rules, more declared columns)
shrink the gap between the two. They never close it for values the app
generates itself.

Vocabulary:

- a **seam** is a boundary between steps (the end of one step and the start
  of the next);
- a **state manifest** declares the state expected at a seam;
- a **state** is the cumulative state expected at one point of a flow, as a
  named manifest: `defineManifest(name, m => ...)` may name the initial
  state, and each `.state(name, delta)` inside `extendManifest(parent, m => ...)`
  layers a delta on the previous state and names the result. A step is what
  the app does; a state is what should hold after it;
- a **fixture** is the concrete data `setupManifest` inserts to reproduce a
  manifest's state;
- **materialization** is the lower-level operation that evaluates setup
  rules into concrete cell values.

Known fidelity gaps (inherent, documented rather than solved):

- auto-managed columns the manifest does not declare (SQL defaults,
  `onUpdate`, generated) take DB defaults on insert rather than
  app-produced values, and are not compared. Once declared, they are
  always compared: an explicit expectation is never skipped. Generated
  columns are omitted from the insert even when declared, so the database
  computes them;
- app sessions and in-memory state are not reproduced;
- state not modeled as a store is not reproduced.

## Guarantee scope

`passed: true` means: every declared entry that was verified was located
and its declared cells satisfied their literals and rules. In detail:

- **Completeness:** within a declared relation scope, the live rows are exactly
  the declared entries (§2). Knowing a row's primary key does not shrink its
  scope, binding is injective across a verification, and overlapping scopes
  are matched jointly. Limit: an entry whose scope depends on a value verified
  later in the run is matched in a later batch, so that case can fail as a
  count mismatch, but it cannot pass falsely (§2).
- **Absence:** not expressible yet. Rows that must not exist cannot be
  declared (#8).
- **Isolation:** Seam does not isolate runs. Isolation comes from the operating
  conventions in §2 (unique generated scope keys), not from the engine.
- **Attributability:** assumed, not verified. Writes outside declared stores,
  resources and scopes are invisible (#9).
- **Observation scope:** only declared stores, resources and scopes are read.
  `depth: "delta"` skips inherited entries (§6), and test-window stores skip
  inherited entries.
- **Observations:** an entry with any failed verification step is excluded,
  and an ambiguous identity is emitted without its store-assigned columns
  (never as `null`), so a later `ref()` to either fails explicitly. Markers
  never come from observed data (#24). Passed entries of non-DB stores still
  fall back to their verified expectations for columns the store did not
  publish (#33); full per-column provenance is #32.
- **Reachability:** fixtures reuse verified contracts; sampled concrete states
  are not guaranteed reachable (§3).

## 4. Test windows are per step

`rule.timestamp()` denotes "written during the step under verification". Each verified
step's window should open where the previous verification ended (the caller
threads `testWindow` across steps; it is optional when nothing in the
verified state judges time), so a value written by an earlier step
cannot satisfy a later step's window — a guardrail that also lets stores
with window-scoped identity (Mailpit's exactly-one-message rule) stay
strict without forcing authors to make every message globally unique across
a chain. Corollary of the authoring rule: declare a `rule.timestamp()` on the
step that persists it; inherited timestamp columns compare against the
observed value, not a window.

## 5. Strain belongs in stores

Stores may need store-specific discipline to locate resources (Mailpit's
test-window match, GCS ref-composed object names, Firestore token paths).
The design rule is not "no discipline" but "the discipline must not leak
into manifest content": when authors have to contort declared data to help
a store locate things, fix the store (or the options the orchestrator
feeds it), not the manifests.

## 6. Verification depth is a policy, not a constant

The cumulative definition does not have to be re-verified in full at every
step. `verifyManifest(..., { depth })` supports:

- `"full"` — every entry (the default);
- `"delta"` — only entries the definition's own layer wrote, derived from
  `definition.layers` with no extra authoring. Inherited entries were
  verified by the previous step and their realized values flow in
  through the precondition; they still template the observed-entries
  output, but are neither located nor compared. Exception: an inherited DB
  entry whose row is unknown (no concrete or observed primary key) in a table
  the delta touches is verified too, because its row could otherwise be
  occupied by a delta entry.

A recommended runner policy is "boundary-full": delta on intermediate
steps, full on the last verified step of a flow. Trade-off: a regression on
an inherited row surfaces at the flow boundary instead of mid-flow; in
exchange, verification cost drops from O(steps × cumulative rows) to
roughly O(steps × delta rows).

## 7. Failures are classified, not just described

Every `VerificationFailure` carries a `kind` (`cell_mismatch`, `row_missing`,
`row_duplicate`, `scope_count`, `scope_unpairable`, `unresolved`,
`ambiguous_identity`, `unlocatable`, `schema`, `store`) so consumers branch
on the class instead of parsing messages, plus a `hint` where the engine
can tell the likely fix (regime violations mostly: an undeclared row in a
scope, a write not persisted by verification time, a missing scope column).
Scope-count failures embed the full unmatched candidate rows — the verifier
already fetched them — and Mailpit's no-match failure names the nearest
in-window candidate with its first field diffs. `VerificationVerdict.failures`
exposes the structured list (run logs include it); `details` stays the
human-readable flattening.
