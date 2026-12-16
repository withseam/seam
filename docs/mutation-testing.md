# Mutation testing of @withseam/core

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

### Local baseline before #106 and #107 (d21d54d, 8 cores, 6 workers)

This is **not** the weekly workflow's scope, nor a measurement of the current configuration:

- **Commit:** d21d54d, before #106 (`coverage.ts`) and #107 (the weak-spot tests below). `coverage.ts` is not measured, and the `decide.ts` and `engine.ts` numbers predate those tests.
- **Files:** 17 of that commit's 18 files. `store.ts`, which holds only types, failed (see below).
- **Configuration:** `vitest.related` was still on, so dry runs selected 214–230 of the 230 tests. With it off, all of them run; a score can only stay the same or go up.

Score is `(killed + timeout) / (killed + timeout + survived + no coverage)`.

| File            | Score | Killed | Timeout | Survived | No coverage | Time     |
| --------------- | ----- | ------ | ------- | -------- | ----------- | -------- |
| assignment.ts   | 93.3  | 192    | 16      | 15       | 0           | 5.5 min  |
| context.ts      | 73.3  | 11     | 0       | 4        | 0           | 58 s     |
| decide.ts       | 67.3  | 498    | 16      | 206      | 44          | 31.5 min |
| engine.ts       | 74.2  | 210    | 0       | 65       | 8           | 2.7 min  |
| expr.ts         | 83.3  | 40     | 0       | 8        | 0           | 2.4 min  |
| failure.ts      | 100.0 | 2      | 0       | 0        | 0           | 42 s     |
| index.ts        | 100.0 | 7      | 0       | 0        | 0           | 40 s     |
| location.ts     | 46.2  | 24     | 0       | 26       | 2           | 2.9 min  |
| manifest.ts     | 83.1  | 103    | 0       | 12       | 9           | 4.3 min  |
| match.ts        | 80.3  | 107    | 3       | 27       | 0           | 5.5 min  |
| memory-store.ts | 69.2  | 54     | 0       | 18       | 6           | 1.9 min  |
| plan.ts         | 73.0  | 401    | 2       | 111      | 38          | 9.8 min  |
| rules.ts        | 85.7  | 162    | 0       | 24       | 3           | 3.9 min  |
| sandbox.ts      | 87.5  | 14     | 0       | 1        | 1           | 50 s     |
| seam.ts         | 100.0 | 12     | 0       | 0        | 0           | 40 s     |
| snapshot.ts     | 72.7  | 8      | 0       | 3        | 0           | 28 s     |
| values.ts       | 80.5  | 371    | 0       | 59       | 31          | 22.2 min |

**Cost:**

- **Locally:** 97 minutes of wall time and 546 CPU-minutes for the run.
  - The nine files of the first run took 86 minutes. That is more than before (`decide.ts` 24 → 31.5 min, `values.ts` 13 → 22 min); the cause, machine load or the tests added since, was not isolated.
  - The eight other files measured added 11 minutes.
- **On a GitHub-hosted runner:** run 49531474359 (workflow_dispatch at 96c92d8, 19 files, `related` on) took 1 h 37 min and **failed**. Its logs were not inspected; `store.ts` is unchanged at that commit and, with `related` on, stops Stryker as it did locally, which is the likely cause.
- **The first CI baseline** is run 49696923809: workflow_dispatch at 794a696 (the merge of #118), with all 19 core source files (`related` off). It succeeded in 1 h 9 min. Its per-file reports are in the run's `mutation-reports` artifact, kept for 90 days.

**Type-only files.** `store.ts` holds only types, so Vitest found no test related to it and Stryker stopped ("No tests were executed"). With `vitest.related` off, Stryker runs every test in the dry run; per-test coverage still chooses the tests for each mutant. A file without mutants then reports n/a with an empty `files` object, and the comparison prints no row for it. A source file that does have mutants but no tests is not hidden: its mutants count as no coverage and lower its score.

**Location key triage.** A scoped rerun after the typed Manifest migration
killed 32 of 52 `location.ts` mutants (61.54%). Compared with the local
`d21d54d` report for the same source, the composite-key regression killed
eight additional mutants. It covers seven supported scalar key kinds and
checks that exact instants can identify rows beyond JavaScript `Date`'s
range. The remaining mutants affect diagnostics or redundant checks, or
preserve identity under a fixed resource key definition.

**Next to triage:** `memory-store.ts`.

The two weak spots left after the first run are covered now, with small
tests rather than large data: the budget is an internal parameter of
`decide`, so a test shows that a decision without branching is never charged
(a budget of 1 still decides 20 identical entries) while a branching one is;
and invalid local dates and times (month 13, February 30, a non-leap
February 29, hour 24) are refused.

## When it runs

- **Weekly and on demand** (`.github/workflows/mutation.yml`): StrykerJS on
  every core source file, one at a time. The workflow records the commit, the
  files, scope and Stryker configuration (`meta.json`), and keeps every
  report as an artifact even after a failure. The job summary compares full
  runs with the newest available successful full run on `main` with the same
  source file set, Stryker configuration, runner configuration and invocation
  script. It reports when no such baseline is available. Manual runs that
  select files report their own scores and use a separate artifact. The
  workflow fails when a run fails or a report
  is missing. There is no score threshold.
- **On pull requests that change the core** (`.github/workflows/core-mutants.yml`):
  the meaningful mutants, about 5 minutes; every one must be killed.
- **Locally**: `scripts/mutation.sh <file>` while working on a file
  (`--incremental` in the Stryker config speeds up repeated runs).

Not on every pull request: a full run takes over an hour.

A mutation score does not prove the guarantees; it shows which bugs the suite
would catch. Survivors are triaged by whether they weaken a guarantee, not to
raise the score.
