# ADR 0029 — Publish a scoped, lockstep package set

Status: proposed (#70). Updates the package naming and release boundary in
ADR 0008.

## Decision

Use the `withseam/seam` repository and ten public `@withseam` packages.
Start with `0.2.0-beta.0` on the `beta` dist-tag. Keep one version across
the set and use a single `seam-v<version>` source tag. Keep `seam-prisma`
as the Prisma generator binary name.

Build from the private workspace using the existing packer and a release
allowlist. Workspace references become exact versions, including adapter
peers on Core. A shared Core copy matters because expression and value
classes and process-local observations have module identity.

Use one build and review artifact containing archive digests and the
source commit. A dry-run workflow audits the same archives using isolated
npm projects. Any publishing workflow and account setup require separate
approval. See the [release runbook](../releasing.md).

## Alternatives

Changesets can coordinate fixed releases but introduces changeset files
and release tooling before the project needs independent package changes.
Release Please manifest mode provides a release PR and changelog lifecycle
but adds automation that would need controls for prerelease state, tagging,
and publishing. The packer, one version, and the GitHub review lifecycle
cover the initial beta. Reconsider automation when the cost of coordinating
releases justifies it.
