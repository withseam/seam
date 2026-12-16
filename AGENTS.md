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
- Seam's product is the state contract for ordinary E2E and API tests:
  - declare the expected state once, and use it for both setup and verification;
  - across databases and stores, with generated values and references resolved, and with typed manifests from existing schemas.

  Users choose their own test methods. Properties useful to property-based or model-based testing are kept. There is no API for one test method (no actions, transitions, scenario runners or trace generators), and the ordinary E2E API is never made more complex for another method's sake.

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
- Code review: CodeRabbit. Address soundness and precision findings. Findings
  that only argue for compatibility with drizzle-seam can be declined.
- When CodeRabbit is unavailable, an independent review replaces it. All of the following are required:
  - CI passes.
  - An agent other than the implementer reviews the actual diff, the related code, DESIGN.md, the ADRs, this file and the tests. It does not assume the implementer's design is correct.
  - The review looks first for false verification successes, setup/verification mismatches, weakened guarantees, unneeded API or abstraction, simpler designs, and type/runtime disagreement.
  - Significant findings are fixed, and the changed diff is re-reviewed.
  - The review, its outcome and the remaining limitations are recorded on the pull request.
  - Required checks and branch protection are never disabled to merge.
