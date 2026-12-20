# Architecture Decision Records

Each ADR records one decision: its context, the decision, and its consequences.
ADRs are not edited after acceptance; a later ADR supersedes an earlier one.

| ADR                                            | Decision                                                                                       |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| [0001](0001-expressions-are-not-data.md)       | Manifests are an IR of typed expressions; data is never reinterpreted                          |
| [0002](0002-lossless-values.md)                | One lossless runtime value model, owned by the core                                            |
| [0003](0003-rules-defined-once.md)             | A value rule is defined once: sampling, membership, type, context                              |
| [0004](0004-identity-reference-scope.md)       | Identity, reference and scope are separate; identity is matched globally                       |
| [0005](0005-observation-snapshots.md)          | Observations are provenance-tagged snapshots, separate from manifests                          |
| [0006](0006-adapter-protocol-and-instances.md) | Adapters do I/O and normalization only; instances replace registries                           |
| [0007](0007-type-checking-cost.md)             | Type-checking cost is a design constraint                                                      |
| [0008](0008-repository-and-packages.md)        | Rename to Seam, no backward compatibility, packages split by dependency                        |
| [0009](0009-manifest-naming.md)                | The declaration is a Manifest; state means real state                                          |
| [0010](0010-verification-semantics.md)         | Live references, stable identity, exact fixtures, sandbox provenance, canonical locations      |
| [0011](0011-whole-manifest-verification.md)    | Verify the manifest as a whole                                                                 |
| [0012](0012-no-delta-verification.md)          | Every persistent entry is verified on every run (no delta)                                     |
| [0013](0013-carried-observations.md)           | Inherited observations carry until a change is declared                                        |
| [0014](0014-terminology.md)                    | Standard concepts in the design docs; `before` replaces the `precondition` option              |
| [0015](0015-verification-coverage.md)          | Verification coverage: what a run checked, from the decision, without values                   |
| [0016](0016-time-without-implicit-zones.md)    | Time without implicit zones (supersedes the timezone in ADR 0003)                              |
| [0017](0017-connection-guard.md)               | Connection guard: adapters report their targets, the sandbox allows test names only by default |
| [0018](0018-typed-manifests.md)                | Typed manifests through resource and entry handles                                             |
| [0019](0019-resource-capabilities.md)          | Declare fixture and discovery support per resource                                             |
| [0020](0020-setup-owned-cleanup.md)            | Explicit cleanup with proof of setup ownership                                                 |
| [0021](0021-sqlite-dialect.md)                 | SQLite through the SQL adapter with lossless storage reads and exact fixture readback           |
| [0022](0022-prisma-schema-generator.md)        | Prisma ORM 7 generator for typed relational schemas                                             |
| [0024](0024-s3-object-evidence.md)             | S3 object reads use buckets and conditional requests                                           |
| [0025](0025-playwright-browser-state.md)      | Scope browser state by Chromium context, page, origin and key prefix                           |
| [0026](0026-app-runtime-bridge.md)            | App-owned runtime state through a browser test entry point                                     |
| [0027](0027-reject-overlapping-store-registrations.md) | Reject overlapping physical resource registrations before fixture writes and discovery |
| [0028](0028-bind-drizzle-schema-once.md)       | Derive typed handles and named SQL bindings from one Drizzle schema module                      |
| [0029](0029-lockstep-scoped-packages.md)     | Scoped public release artifacts with one version and a private workspace                         |
| [0030](0030-stable-releases-on-latest.md)    | Release 0.2.0 on `latest`; the version decides the dist-tag (supersedes the beta-only tag in 0029) |
| [0031](0031-release-please.md)               | Release Please versions releases from Conventional Commits PR titles and starts the Release run |
| [0032](0032-exact-reference-text.md) | Build exact text from live field references |
| [0033](0033-capture-cli-first.md)            | Capture is a one-shot CLI over the shared store configuration; Skills use it                     |
