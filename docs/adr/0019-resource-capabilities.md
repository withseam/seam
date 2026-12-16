# ADR 0019 — Declare fixture and discovery support per resource

Status: accepted (#45). Refines the capability model proposed in ADR 0006.

## Context

Core uses exhaustive reads for candidate matching, absence and completeness.
A store can serve some reads without enumerating an entire resource type.
For example, GCS lists objects within one bucket. A fixture with an unsupported
scope could previously start writing before its read failed.

## Decision

Each `ResourceSpec` declares `capabilities.setup` and `capabilities.discover`.
Discovery can cover the whole resource (`"all"`), require concrete equalities
for named key fields (`{ partition: ["bucket"] }`), or be unsupported
(`false`). Each filter in the union must meet those conditions. A pinned
entry's key supplies its partition. An independent scope supplies its own
filter. Setup checks that it can write and read every entry and validate each
scope's discovery filter before its first write. Verification checks the
actual filters before calling the adapter.

Absence, completeness and identity use the same discovery contract: an
adapter returns all possible matches or throws. Keys, generated fields, time
precision, event windows and secrets stay in the resource description.
References and observations are Core semantics over values the adapter can
faithfully write and read. Cleanup needs a separate ownership contract (#13).

## Consequences

- GCS needs a concrete bucket in every independent discovery filter. A scope
  without one is refused before setup writes.
- Bounded services such as Mailpit and Firebase Auth can declare whole-resource
  discovery and still fail explicitly when their service cannot provide a
  complete read.
- Core never infers absence from an adapter error or unavailable operation.
