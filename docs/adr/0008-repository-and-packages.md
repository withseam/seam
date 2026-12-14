# ADR 0008 — Rename to Seam, no backward compatibility, packages split by dependency

Status: accepted

## Context

drizzle-seam had no external users that needed compatibility. Generalizing it while keeping its API would have carried its design flaws forward.

## Decision

**Repository**

- The repository is renamed to `seam`. The old URL redirects, and the old name is never reused.
- The legacy implementation is frozen on `legacy/drizzle-seam` (`2c93f0c637f1747c4ce5a97730db5e9e0e8812dd`).
- drizzle-seam releases are stopped: no 0.2.0, the release workflow is removed, and existing versions and tags are kept.

**Compatibility**

- No compatibility layer of any kind: no shims, deprecated APIs, wrappers or old data formats.

**Packages** (unscoped `seam-*`, all names free on npm at the time of writing):

- `seam-core`, with the memory store and testkit
- `seam-sql`, with the MySQL and PostgreSQL dialects
- `seam-drizzle`
- store adapter packages
- packages are split only where dependencies differ

## Consequences

- The first Seam release has a new version line and new tags, which cannot be confused with drizzle-seam's.
- npm Trusted Publishing must be registered for the new packages and the new workflow name.
