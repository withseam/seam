# ADR 0010 — Live references, stable identity, exact fixtures, sandbox provenance, canonical locations

Status: accepted. Refines ADRs 0004 and 0005.

## Context

The architecture review of #79, against `802298b`, found five places where the engine's behaviour fell short of the state contract. Each needs a semantic decision, not a patch. The correctness criterion is the contract (DESIGN.md §3), not the legacy engine.

## Decisions

### 1. References are live relations

`ref(entry, field)` always means "equals the value the referenced entry has in the state being verified". It is a constraint, not a value captured at a boundary.

- An inherited field that holds a reference is checked against its expression, resolved through this run's bindings or carried observations. It is never replaced by a carried literal. Carried literals stand in only for fields whose expression is not a reference.
- **Delta dirtiness propagates.** An entry is re-verified when a new layer touches it, and also when any reference it holds, transitively, points at a field that a new layer changed.
- **Skipped entries are read again when referenced.** Under delta depth, an entry can reference a persistent entry that is skipped. Its value is then read again at the location the precondition observed. The reference compares against the **current** value, never the carried one. A resource that no longer exists makes the reference unresolved. Without this, delta could pass a new child against a parent value the application has since changed, while full depth fails it.
- **Only reference leaves follow their source.** In an inherited structure such as `{ code: ref(...), nonce: rule.oneOf(...) }`, only the reference leaves are re-evaluated. Every other leaf keeps the value the precondition observed. A change in a reference must not reopen its siblings: the contract did not declare a change to them.
- **Propagation is per entry, not per field.** Changing any field of an entry re-verifies every entry that references any of its fields. For example, changing `post.status` re-verifies tags that reference only `post.id`. This verifies more than strictly necessary, never less, so it is sound. Field-level propagation would be an optimization, deferred until it is needed.
- **Events are the exception.** An event is history: it was verified in the run that observed it, with the relations of that run. Propagation does not reach events, and an inherited event stays carried.
- Capturing a historical value, if ever needed, will be a distinct operation. It is not supported now.

### 2. A located persistent entry keeps its identity

Once a run has located a persistent entry, later runs that re-verify it must find it **at the same location**. This holds whether or not the manifest declares its key fields. An update is verified as an update of that resource. A look-alike that the application inserted never satisfies it.

- Replacing an entry's resource (deleting it and creating another) is not expressible today. A manifest that needs it uses `remove` plus a new entry.
- Events are not re-verified (ADR 0005, DESIGN.md §11), so this applies to persistent resources.

### 3. A fixture is exactly what setup constructed, read back

Setup's result describes the state it constructed, as read back after all writes:

- the final readback at every written location must equal what setup wrote, for every written field;
- the returned snapshot is that readback, not the earlier materialize responses.

A store or trigger that changes a written value afterwards fails setup, even when the new value still satisfies the declaration.

### 4. Event provenance belongs to the sandbox, not the instance

A **sandbox** is an explicit object, created with `createSandbox({ name, stores })`.

- **It owns the store registration.** Every instance on the sandbox uses the same store names and the same adapters, because instances get the stores from the sandbox, not from their own options (`createSeam({ sandbox })`).
  - Event provenance and taints are keyed by those sandbox-wide names, so they cannot disagree between instances.
  - One adapter registered under two names is refused.
- It holds the ledger of events that setups created in it, plus the event types with unaccounted writes.
- **Identity.** Sandboxes are identified by object; snapshots record the sandbox's unique id. Two sandboxes with one name are different, and a precondition from the other one is refused.
- **What remains undetectable:** two different adapter objects over one physical store, in two sandboxes. Point one store at one sandbox.
- **Runs on one sandbox are serialized** across every instance that shares it, so a setup can never create events while a verification is reading them. Use separate sandboxes to run in parallel.
- An event write is pending from before `materialize` until its location is recorded. Any failure in between taints the event type in the sandbox, and verification of that type is refused from then on.
- Snapshots from other processes carry their own materialized events. Beyond that, events are excluded only by the window. DESIGN.md §3 lists cross-process provenance as a non-guarantee.

### 5. Locations are canonical

- **Key fields are scalars:** string, number, bigint, boolean, Decimal, Bytes, Instant, LocalDateTime or LocalDate. A missing or null key field, or a structured key value, is an error at the adapter boundary.
- **Location ids** use a canonical, type-tagged encoding consistent with `valueEquals`. Fields are sorted, and kinds and values are framed unambiguously. Display formatting is used only in messages.
- **Duplicates:** two records with the same location and different contents are an error. Identical duplicates are merged.

### 6. Fixture checks and application evidence are different purposes

Verification takes an explicit internal purpose, and they share the decision kernel:

- **`fixture`**: setup's check. Entries are pinned to the locations setup wrote, setup's own events are the subject, removals mean "not constructed", and the reference time is setup's.
- **`application`**: ordinary verification. There is a precondition and a window, setup-created events are excluded, and removals are transitions checked at prior locations.

Pins restrict which resource may satisfy an entry. They never hide extra resources from completeness or absence. No public option lets application verification admit artificial evidence.

### 7. Diagnosis never changes a decision

- The decision is frozen before diagnosis runs. It contains the verdict, structured failures, bindings and outcomes.
- A component with no valid assignment produces **no bindings**; relaxed matchings are never published.
- Diagnosis may query and explain, but it cannot change `passed`, outcomes or bindings. A failing diagnostic query does not hide the verdict.

## Consequences

- Some runs that passed before now fail: inherited references, look-alike updates, changed fixtures and shared sandboxes. These are the intended corrections.
- Snapshot outcomes in failing components can change, because no bindings come from invalid components.
- `createSeam({ sandbox })` takes a sandbox that owns the stores. `createSeam({ stores })` is shorthand for a private sandbox.
