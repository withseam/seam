# Seam

> A state contract engine for testing.
> Stitch independent test scenarios together with verifiable state contracts.

**Formerly drizzle-seam.** Seam is an ORM-independent state contract engine
for testing. It is being redesigned from first principles; there is no
backward compatibility with drizzle-seam.

- The drizzle-seam implementation is frozen on the
  [`legacy/drizzle-seam`](https://github.com/yoshinoriishii/seam/tree/legacy/drizzle-seam)
  branch. The `drizzle-seam` npm package (0.1.x) stays published but receives
  no new versions.
- Seam has not been released yet. The architecture is in [DESIGN.md](./DESIGN.md),
  the decisions behind it in [docs/adr](./docs/adr), and the roadmap in
  [#19](https://github.com/yoshinoriishii/seam/issues/19).

## Packages

The packages are not published yet.

| Package        | What it is                                                                                                                                                         |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `seam-core`    | States, values, rules, identity, observations, setup and verification; a memory store; the adapter conformance kit (`seam-core/testkit`). No runtime dependencies. |
| `seam-sql`     | One relational store adapter, with MySQL (`seam-sql/mysql`) and PostgreSQL (`seam-sql/postgres`) dialects and schema introspection.                                |
| `seam-drizzle` | Builds the relational schema from Drizzle table definitions, for either engine.                                                                                    |

Adapters for GCS, MailPit, Firestore and Firebase Auth are being rebuilt on the
new adapter protocol ([#69](https://github.com/yoshinoriishii/seam/issues/69)).

## What Seam does

A **seam** is the boundary between two test scenarios. The state at that
boundary is declared once, as a **state manifest**, and the same declaration
is used in two directions:

- **setup** materializes it as a **fixture**, so a scenario can start at the
  boundary without replaying earlier steps;
- **verification** checks that a real application run (UI or API) produced
  it, and records the values the run generated (IDs, tokens) as
  **observations** that later scenarios can reference, across stores.

Because the fixture a later scenario starts from comes from the same contract
an earlier scenario verified, the contract cannot silently drift from what the
application really writes. A fixture satisfies that contract, but it is not
necessarily a state the application itself would produce. A rule can accept
values the application never writes, and setup picks one of them
([DESIGN.md](./DESIGN.md) §3).

Seam is not an ORM, a test runner or an environment provisioner. It works next
to Testcontainers, Playwright, Vitest, ORMs, emulators and mock servers, and its
core depends on none of them.

## License

MIT
