# Seam — Design

Seam is a state contract engine for testing. It stitches independently runnable
test scenarios together through **verifiable state contracts**: the state at a
scenario boundary (a _seam_) is declared once, and the same declaration is used
to **set up** that state as a fixture and to **verify** that a real application
produced it.

Seam was formerly `drizzle-seam`. This document describes the redesigned,
ORM-independent architecture. Nothing here is constrained by the old API: the
old implementation is frozen on the `legacy/drizzle-seam` branch
(`2c93f0c637f1747c4ce5a97730db5e9e0e8812dd`) and is used only as a source of
lessons and regression cases. Decisions are recorded as ADRs in `docs/adr/`.

## 1. Purpose and non-goals

Seam exists so that a long business flow (UI or API driven, against a shared
sandbox) can be split into scenarios that run independently, without letting
the fixtures they start from drift away from what the application really
writes.

Seam is **not** an ORM, a test runner, an environment provisioner, a data
generator or a mock server. It complements environment provisioners, browser
automation, test runners, ORMs, emulators and mock servers. The core depends
on none of them.

### Design principles

Missing an anomaly that should fail a test is the most serious failure Seam can have.

- **A test that fails on correct application behaviour** gets investigated. If the change was intended, the developer updates the manifest.
- **A test that passes despite an anomaly** gives no reason to look at all.

The two are not symmetric, and Seam treats them accordingly. Seam checks the concrete state the application leaves behind (a database, a bucket, a mailbox) against the manifest, which is the oracle. Manifest authors are expected to look into the application's internals and data structures.

1. **Soundness first.** Verification soundness takes priority over convenience and performance.
2. **No evidence, no pass.** When the evidence a verification needs is missing, it does not pass.
3. **Simplifying never hides violations.** A simplification must not make Seam silently accept a contract violation it used to detect.
4. **Declaring intended changes is the author's job.** Authors may study the implementation and declare the state changes they intend, for example that a scenario updates `updated_at`.
5. **Correct manifests must not fail for engine reasons.** A correct manifest must not fail because of evaluation order or algorithmic limits. Those failures are engine bugs and are fixed.

### Scope: state contracts across an application

Seam declares the conditions a business flow must leave behind across the
states an application consists of, and makes those states both constructible
and checkable. A database is the most structured and controllable of them,
so it is the centre, but not the boundary. Over time the same framework is
meant to cover relational and document databases, object storage, caches,
authentication, sessions, browser storage, client-side application state,
mail, message queues and external API mocks.

