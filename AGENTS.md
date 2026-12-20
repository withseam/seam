# Agent guide

Instructions for coding agents (and humans) working in this repository.

## Direction

- This repository is **Seam**, an ORM-independent state contract engine for
  testing. It was formerly `drizzle-seam`.
- **There is no backward compatibility.** Do not keep, wrap, shim or deprecate
  drizzle-seam APIs, data formats, registries or behavior. Do not make internals
  more complex to avoid an API change. Change the API instead.
- The legacy implementation is frozen on `legacy/drizzle-seam`
  (`2c93f0c637f1747c4ce5a97730db5e9e0e8812dd`). Read it for lessons and
  regression cases; never update it, and never port its fixes mechanically.
  Re-derive behavior from DESIGN.md.
- What must be preserved is the set of **properties** in DESIGN.md §3, not any
  existing code.
- Seam is a state contract engine for the states an application consists of,
  not only databases, and it reuses the application's existing models. Reuse
  structure, never expectations: the implementation and observed data are
  never adopted as expected values unconditionally (DESIGN.md §1). Reuse existing code only when it fits the new design.
- Seam's core value: declare the expected state once and use the same contract
  for fixture setup and verification, in ordinary E2E and API integration
  tests. That covers state across stores, generated values and references,
  typed manifests from existing models, splitting long business flows,
  detecting unintended changes and clear diagnostics.
- The authoring workflow is **Capture. Declare. Resume.** (ADR 0032).
 Capture is a one-shot CLI over the same store configuration as tests,
 outside Core. Skills and agents use the CLI; they do not replace it with
 their own scripts. A capture is never an expectation or a Snapshot.
- Users choose their test methods. Properties that help property-based or
  model-based testing are kept, but they are not product requirements. There
  is no API for a particular test method (no actions, transitions,
  state-transition DSL, scenario runner or trace generator), and the ordinary
  E2E API is never made more complex for another method's sake.
- Record design decisions as ADRs in `docs/adr/`. Do not edit an accepted ADR;
  supersede it.

## Priorities when choosing between designs

1. Verification soundness
2. Consistency between setup and verification
3. Simplicity
4. Type safety
5. Extensibility
6. Developer experience
7. Performance

Backward compatibility is not a criterion. Prefer rejecting an unsafe case
explicitly over supporting it with a complex special case. Avoid speculative
abstractions and extension points nobody uses yet.

## Tests

- Tests that encode a Seam property (DESIGN.md §3, the conformance kit, the
  legacy regression ledger) must be kept. Never weaken an assertion to make a
  test pass.
- Tests that only pin a legacy API or format may be rewritten or deleted.
- Every bug fix comes with a test that fails without the fix.
- Integration suites must not skip silently in CI (`SEAM_REQUIRE_INTEGRATION=1`).

## Releases

- Automatic publishing is stopped until Seam's release pipeline exists.
- Never publish or deprecate `drizzle-seam` on npm, and never delete its
  versions or the `v0.1.x` tags.
- Seam's packages and tags must use a version line that cannot be confused
  with drizzle-seam's.

## Tooling

- Use `vp` for package scripts (`vp run test`, `vp run typecheck`); do not call
  `pnpm` directly. `vp fmt` needs `-c .oxfmtrc.json`.
- PR titles use Conventional Commits (`feat(sql): …`, `fix: …`, `feat!: …`).
 Squash merges keep the title, and Release Please builds the version and
 changelog from it.
- Code review: CodeRabbit. Address soundness and precision findings. Findings
  that only argue for compatibility with drizzle-seam can be declined.
- When CodeRabbit is unavailable, an independent review replaces it: CI
  passes; an agent other than the implementer independently reviews the diff,
  the related code, DESIGN.md, the ADRs, this file and the tests, without
  assuming the implementer's design is correct; it looks first for false
  verification successes, setup/verification mismatches, weakened guarantees,
  unneeded API or abstraction, simpler designs and type/runtime disagreement;
  significant findings are resolved (fixed, or declined with a recorded
  reason) and the diff is re-reviewed after fixes change it; the review and
  the remaining limitations are recorded on the pull request. Required checks
  and branch protection are never disabled or bypassed.
