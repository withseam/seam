# ADR 0009 — The declaration is a Manifest; state means real state

Status: accepted. Supersedes the naming used in ADRs 0001–0008.

## Context

The vocabulary in DESIGN.md §2 separates the **state contract** (what must hold at a seam) and its declaration, the **state manifest**, from real state: what the stores hold, a fixture, an observation.

The API introduced in #73 named the declaration `State` (`defineState`, `StateBuilder`). Snapshots recorded the declaration as `state` and `stateId`. This conflated the declaration with the state it declares. That distinction is central to Seam, because a manifest is not state.

## Decision

- **API names:**
  - The declaration is a `Manifest`.
  - `defineManifest(name, build)` creates a root manifest, and `manifest.extend(name, build)` creates a child manifest.
  - The callback receives a `ManifestBuilder`.
- **Snapshots** record the manifest they were produced for as `manifest` (its name) and `manifestId` (its unique id). Preconditions are matched by `manifestId`.
- **"State" keeps its meaning:** real state, as in "the state at a seam", "state contract", "the stores hold the state the manifest declares".
- **No compatibility:** there are no aliases and no deprecated names.
- **Instances unchanged:** `createSeam` instances stay independent of manifests, so one manifest can be used with any instance.

ADRs 0001–0008 are not edited (AGENTS.md). Where they say `State`, `defineState`, `StateBuilder`, `state` or `stateId` for the declaration, read `Manifest`, `defineManifest`, `ManifestBuilder`, `manifest` and `manifestId`.

## Consequences

- The names in code, documentation and failure messages match the vocabulary.
- The declaration, the fixture and the snapshot are named apart.