The adapter protocol distinguishes current state (`persistent`, the default)
from events that happened within a test window (`event`). Current state can
live in a process or a browser document. A resource's capabilities say whether
it can be set up and what can be observed (ADR 0019). Mock configuration is a
potential use case with its own requirements (#51), including fixture inputs
that may have no observable state.

### Reuse models, keep the oracle independent

Applications already carry machine-readable models: database and ORM schemas,
TypeScript types, validation and API schemas, authorization policies and
client-side state. Seam reuses them wherever it can (adapters introspect
schemas, field types come from the store) so that a manifest only adds the
concrete state a business flow must reach. The aim is to stop maintaining the
same knowledge in several places: the data structure under test, fixtures,
factories, assertions and the expected states of a test model.

Two limits apply:

- A data model does not capture the whole domain, and a manifest is not a
  complete state-transition model. Business decisions, operations, transition
  conditions and authorization belong to the models and tools built for them;
  Seam composes with them.
- **Structure may be reused; expectations may not be copied.** Types,
  structure, relations and constraints can come from the application. The
  implementation under test and the data it produced must never become the
  expected values unconditionally: a bug would then be accepted as the
  specification. The manifest is the oracle, and the store is what Seam
  observes.

Expectations differ by where they come from: observed data, values inferred
from the implementation, values from an independent specification, and values
a person confirmed. Where an observation came from (its provenance, §10) and
why an expectation is right are separate questions. Seam records the first;
recording the second, for example for AI-assisted authoring, is future work
and adds nothing to snapshots now.

### Capture. Declare. Resume.

The workflow for turning an application's behaviour into a contract has
three steps (ADR 0033):

1. **Capture.** A one-shot CLI command records the state of the configured
   stores before and after an operation, and compares any two captures.
2. **Declare.** A person or an agent writes the intended state as an
   ordinary Manifest.
3. **Resume.** Later scenarios start from that Manifest through Setup and
   Verification.

Capture reuses the store configuration and adapters that tests use. It lives
outside Core. A capture is an observation of the system, not a Snapshot
(§10) and not an expectation. Verification never requires one.

### Four separate properties

| Property            | Meaning                                                  |
| ------------------- | -------------------------------------------------------- |
| **Expressiveness**  | The properties worth checking can be declared.           |
| **Observability**   | The state they concern can be read from the real system. |
| **Controllability** | The state a scenario starts from can be constructed.     |
| **Soundness**       | A declared condition that does not hold never passes.    |

They interact, but they are separate design problems, and Seam guarantees
nothing about what a manifest does not declare. More expressiveness or more
supported stores never comes at the cost of soundness: a store that cannot
observe what a constraint needs refuses the constraint (design principle 2).

### Simplicity

Seam does not build a test framework or runner, a formal verification tool,
an authorization engine or a general-purpose constraint solver. Users write
tests with the runner and methods they already use. A manifest is an
immutable value: it can be passed around, and ordinary helper functions can
build or extend it. A new abstraction or public API is introduced only for a
concrete use case whose need has been shown (AGENTS.md).

## 2. Vocabulary

| Term               | Meaning                                                                                                                                                                                                            |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Seam**           | The state boundary between two scenarios.                                                                                                                                                                          |
| **State contract** | What must hold at a seam.                                                                                                                                                                                          |
| **Manifest**       | A state manifest: the declaration of a state contract (entries, constraints, scopes). It is not state itself. Manifests are named and compose: a manifest is its parent plus a delta (`defineManifest`, `extend`). |
| **Entry**          | One declared resource (a row, an object, a document, a message) in a store.                                                                                                                                        |
| **Expression**     | A declared cell: a literal, a value rule, a reference, a generated value.                                                                                                                                          |
| **Value**          | Concrete data (`SeamValue`): what stores hold and what observations contain.                                                                                                                                       |
| **Precondition**   | The state contract a scenario starts from: the manifest of the earlier scenario. The `before` snapshot is the evidence that it held.                                                                               |
| **Fixture**        | The concrete state produced by setting up a manifest.                                                                                                                                                              |
| **Observation**    | A value obtained at run time (written by setup or read by verification), with its provenance.                                                                                                                      |
| **Run**            | One `setup` or `verify` call. Observations belong to a run and form its snapshot.                                                                                                                                  |
| **Store**          | An adapter instance bound to a Seam instance under a name.                                                                                                                                                         |
| **Resource type**  | A kind of resource in a store (a table, a bucket, a collection, a mailbox).                                                                                                                                        |

## 3. Guarantees and non-guarantees

`passed: true` from `verify` (the verdict `satisfied`, ADR 0011) guarantees, for the state being verified:

1. **A solution exists.** Every verified entry can be given its own resource
   so that, together, every declared expression holds: a literal is equal
   (type-aware, lossless), a rule holds its membership predicate, and a
   reference is an equality between two entries' fields. Completeness,
   absence and removals hold under that same assignment.
2. **Injective identity.** Distinct entries for the same registered resource
   type take distinct locations. Setup creates one resource per entry, so
   verification requires one resource per entry. Register a physical resource
   once. The sandbox rejects overlapping physical storage claims before a
   run (ADR 0027). Distinct endpoints can still route to the same backing
   data when the adapter cannot identify them as aliases.
3. **Declared completeness.** The same assignment accounts for every eligible
   resource matching each declared complete scope. For events, eligibility and
   reserved carried history follow §11.
4. **Declared absence.** No eligible resource matches an absence constraint.
5. **No guessing.** An entry is bound only when every solution gives it the
   same resource (the backbone). Otherwise it is reported as ambiguous, and
   nothing about it is recorded or carried to a later run.
6. **Order independence.** The verdict and every identity depend only on the
   manifest and the stores, never on declaration order or evaluation order.
7. **Observations are facts.** A snapshot contains only values that were
   written or read in its run (or carried over from its `before` snapshot with
   their original provenance). It never contains a declared expectation
   presented as an observation or a value for an ambiguous identity. Only a
   satisfied run's snapshot holds entries.
8. **Inconclusive is not a pass.** When the search budget runs out before
   the verdict or every identity is decided, the verdict is `inconclusive`:
   `passed` is false and the snapshot is never accepted as `before`.

Seam does **not** guarantee:

- **Attributability.** Seam does not isolate runs or identify which run wrote
  persistent data. A pre-existing resource in a shared environment can satisfy
  an entry if it matches the contract. A complete scope detects extra matching
  resources, an absence constraint detects any matching resource, and a
  `before` pin restricts identity to a known location. None identifies the
  writer. Use unique scope keys or disposable sandboxes for isolation.
  A pass says nothing about changes outside the declared contract.
- **Reachability of every concrete state.** A fixture is generated from a
  contract that a real run satisfied. Setup samples _one_ member of each rule's
  set and leaves undeclared fields to the store's defaults, so a particular
  concrete fixture is not necessarily reachable by the application. Tighter
  contracts narrow the gap; they never close it for values the app generates.
- **Re-verification of past events.** An inherited event was verified by the
  run that observed it. Later runs carry it and report it as carried, not as
  verified again (ADR 0012).

### Relation to established concepts

Seam borrows the meaning of several established terms. It keeps its own names
in the public API (`manifest`, `before`, `complete`, `absent`), and the design
documents use the established terms below where the meaning matches. Where
Seam guarantees less than the formal concept, the difference is stated.

- **Precondition and postcondition (Hoare logic, Design by Contract).** A
  scenario is a Hoare triple `{P} C {Q}`:
  - P is the parent manifest, C is the application step, and Q is the child
    manifest. Each manifest is the postcondition of the scenario that ends at
    it and the precondition of the scenario that starts from it.
  - With resources that support fixture writes and readback, successful setup
    establishes P by building and checking a state that satisfies it.
  - The `before` snapshot is not the precondition itself. It is the evidence
    that P held in this sandbox, together with the identities and values
    observed then.
  - **Difference:** Seam checks one execution of C, not every execution. A
    pass is a test result, not a proof that C establishes Q from every state
    satisfying P.
- **Frame condition.** An operation's specification names what it may change
  (its frame, or modifies clause); the frame condition guarantees that
  everything outside the frame stays unchanged. In Seam, a newer layer's
  `update` (or a new declaration) plays the role of the modifies clause, and
  the observed values of inherited fields stay unchanged otherwise (§9,
  ADR 0013).
  - **Difference:** the frame covers only the **observed fields of entries
    the manifest declares**, and only with a `before` snapshot. Undeclared
    fields, undeclared resources and unobserved values are outside the frame.
    References are never framed: they are live relations. Inherited events
    are carried as history, not re-verified.
- **Exhaustive verification.** Exhaustive testing requires every state change
  to be asserted. Seam is exhaustive only over its frame and inside declared
  complete scopes. Elsewhere it is non-exhaustive by design.
- **Open world and local closed world.** Seam makes the open-world
  assumption: a resource or field the manifest does not mention may exist and
  may change. `complete(resource, where)` closes the world over one predicate:
  every eligible resource that satisfies it is accounted for.
  `absent(resource, where)` requires no eligible matches.
- **References: lookup in setup, constraint in verification.**
  `expr.ref(entry, field)` means two things, one per direction:
  - **Setup** looks the value up: it writes the referenced entry first and
    copies the value it materialized.
  - **Verification** treats it as an **equality constraint** between two
    entries' fields, not a value to look up.
  - For `expr.concat`, render the referenced fields as exact text within
    that assignment. The inputs remain live and the output may be
    non-unique ([ADR 0032](docs/adr/0032-exact-reference-text.md)).

  The constraint holds over the whole manifest (ADR 0011): a later reference
  can decide which resource an earlier entry is.

- **Snapshot versus snapshot testing.** In snapshot testing (golden-master
  testing), a stored output becomes the expected value of later runs, and
  updating the snapshot accepts whatever the code now does. A Seam snapshot is
  never an oracle of its own. The manifest is always the oracle.
  - A snapshot records what a run that already passed the manifest observed.
  - Through `before`, it supplies only identities (pins) and observed values
    for fields the manifest declares.
  - A carried value already satisfied its expression, and carrying it only
    narrows the expectation to "unchanged". It never widens what passes, and
    it never adds expectations the manifest does not declare.
  - A failed run's snapshot is never accepted as `before`.
- **Constraint satisfaction and matching.** Identity is decided by
  assignments that satisfy every constraint, completeness included (§8). The
  constraint-satisfaction terms (assignment, solution, domain) are defined in
  ADR 0011. Forced edges and the solver are internal.

### What verification covers

What a passing `verify` detects, and what it does not:

| Application behaviour                                                        | Detected | Condition                                                              |
| ---------------------------------------------------------------------------- | -------- | ---------------------------------------------------------------------- |
| A declared field holds a value outside its expression                        | yes      |                                                                        |
| An inherited observed field changes without a declared change                | yes      | with `before` (frame condition)                                        |
| The same, without `before`                                                   | partly   | only if the new value violates the expression                          |
| A located resource is replaced by a look-alike (insert instead of update)    | yes      | with `before` (pin)                                                    |
| A declared entry has no matching resource, or two entries share one resource | yes      |                                                                        |
| A declared removal did not happen                                            | yes      | the entry must be located by `before`; otherwise refused               |
| A resource appears inside a complete scope, or matches an absence constraint | yes      |                                                                        |
| A declared event was not emitted within the window                           | yes      | events need a window                                                   |
| A resource appears or changes outside every declared scope                   | no       | open world                                                             |
| A field the manifest does not declare changes                                | no       | outside the frame                                                      |
| An inherited event is emitted again or changes                               | no       | carried, not re-verified (ADR 0012), unless a complete scope covers it |
| Another run interferes outside declared scopes                               | no       | isolation is a convention (see above)                                  |
| A fixture state the application itself could not reach                       | no       | setup samples one member per rule                                      |

## 4. Architecture overview

```
             ┌──────────────────────────── @withseam/core ───────────────────────────┐
 manifest ──▶│ DSL ─▶ IR (manifests, entries, expressions, scopes, absences)    │
  builders   │          │                                                       │
             │          ▼                                                       │
             │   Planner: pins, carried values, setup order                     │
             │          │                                                       │
             │   ┌──────┴───────┐                                               │
             │   ▼              ▼                                               │
             │ Setup evaluator  Verification evaluator                          │
             │  (sample rules,   (domains, reference constraints, search,       │
             │   resolve refs,    backbone identity, completeness,              │
             │   materialize)     absence, membership)                          │
             │   │              │                                               │
             │   └──────┬───────┘                                               │
             │          ▼                                                       │
             │   Run context: clock, random, observation snapshot, failures     │
             └──────────┬───────────────────────────────────────────────────────┘
                        │ Store adapter protocol (values in, normalized values out)
        ┌───────────────┼───────────────────┬────────────────┬──────────────┐
        ▼               ▼                   ▼                ▼              ▼
   memory store    SQL adapter          GCS adapter     MailPit adapter  Firestore …
                  (dialects: MySQL,
                   PostgreSQL; schema
                   from Drizzle or DB
                   metadata)
```

The core owns **all** semantics: expressions, values, rules, references,
identity, scopes, observations and failures. Adapters own **I/O and value
normalization**: writing resources, returning candidate resources as normalized
values, and declaring what they can do. Adapters never evaluate rules and never
compare values.

## 5. Manifests: expressions are not data

The root cause of several legacy bugs (#24, #60, #61) was that declarations and
data shared one representation, plain JSON, and markers were recognized by
shape. Seam separates them by type (ADR 0001).

- A manifest is an **intermediate representation (IR)**: entries whose fields
  hold `Expr` nodes. `Expr` is a small closed set of classes: `Literal`,
  `RuleExpr`, `RefExpr`, `ConcatExpr`, `GeneratedExpr`, `ObjectExpr`/`ArrayExpr` (structures
  with expressions inside).
- The DSL converts its input **once, at the boundary**. A builder call such as
  `rule.token()` or `expr.ref(author, "id")` returns an `Expr`. Any other value,
  including objects and arrays, becomes a `Literal`. A literal is never
  reinterpreted, so JSON that happens to contain `kind` is data.
- Observations are **values**, not expressions. They enter a manifest
  evaluation only through the explicit inheritance rule (§9), never by being
  parsed as declarations.
- Expressions are identified by class (`instanceof`). Their TypeScript type is
  the same class, made nominal by a private member, so a structurally similar
  object is not assignable to it. Runtime and type-level identity therefore
  agree. A spread copy is a plain object in both worlds, and it is data.
- Structures that contain expressions are explicit (`expr.object({...})`,
  `expr.array([...])`). This keeps the field types shallow,
  which is what keeps type checking cheap (ADR 0007).

### Composition

A manifest is `parent + delta`. A delta can add entries, override fields of
inherited entries, **remove** inherited entries, and add constraints (absence,
complete scopes). The normalized IR keeps, for every field, the layer that
wrote it. That origin drives the inheritance rule in §9 and decides which
events are new in a run.

`remove(entry)` turns an inherited entry into an absence constraint on its
identity. Setup does not create the entry; verification requires that the
previously bound resource no longer exists.

## 6. Values

`SeamValue` is the lossless runtime representation shared by the core and every
adapter (ADR 0002):

- `null`, `boolean`, `string`, finite `number` (safe integers and floats);
- `bigint` for integers beyond the safe range;
- `Decimal`, an exact decimal (canonical string form, no float conversion);
- `Bytes`, a class over `Uint8Array`, compared byte for byte;
- `Instant` (an absolute time, with millisecond precision or better) and
  `LocalDateTime` / `LocalDate` (wall-clock values without a zone);
- JSON objects and arrays of `SeamValue`.

Adapters map driver values to `SeamValue` and back. That mapping is where store
specifics live: MySQL `DATETIME` is a `LocalDateTime`, and a DECIMAL string is
a `Decimal`. Equality is defined once in the core, per value type, and values
of different types are never equal. Special values are class instances, so JSON
data can never be mistaken for them. Snapshots are in-process values. Any
future serialization would need a separate, versioned codec without in-band
tags inside the data.

## 7. Value rules

A rule is defined once (ADR 0003):

```ts
interface Rule<T extends SeamValue = SeamValue> {
  readonly id: string
  readonly valueType: ValueType
  readonly needsWindow?: boolean
  sample(ctx: RuleContext): T
  member(value: SeamValue, ctx: RuleContext): RuleVerdict
}
```

- `RuleContext` carries the **clock** (a fixed reference time for the run, the
  test window for verification) and the **random source** (seedable). It has
  no timezone: local and absolute time are never converted implicitly
  (ADR 0016). A rule never reads `Date.now()` or `Math.random()`.
- Sampling and membership describe the same set. Every built-in rule has a
  property test: `member(sample()) === pass`.
- A rule is accepted for a field only if its `valueType` matches the field's
  value type. Whether a store can _hold_ that type is the adapter's business;
  whether the value _satisfies_ the rule is the core's. No store evaluates
  rules, so "store X silently ignores rule Y" (#28) cannot happen.
- Every rule has a sampler. Whether a manifest can be set up also depends on
  fixture writes and readback for its resources and scopes (§9, ADR 0019).
  `rule.matches(pattern, { sample })` takes the value setup writes and refuses
  a sample that does not match. See [Value rules](docs/rules.md) for the custom
  rule contract and a runnable example.

## 8. Identity, reference and scope

Three independent concepts (ADR 0004):

- **Identity**: _which_ resource an entry is. The resource's `key` fields
  identify each candidate. Declared field expressions constrain the match.
  A key field can be `generated()`: the store assigns it at setup, and
  verification obtains it from a candidate it can bind.
- **Reference**: _which value_ corresponds across resources. Setup copies the
  referenced entry's materialized value; verification checks the equality of
  the two fields (§3, "Relation to established concepts"). References form
  the dependency graph.
- **Scope**: _over which set_ completeness is required. `complete(resource,
  where)` declares that the resources satisfying `where` are exactly the
  entries of that resource type that fall inside it. Scopes are explicit; they
  are not inferred from references. `absent(resource, where)` declares that
  none exist.

### Verification algorithm

Verification is a constraint satisfaction problem over the whole manifest
(ADR 0011):

- each verified entry is a **variable**, and its **domain** is the resources
  of its type that satisfy its reference-free constraints, its pin, the
  reservations, the event gate and its secrets;
- an **assignment** gives every entry a resource from its domain;
- a **solution** is an assignment that satisfies all-different, every
  reference equality (at the reference's leaf, inside structures too),
  completeness, absence and removals.

The verdict is `satisfied` when a solution exists and every identity is
decided, `violated` when no solution exists, and `inconclusive` when the
search budget runs out first. An entry is **bound** to a resource only when
every solution gives it that resource; otherwise it is **ambiguous**.

1. **Plan** (pure). Bind the manifest, validate the `before` snapshot,
   compute expected expressions, pins and reservations. An inherited entry
   that a newer layer updates or removes must be bound in `before`.
2. **Evidence** (I/O). One read per resource type with the union of the
   entries' and scopes' reference-free filters, so the read is a superset of
   every candidate (ADR 0006). An adapter that cannot scan a type rejects a
   manifest that needs an unfiltered read.
3. **Domains** (pure). Each entry's candidates, through an index on its most
   selective scalar literal or reference; every constraint is still checked.
4. **Arc consistency** on the binary reference equalities `e.g = ref(t, f)`:
   a resource is removed from a domain when no resource of the other entry
   matches it. This removes no resource that belongs to a solution.
5. **Search.** Referenced fields with one possible value are fixed. The
   search branches on the values of the others. With those values fixed,
   every resource type is an independent **assignment problem**: a matching
   that covers every entry and every required resource (a resource in a
   complete scope). The branches partition the solutions.
   - Each branch is first checked as a relaxation, with unfixed references
     unconstrained, which only admits more solutions; a failing relaxation
     prunes the branch.
   - The first branch with a solution is the witness.
   - Within a branch, an entry is forced when every valid matching gives it
     the same resource. From one matching, an entry can move exactly when it
     lies on an alternating cycle or on an alternating path from an entry whose
     resource is not required to a free resource; both are found in linear
     time.
   - For each entry the witness binds in a type that some branching value
     reaches, a counterexample is searched: a solution that avoids its
     resource. Finding one makes it ambiguous; exhausting the search binds it.
     Entries of other types are decided by the witness alone.
6. **Budget.** The search is charged by the size of the domains for every
   branch it evaluates. A decision that needs no branching is never charged.
   Running out gives `inconclusive`.

Overlapping scopes need no special case: a resource required by two scopes
is simply required.

**Decision and diagnosis** (ADR 0010 §7):

- The decision is frozen before diagnosis. A violated run binds nothing.
- Diagnosis is independent of the search: references with a single possible
  value are fixed and shown resolved, each entry and scope is judged against
  that, and an entry referencing a failed one fails as `unresolved`.
- Explanation runs afterwards. It may query the stores, but it never changes
  the verdict or the identities.
- Locations are canonical, type-tagged encodings of scalar key values
  (ADR 0010 §5).

An entry without a concrete key filter can be verified by wider discovery
when the adapter supports that read. Partitioned discovery rejects a filter
that lacks its required concrete partition fields (§11).

## 9. Setup and verification semantics

Both evaluate the same IR. Their consistency is a tested property.

**Setup** (in dependency order: an entry after everything it references):

1. Evaluate expressions. Rules are sampled with the run context, references
   resolve through observations that setup materialized, literals stay as they
   are.
2. The adapter materializes the resource and returns the values it generated
   (keys and defaults it reports).
3. The core records **materialized** observations: what was written, and what
   the store returned.

A reference to a value that is not available after its target was materialized
is an error. It is never silently omitted.

4. Setup ends with a **fixture check** that shares the verification kernel
   (ADR 0010 §6):
   - Every entry is pinned to the location setup wrote. Pins never hide extra
     resources from completeness or absence.
   - Setup's own events are the subject.
   - The reference time is setup's own.

   Then the final readback at every written location must equal what setup
   wrote, and the returned snapshot is that readback (ADR 0010 §3). Any of
   the following fails setup with a `SetupError`:
   - a store that kept a different value, or changed it later;
   - existing data inside a complete scope;
   - existing data matching an absence constraint.

   Setup and verification therefore cannot disagree about what a manifest
   means.

**Cleanup** (ADR 0020). `seam.cleanup(fixture)` or `seam.cleanup(error)` uses
the original setup snapshot or `SetupError` on its sandbox. It deletes
only setup-owned insertions that the adapter can prove atomically. It works
in reverse order of the manifest's references and retains an entry when a
dependent write cannot be resolved. Adapters enforce constraints outside
the manifest. The result covers every attempted write, so unsupported
resources and uncertain writes remain visible. Repeating cleanup retries
unresolved operations without repeating successful deletions. There is no
shared transaction across stores.

**Verification**:

- The **new layers** are every layer after the `before` snapshot's manifest,
  up to and including the verified manifest. Without `before`, every layer is
  new.
- A field written by a new layer is checked against its expression.
- **Observed values carry** (ADR 0010 §1, ADR 0013). An inherited field that
  the `before` snapshot observed keeps that value unless a new layer explicitly
  declares a change. This holds for literals, rules (time-dependent ones
  included), custom rules and `generated()` alike. Without an observation, a
  field is checked against its expression; an unobserved value is never
  treated as known. A new layer always wins: a field declared or updated by a
  new layer is evaluated in this run's context.
  - `generated()` means the first value cannot be predicted. It does not mean
    the value may change freely afterwards. A column the store updates by
    itself (`updated_at`) changes only where the manifest declares it again,
    for example `update(order, { status: "paid", updated_at: expr.generated() })`.
- **References are live relations** (ADR 0010 §1). A field holding a
  reference is always checked against the referenced value in this run, never
  against a carried literal.
  - In an inherited structure, only the reference leaves are re-evaluated;
    their siblings keep the values the `before` snapshot observed.
- A located persistent entry keeps its identity (ADR 0010 §2). When it is
  verified again, only the location the `before` snapshot observed can satisfy it.
  A look-alike the application inserted never passes as an update.
- **Every persistent entry is verified on every run** (ADR 0012). There is no
  delta depth. An event is verified only by the run whose new layers add or
  change it. An inherited event is carried unchanged, with its original
  observation and run, and its location is reserved so that no new entry can
  claim it.

**Removals.** A removal newer than the `before` snapshot is checked at the
location that snapshot observed. When no `before` snapshot located the entry, the
removal cannot be checked, and verification refuses it instead of passing.

**The `before` snapshot.** `verify(manifest, { before })` accepts a snapshot
only if all of the following hold:

- it is a snapshot this process returned (a hand-made copy is refused), of a
  satisfied run;
- it was observed in the same sandbox;
- its manifest is the verified manifest itself or one of its ancestors, matched
  by the manifests' unique ids, never by name.

A sibling's snapshot is rejected: it may hold observations of a contract the
verified manifest does not inherit. When the snapshot's manifest is an ancestor
further up than the parent, the intermediate layers are new layers; their
events are verified in this run.

## 10. Observations and snapshots

A snapshot is the only thing that crosses from one run to the next (ADR 0005):

```ts
interface Snapshot {
  runId: string
  verdict: "satisfied" | "violated" | "inconclusive"
  manifest: string // the manifest's name, for people
  manifestId: string // the manifest's unique id, used to check `before`
  sandbox: string // the sandbox the run observed
  entries: Record<EntryKey, EntryObservation> // empty unless satisfied
}
type EntryObservation =
  | {
      identity: "bound"
      run: string // the run that observed it (earlier for carried entries)
      location: Location
      fields: Record<
        Field,
        { value: SeamValue; provenance: "materialized" | "observed" | "carried" }
      >
    }
  | { identity: "ambiguous"; run: string; fields: Record<Field, undefined> } // always empty
```

- Only a satisfied run's snapshot holds entries. A violated or inconclusive
  run returns its snapshot for diagnosis, with no entries, and it is never
  accepted as `before`.
- An ambiguous entry carries no location and no values: an unknown value is
  the absence of an observation, distinct from a literal `null`.
- Setup's snapshot binds every entry at the location setup wrote, with
  provenance `materialized`; later runs recognise setup-created events by it.
  When setup fails after a write attempt, `SetupError.materialized` describes
  the observed writes for diagnosis. Cleanup takes the original error and
  uses its private ownership receipt. Only a satisfied snapshot serves as
  `before`.
- A carried event keeps its earlier observation and `run`. The run's report
  lists it as carried.
- An entry bound in a later run is not bound retroactively: only an identity
  bound in the `before` snapshot is a pin.
- Snapshots are immutable values. Secret fields never become observations,
  whatever a store returns.
- `snapshot.get(entry, field)` reads a typed observation through the exact
  declaration handle. It distinguishes observed values (including `null`),
  unobserved fields, ambiguous identity, absent entries and secret fields.
- `VerifyResult.coverage` (ADR 0015) states what a run checked: identities
  common to every solution, pins, how each field was checked, scopes,
  removals and the resource types read. It is derived from the decision, holds
  no values, and never changes the verdict. Run-local mutable state lives in the run
  context and never in the definition.

## 11. Adapter protocol

The core talks to stores only through this protocol (ADR 0006):

```ts
interface StoreAdapter {
  readonly resources: Readonly<Record<string, ResourceSpec>>
  target(): Promise<StoreTarget>
  materialize(
    resource: string,
    values: StoreRecord,
    recordOwnership?: (token: object) => void,
  ): Promise<StoreRecord>
  discover(resource: string, filters: readonly Filter[]): Promise<StoreRecord[]>
  checkSecret?(
    resource: string,
    location: StoreRecord,
    field: string,
    value: SeamValue,
  ): Promise<boolean>
  cleanup?(resource: string, token: object): Promise<OwnedCleanupOutcome>
}
```

- **Resource kinds.** `persistent` (the default) describes state read as it
  exists now, including browser storage and registered client state.
  `event` applies the window and fixture-evidence gate below. The capabilities
  describe what each resource can do independently of its kind.
- **Events** (`kind: "event"`, with an `occurredAt` field). Verification
  considers an event for entry matching, completeness and absence only if
  both conditions hold:
  - it occurred inside the run's window, at the store's precision;
  - the event is not present in setup's ledger for that registration.
    Setup-created events are excluded through the
    `before` snapshot's materialized entries, and through the sandbox's
    record of what its setups created. When setup attempts an event write
    whose location is unknown, verification of that event type is refused in
    that sandbox. The ledger is sandbox-local, so a fresh sandbox over the
    same inbox has no record of earlier writes. A sandbox rejects overlapping
    physical storage claims (ADR 0027). Use one registration per physical
    event source, including when separate endpoints route to the same inbox.

  An inherited event happened in an earlier run, so it is carried and
  never verified again. An inherited event that no `before` snapshot
  located is refused. Verifying events always needs a window.
  Events cannot be removed, and an inherited event cannot be updated in a
  newer layer. `occurredAt` must be an instant field, and an event record
  without an instant there is refused, never dropped: otherwise the window
  gate would silently exclude it. Queues and pub/sub fit the same model: a
  message with a publish time, verified inside the window.

- **Secret fields** (`secrets`) are fields a store accepts but never
  returns, such as passwords.
  - Setup writes them.
  - Verification asks the adapter (`checkSecret`). Firebase Auth answers by
    signing in.
  - They never appear in observations.
  - A secret cannot supply a key or a reference. Both would turn it into observable data.
  - Only a literal can be written to one.
  - A store that declares one without `checkSecret` is refused when the manifest
    is bound.
- **Capabilities** (ADR 0019) are declared per resource. `setup` allows a
  fixture write. `discover` declares exhaustive reads of the whole resource,
  reads within a named key partition, or unavailable discovery. The same
  exhaustive contract underlies identity, completeness and absence. Setup
  checks support before writing, and verification checks each discovery request.
  Observation-only resources set `setup: false` and still support discovery.
  Normal fixture setup requires readback, so disabling discovery does not turn
  a resource into a supported setup-only input.
- **Cleanup** (ADR 0020). `capabilities.cleanup: true` authorizes calls to an
  implemented `cleanup` method for a persistent resource. The adapter reports
  ownership when it creates the insertion and uses that token for an atomic,
  conditional deletion. A key or record supplied by discovery is insufficient.
- **Values in, values out.** Adapters receive `SeamValue`s and return
  `SeamValue`s. Pushed-down predicates are plain equalities on concrete values;
  everything else (rules, references, scopes) is evaluated by the core.
- **Relational stores** share one SQL adapter. Dialects (MySQL, PostgreSQL, SQLite)
  supply quoting, placeholders, generated-key retrieval (`insertId` vs
  `RETURNING`) and type mapping. Schema metadata must match the actual
  dialect and column types. Drizzle, the Prisma generator and SQL introspection
  supply metadata for the dialects they support.

## 12. Instances and run contexts

There are no global registries (ADR 0006):

```ts
const sandbox = createSandbox({
  name: "staging",
  stores: { db: sqlStore({ dialect, tables }), mail: mailpitStore({ … }) },
})
const seam = createSeam({ sandbox, clock, random }) // clock and random are optional
// or, for a private sandbox: createSeam({ stores: { … } })
const fixture = await seam.setup(manifests.draft)
const result = await seam.verify(manifests.submitted, { before: fixture, window })
```

Each run gets its own observations, failures and reference time. What an
instance is given is not copied: two instances given the same adapter object
share its state, and two given the same random source share its sequence.
Pass separate adapters and random sources when instances must be independent.

An instance belongs to a **sandbox**, created with `createSandbox({ name, stores })`.

- **It owns the stores.** Every instance on it sees the same names and adapters,
  and one adapter under two names is refused.
- Its name and unique id are recorded in every snapshot. `before` snapshots
  are matched by the id, so two sandboxes with one name are different.
- It holds the ledger of events that setups created, including writes whose
  outcome is unknown (ADR 0010 §4).
- Instances that work against the same stores share the sandbox object.
- Runs on one sandbox are serialized across those instances. Use separate
  sandboxes to run in parallel.
- By default every instance has its own sandbox.
- **Connection guard** (ADR 0017). Before its first read or write, every
  setup and verification checks each store's target, as the adapter reports
  it, against the sandbox's `targets` patterns.
  - The default allows only namespaces named as test ones (`seam_test`).
  - A loopback host proves nothing, since proxies and tunnels make
    production answer there.
  - A target without names needs an explicit pattern.
  - The guard does not replace separate credentials.

## 13. Type safety

- Resource handles carry field types and generated fields independently of a
  running instance (ADR 0018). Entry handles carry their resource's type, so
  field names and reference value types can be checked across stores.
- Field inputs are shallow. Structures with expressions inside go through
  explicit `expr.object` / `expr.array`, typed per member. Binding also checks
  nested expressions and refuses `generated()` inside structures or scopes.
- Stores without static types validate at run time with the same resource
  specs.
- Define and run a manifest with the same loaded copy of Core. Core checks
  that it issued the manifest before interpreting expressions; an expression
  from another module copy does not become ordinary JSON.
- Type-checking cost is a design constraint (ADR 0007). The legacy builder's
  deep conditional types ran the checker out of memory on small changes. CI
  measures type-check time and checks instantiation and memory limits for the
  core and a synthetic large Drizzle schema.

## 14. Failures

A failure is structured: `{ path, kind, message }`. The kinds are:

- `cell_mismatch`: a field holds a value outside its expression;
- `missing`: no resource satisfies an entry;
- `unexpected`: a resource in a complete scope that no entry accounts for, a
  resource matching an absence constraint, or a removed resource that still
  exists;
- `identity_conflict`: entries that cannot each have their own resource;
- `unresolved`: a reference to a failed entry, or to a value no observation
  holds;
- `inconclusive`: the search budget ran out.

Failures are diagnosis: the verdict is decided first, and an explanation
never changes it. A configuration error (a missing test window, an
unsupported rule for a field, a missing capability, an adapter returning an
event without an instant) is thrown instead, never reported as a passing or
failing verification.

Use `seam.assert(manifest, options)` for an ordinary test. It delegates to
`verify` once and returns its successful snapshot for use as `before`.
Both violated and inconclusive runs throw `VerificationError`, with the
manifest name, verdict and structured failures. The exception contains
declared paths and messages that omit expected and stored values. Keep
credentials out of manifest names and paths. Adapter and configuration
errors propagate from verification. Use `verify` when you need to inspect
`VerifyResult` directly, including detailed diagnostics for non-secret fields.

## 15. Packages

Packages are split by dependency (ADR 0008). `@withseam/core` has no runtime
dependencies. The [package list](README.md#packages) covers the current store
and schema adapters, and the [package guide](docs/packages.md) covers the
local ESM tarballs and install-time dependencies.

## 16. Testing strategy

- **Properties first.** The conformance kit encodes the guarantees of §3 as
  generator-driven tests that run against the memory store and every adapter:
  - round trip
  - mutation detection
  - completeness, missing and extra resources
  - injectivity
  - no guessing
  - observation integrity
  - order independence
  - run isolation
  - unsupported capabilities are rejected
- **Legacy regression ledger.** Every bug found in drizzle-seam (#7, #20–#29,
  plus those found while fixing them) has a reproduction on
  `legacy/drizzle-seam`. Each is re-expressed as a property or a case in Seam's
  suite. The ledger issue tracks them until each one is covered.
- **Integration suites never skip in CI.** CI runs with
  `SEAM_REQUIRE_INTEGRATION=1`, so an unreachable database or emulator fails
  the job.

## 17. Open questions

- Explicit complete scopes are verbose for the common "children of a parent"
  case. A `children(parent, via)` shorthand may be worth adding once the
  explicit form is proven.
- New event sources, such as request journals, need their own evidence and
  correlation guarantees (#51). Mailpit uses the event gate in §11.
- Sharing snapshots across processes would require an explicit persistence
  and provenance design. Current snapshots are process-local. CLI captures
  (ADR 0033) are persisted, but they are not snapshots and do not answer this
  question.
