# Mutation testing of seam-core

Two complementary measurements of how well the core suite detects bugs. Both
are manual or scheduled; neither runs on every pull request.

## Meaningful mutants: `scripts/core-mutants.mjs`

Each mutant weakens one guarantee of DESIGN.md §3 the way a plausible bug
would: identity decided by the first solution, no one-to-one assignment,
references not checked, `complete` or `absent` skipped, pins or the frame
condition disabled, removals not checked, setup's self-check skipped, setup
events counted as evidence, `inconclusive` treated as a pass, values of
different kinds equal, the event window ignored, rule membership ignored,
structure shapes unchecked, a child losing its parent's scopes, decimals
compared loosely, and entries recorded for a non-satisfied run.

```sh
node scripts/core-mutants.mjs            # every mutant, about 5 minutes
node scripts/core-mutants.mjs pin carry  # mutants whose id contains a word
```

A mutant counts as killed only when a test fails on an assertion. Every mutant
must be killed; the script exits non-zero otherwise.

## Automated mutants: StrykerJS

```sh
scripts/mutation.sh packages/core/src/match.ts   # one file
scripts/mutation.sh                               # every core source file
node scripts/mutation-survivors.mjs match         # list survivors
```

It runs one file at a time, so a long run keeps the reports of the files it
finished (`reports/mutation/`). The repository uses TypeScript 7, which has no
JavaScript API, so Stryker's tsconfig preprocessor is disabled
(`tsconfigFile` points at a missing file); Vitest runs the TypeScript sources
directly.

### Results (main at 209bb9c, 8 cores, 6 workers)

| File          | Score | Killed | Timeout | Survived | No coverage | Time    |
| ------------- | ----- | ------ | ------- | -------- | ----------- | ------- |
| snapshot.ts   | 72.7  | 8      | 0       | 3        | 0           | 20 s    |
| match.ts      | 78.1  | 98     | 9       | 26       | 4           | 5 min   |
| values.ts     | 71.6  | 330    | 0       | 94       | 37          | 13 min  |
| rules.ts      | 82.0  | 155    | 0       | 29       | 5           | 2 min   |
| manifest.ts   | 76.6  | 95     | 0       | 19       | 10          | 3 min   |
| assignment.ts | 93.3  | 192    | 16      | 15       | 0           | 5 min   |
| plan.ts       | 72.8  | 400    | 2       | 112      | 38          | 7 min   |
| engine.ts     | 74.3  | 205    | 0       | 59       | 12          | 1.5 min |
| decide.ts     | 67.0  | 496    | 16      | 208      | 44          | 24 min  |

About an hour in total. Timeouts are counted as detected by Stryker, but a
timeout is not an assertion: none of the guarantees below relies on one.

### What the survivors were

Survivors that weakened a guarantee, each now killed by a public-API test
(`rule-membership.test.ts`, `semantics-gaps.test.ts`):

- rule membership ignored (every value accepted by every rule);
- the array and object shape checks of a structure;
- decimal canonicalization (`100` = `10`, `1.05` = `1.5`, `-1` = `1`);
- the `Date` to instant conversion; local date and date-time equality;
- `rule.uuid` and `rule.token` checked only on part of the value;
- a child manifest losing its parent's complete scopes and absences;
- a duplicate entry key accepted; a closed builder still usable.

The rest, by kind:

- **Message text** of failures and errors (diagnosis, not the verdict).
- **Configuration checks at bind** (field types, generated fields, secrets in
  scopes): without them, a misconfigured manifest fails at verification
  instead of being refused early. A false negative, never a pass.
- **Pruning and performance**: arc consistency, candidate indexes, filter
  deduplication, the empty-domain shortcut, the dynamic-type shortcut of the
  backbone search. The search decides the same without them (the oracle
  differential tests check the results, not the path).
- **Redundant checks**: setup's write check (the fixture check and the
  readback check the same), pin filtering in domains (candidates of a pinned
  entry are already its pin).
- **Equivalent under an invariant**: `passed` without `failures.length === 0`
  (a non-satisfied verdict always has a failure).

Event reservations survived too: now killed by a test where a new event in
the same window must not claim a carried event's resource.

The two weak spots left after the first run are covered now, with small
tests rather than large data: the budget is an internal parameter of
`decide`, so a test shows that a decision without branching is never charged
(a budget of 1 still decides 20 identical entries) while a branching one is;
and invalid local dates and times (month 13, February 30, a non-leap
February 29, hour 24) are refused.

## When it runs

- **Weekly and on demand** (`.github/workflows/mutation.yml`): StrykerJS on
  every core source file, one at a time. The workflow records the commit, the
  files and the configuration (`meta.json`), keeps every report as an
  artifact even after a failure, compares with the previous successful run
  (`scripts/mutation-compare.mjs`: newly surviving and newly killed mutants,
  per-file scores) in the job summary, and fails when a run fails or a report
  is missing. There is no score threshold.
- **On pull requests that change the core** (`.github/workflows/core-mutants.yml`):
  the meaningful mutants, about 5 minutes; every one must be killed.
- **Locally**: `scripts/mutation.sh <file>` while working on a file
  (`--incremental` in the Stryker config speeds up repeated runs).

Not on every pull request: a full run takes over an hour.

A mutation score does not prove the guarantees; it shows which bugs the suite
would catch. Survivors are triaged by whether they weaken a guarantee, not to
raise the score.
