# ADR 0003 — A value rule is defined once

Status: accepted

## Context

Legacy rule semantics were spread across sampling, normalization, comparison and store comparators. They diverged:

- `integer` sampled one range and accepted another (#26)
- the timestamp window ignored precision (#27)
- stores ignored rules they did not understand (#28)
- date offsets read the clock at verification time

## Decision

A rule is one object: `{ id, valueType, sample?, member, dependencies? }`.

- Rules receive a `RuleContext`: clock (fixed per run, plus the test window), seeded random source and timezone. They never read globals.
- Only the core evaluates rules. A rule is accepted for a field when its `valueType` matches the field's value type.
- Assertion-only rules (no `sample`) are rejected in setup.

## Consequences

- `member(sample())` is a property test for every rule.
- Stores cannot ignore rules, because they never see them.
- Custom rules (#41) use the same interface.
