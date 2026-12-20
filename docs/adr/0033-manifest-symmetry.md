# ADR 0033 — Preserve manifest reuse across scenario boundaries

Status: proposed. Applies to design reviews. No runtime change.
Related to [ADR 0019](0019-resource-capabilities.md), [#93](https://github.com/withseam/seam/issues/93)
and [#173](https://github.com/withseam/seam/issues/173).

## Context

A test submits an application and verifies `submitted`. Another test starts
at `submitted` and approves it. If the second test needs a separately authored
fixture, both definitions must change whenever that state changes. Inheriting
a single observation-only entry can break reuse in every later manifest
that retains it.

## Proposed decision

**When the target supports the required operations and the author supplies
the inputs needed to construct the state, the same manifest must serve as
both the expected result and the starting fixture.**

For a new Core expression or relationship, specify how setup constructs a
member of the declared set and how verification checks membership. Both
directions use the same constraints. Do not require a second description
of the expected state, an ID from a previous sandbox or a hidden repair.
A missing planner implementation does not by itself establish an adapter
limitation. A proposal to ship a verification-only Core feature needs an
explicit ADR justifying the exception, alternatives and impact on descendants.

This is a feature acceptance rule. A passing verification makes no promise
that setup will succeed. Setup may generate different IDs or sample different
members. Successful setup must check the constructed state against the
contract with the identities it wrote. Preserve event provenance, ambiguous
identities, explicit scopes and the guarantees in [DESIGN §3](../../DESIGN.md#3-guarantees-and-non-guarantees).

## Distinguish three limits

- **The target cannot restore a resource.** Keep explicit capabilities.
  A read-only runtime projection is useful evidence. Never silently skip
  its entry during setup. If observation alone is sufficient at the end
  of a flow, check it in a separate extension of the reusable boundary.
  If the successor relies on it, provide a real restore path or document
  that the successor requires the preceding flow.
- **The author supplied a partial expectation.** A SQL assertion may omit a
  required insert column. Preserve that assertion. For reuse, supply the
  missing input in the shared declaration, using a rule with a suitable
  sample if the field varies. Never infer business defaults.
- **The implementation lacks a construction plan.** For reciprocal generated
  keys, simultaneous equality checks do not decide which temporary writes
  are safe. Keep the current cycle refusal pending a joint decision in
  [#173](https://github.com/withseam/seam/issues/173#issuecomment-7888420710).
  Nullability alone grants no update authority and says nothing about
  trigger effects. This ADR authorizes no new writes.

## Review and test checklist

- [ ] State the required inputs, target capabilities, ownership and scope.
      Reject known blockers before the first write across all stores.
      Identify the affected entry or scope and the missing requirement
      without exposing stored values. Unknown metadata is not proof of
      failure. Keep runtime failures and recovery distinct from preflight.
- [ ] Verify an application-produced state. Pass the **same manifest object**
      to setup in an independent, compatible sandbox without replaying the
      preceding operation. Use each run's own snapshot for continuity.
- [ ] Where IDs are generated, shift the counters. Resolve links independently
      on each target before normalizing IDs. Include a broken-link control.
      A separate factory or repair must be reported as external work.
- [ ] For a scenario boundary, run a representative successor on both paths.
      Compare its result and relevant effects, including omitted prerequisites
      such as audit history. Record differences even when both contracts pass.
- [ ] Exercise unsupported targets and incomplete inputs. A setup refusal
      must never silently weaken verification. Document how a user can
      supply the missing input, select another target or keep a separate check.

## Consequences

Use the existing setup checks first. This proposal adds no public readiness
flag, manifest mode or preflight call. A static check cannot predict races,
generated values, triggers, all database constraints or application behavior.
Tests of a representative successor provide evidence for that boundary,
without proving reachability or equivalence for all possible successors.
See [the SQLite example](../../examples/sqlite/reuse.ts) and
[the scenario sufficiency study](https://github.com/withseam/seam/issues/93).
