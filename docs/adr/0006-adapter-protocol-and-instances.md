# ADR 0006 — Adapters do I/O and normalization only; instances replace registries

Status: accepted

## Context

Legacy verification called MySQL functions directly. Only the DB store could publish observations. Each store compared values its own way. Registries for databases, stores and metadata caches were global.

## Decision

- **Protocol.** A store adapter declares resource types (fields, value types, keys, generated fields), resource kinds (`persistent`, `event`, `mock`, `runtime`) and capabilities, and implements `materialize`, `discover`, `events` and `cleanup` as supported. It receives and returns `SeamValue`s. Pushed-down predicates are concrete equalities only.
- **Core responsibilities.** The core evaluates everything else and publishes observations for every store.
- **Events.** Event resources are verified within the run window and never satisfied by resources that setup created.
- **Relational stores.** One SQL adapter with dialects (MySQL, PostgreSQL). Schema adapters (Drizzle, DB metadata) combine with any dialect.
- **Instances.** `createSeam({ stores, clock, random })` creates an instance. Each run has its own context. Nothing is global.

## Consequences

- Cross-store references work in every direction.
- New stores cannot weaken comparison semantics.
- Parallel workers and sandboxes are isolated.
- Adapter authors implement value mapping and discovery, verified by the conformance kit.
