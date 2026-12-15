# Parking flow: one contract, five testing methods

A small parking-space business flow, tested five ways with the same state contracts:

1. A customer is proposed a space.
2. They are proposed another space, which supersedes the first proposal.
3. They register as a prospect for the space proposed last.

The application ([src/app.ts](src/app.ts)) is a tiny HTTP API on PostgreSQL that mails proposals through MailPit. It knows nothing about Seam. It is an example, not a product: a proposal is committed only after MailPit accepts its mail, but an indeterminate send (accepted, then the answer is lost) can still leave a mail without its proposal, which a real system would handle with an outbox. Approval, applications and pricing are not part of it yet.

## The contracts

[src/manifests.ts](src/manifests.ts) builds manifests from what a test did ("propose space 2 to customer 0", "register customer 0"):

- **Customers and spaces** are entries with generated ids. No id is ever written into a manifest; ids are observed.
- **Proposals, mails and prospects** reference the customer and space entries the test chose. A prospect must reference the space the test proposed last, so it cannot pass just because it agrees with the proposal row: if both rows point at the same wrong space, it still fails.
- **A bystander** holds an active proposal when the flow starts. Verifying each step with `before` keeps the bystander's row at its observed values (the frame condition), so a step that changes another customer's records fails.
- **Complete scopes** declare every proposal, prospect and mail. Duplicates and stray rows fail.

## The five methods

| Method                            | File                                                                               | What varies                                                                                                                                                                                         |
| --------------------------------- | ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Example-based                     | [examples.integration.test.ts](src/__tests__/examples.integration.test.ts)         | Fixed steps. The flow runs chained, and registration also runs from a fixture of the re-proposed state.                                                                                             |
| Property-based (fast-check)       | [properties.integration.test.ts](src/__tests__/properties.integration.test.ts)     | Number of spaces and customers, the bystander, which spaces are proposed to whom and how often, who registers. Seeded; failures shrink.                                                             |
| Model-based (fast-check commands) | [model.integration.test.ts](src/__tests__/model.integration.test.ts)               | Sequences of `propose` and `register`. The model is the business state alone (last proposed space per customer, who registered). Every command is a verified transition from the previous snapshot. |
| Mutation                          | [mutation.integration.test.ts](src/__tests__/mutation.integration.test.ts)         | Six deliberate, business-meaningful bugs in the app. Each must be detected by the example, the properties and the model.                                                                            |
| Differential                      | [differential.integration.test.ts](src/__tests__/differential.integration.test.ts) | The same registration, chained after the real proposals versus from a fixture of the boundary contract.                                                                                             |

Generators and runners shared by these files are in [flows.ts](src/__tests__/flows.ts).

### Important histories are not left to chance

Six constructed histories always run in both PBT and MBT (fast-check `examples`), before the random ones:

- re-proposed elsewhere, then registered (the history a stale cache gets wrong);
- re-proposed the same space;
- customers interleaved;
- every operation repeated;
- rejected requests (a registration without a proposal, an unknown space) that change nothing;
- the bystander re-proposed.

`classify` labels which of these a run reached, from the business state alone. Each suite asserts that every label was reached, so its coverage does not depend on the seed or the run count. Each suite also prints what it ran: commands, operations per kind, commands MBT skipped because a precondition failed, and how often each history was reached. A failure prints the seed and replay path (pass them back to `fc.assert` to reproduce) and the shrunk counterexample.

## What the mutants show

| Mutant              | The bug                                               | Detected at                                                          |
| ------------------- | ----------------------------------------------------- | -------------------------------------------------------------------- |
| `first-space`       | registers the lot's first space                       | `prospectN.space_id`: the prospect's reference to the chosen space   |
| `ignore-reproposal` | ignores a second proposal                             | `proposalN.status`, `proposalN.space_id` and the mail                |
| `other-customer`    | supersedes another customer's proposal                | `bystanderProposal.status`, kept at its observed value with `before` |
| `insert-not-update` | adds a proposal without superseding the old one       | the old proposal's declared `status`                                 |
| `skip-mail`         | sends no proposal mail                                | `proposalNMail`                                                      |
| `stale-cache`       | registers from a cache that re-proposals never update | `prospectN.space_id`, in chained runs only (see below)               |

A mutant counts as detected only for the intended reason: Seam reports a contract violation at the rows the bug corrupts, for each method separately. A crash, a rejected request, a failed setup or a timeout is not a detection, and fails the mutation test.

These are manual mutants, chosen because each is a plausible business bug. Automated mutation testing (Stryker) is a complement: it mutates code mechanically and measures which mutants the suite kills. Neither kind proves the business rules right. A detected mutant only shows that the tests would catch that particular bug.

## The seam can hide a bug

The boundary contract after re-proposal (`reproposed`) declares the database, not the app's per-customer cache. With the `stale-cache` mutant:

- **Chained:** the boundary contract holds, then registration uses the stale cache and registers the first space. The registered contract fails.
- **Independent:** setup builds the boundary state with an empty cache, so registration reads the database and passes.

Both runs start from a state that satisfies the same manifest, yet they disagree. The test compares the business state keyed by emails and space codes, so generated ids and timestamps never count as a difference, while joins follow the real references. The proposals agree, and only the registered space differs (N1 instead of N2). The manifest is not sufficient at this seam. The differential test makes that visible, and the research behind it is tracked in #93. Agreement between the two runs is evidence, not proof: finitely many runs cannot show that every later operation behaves the same from both states.

## Running

```sh
# with a PostgreSQL and a MailPit running
SEAM_TEST_POSTGRES_URL=postgres://postgres:postgres@127.0.0.1:5432/seam_test \
SEAM_TEST_MAILPIT_URL=http://127.0.0.1:8025 \
vp exec vitest run examples/parking-flow
```

## Status against #89

| Requirement                                                                                                        | Status                                                                     |
| ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| The last proposed space is registered (at the customer's first registration; registering again keeps the prospect) | done                                                                       |
| Other customers' records are unchanged                                                                             | done (the bystander, with `before`)                                        |
| No duplicate from a re-proposal or a repeated registration                                                         | done (complete scopes; repeated histories)                                 |
| Rejected requests leave state unchanged                                                                            | done for the requests the app rejects; there is no authorization yet (#94) |
| Required mails go to the right address                                                                             | done for proposal mails; the app sends no registration mail                |
| No extra resources in complete scopes                                                                              | done                                                                       |
| Chained versus independent runs                                                                                    | done (differential test)                                                   |
| Application, approval and the price fixed at approval; its mutant                                                  | not implemented: the app has no approval yet                               |
| Stryker on the app                                                                                                 | not done; the manual mutants above are the measurement here                |

## One model, several methods: what is shared and what is not

| Part                                                                                  | Used by       | Responsibility                                                                                                             |
| ------------------------------------------------------------------------------------- | ------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `World`, `Step`, `start()`, `after()`, `FlowState` ([manifests.ts](src/manifests.ts)) | every method  | The business state a contract describes and the manifest layer after some steps. Written once for the example-based tests. |
| Harness ([harness.ts](src/__tests__/harness.ts))                                      | every method  | Wiring: database, mailbox, app, performing steps through HTTP with observed ids.                                           |
| Fixed steps and assertions ([examples](src/__tests__/examples.integration.test.ts))   | example-based | Concrete scenarios, including checks that do not go through the model.                                                     |
| `flows` arbitrary, `runFlow`                                                          | PBT only      | Generating worlds and interleaved steps, then one verification.                                                            |
| `Command`, `commands`, `runModel`                                                     | MBT only      | One command per step, a business precondition each, a verified transition per step.                                        |
| `HISTORIES`, `classify`, `Coverage`                                                   | PBT and MBT   | Making sure the important histories run and are counted.                                                                   |
| `Mutant`, the detection reasons                                                       | mutation      | Switching bugs on in the app; asserting why a run failed.                                                                  |
| `businessState`, chained versus independent                                           | differential  | Comparing outcomes by business keys.                                                                                       |

Adding PBT and MBT to the example-based tests required no change to `manifests.ts`: they reuse `start()`, `after()` and the harness, and add only generators and runners. The model is plain TypeScript over the existing manifest API; nothing here needs a new Seam API.

**Independence.** The model never calls the app or reads its results: it derives the contract from the steps the test chose. Still, a shared model can share a bug with the app. An experiment made the model register the space of the customer's first proposal, the same mistake as the `stale-cache` mutant:

|                                | example-based | PBT      | MBT      |
| ------------------------------ | ------------- | -------- | -------- |
| model bug, correct app         | pass          | fail     | pass     |
| model bug and the same app bug | **fail**      | **pass** | **fail** |

With the same bug on both sides, PBT, whose expectation comes entirely from the model, passed. The example-based test still failed, because it also checks the registered space directly against the space the test chose. MBT failed here only because it builds the contract one step at a time and this bug needs a proposal and a registration in the same layer; MBT in general does not catch a shared model's mistakes.

What protects a shared model:

- **Independent fixed assertions**, such as the example's direct check of the registered space.
- **A property of the model itself** ([model-consistency.test.ts](src/__tests__/model-consistency.test.ts)): all steps passed to `after()` at once and the same steps passed one at a time must describe the same business state (active and registered spaces, proposal counts and statuses). It needs no database, and it finds this bug with a three-step counterexample. It compares business facts only, never layers, entry order or event windows, which differ on purpose.

To reproduce the experiment, make the model register the space of the customer's first proposal in `after()` (`src/manifests.ts`):

```diff
-      registered.set(step.register, { space: proposal.space, proposal: proposal.key })
+      registered.set(step.register, {
+        space: added.find((p) => p.customer === step.register)?.space ?? proposal.space,
+        proposal: proposal.key,
+      })
```

then run the example-based, property-based and model-based tests against the correct app, and against the app with the same bug (with `SEAM_TEST_POSTGRES_URL` and `SEAM_TEST_MAILPIT_URL` set as above):

```sh
vp exec vitest run examples/parking-flow/src/__tests__/{examples,properties,model,model-consistency}*.test.ts
PARKING_MUTANT=stale-cache vp exec vitest run examples/parking-flow/src/__tests__/{examples,properties,model}*.test.ts
```

## How long real-database PBT and MBT take

Measured with [src/perf/measure.perf.test.ts](src/perf/measure.perf.test.ts), outside the test suite:

```sh
SEAM_TEST_POSTGRES_URL=postgres://postgres:postgres@127.0.0.1:5432/seam_test \
SEAM_TEST_MAILPIT_URL=http://127.0.0.1:8025 \
vp exec vitest run -c examples/parking-flow/vitest.perf.config.ts --silent=false
```

Environment: a sandbox VM with 8 cores and 8 GB RAM, Node 24, PostgreSQL and MailPit on the same host. Seeds 20261215 (PBT) and 20261216 (MBT). One run per case; the per-run columns are over that case's runs.

| Case                                                                                                      | Total  | Median per run | p95 per run | Operations | Verifications | Seam queries | Records read |
| --------------------------------------------------------------------------------------------------------- | ------ | -------------- | ----------- | ---------- | ------------- | ------------ | ------------ |
| fixed scenario ×20                                                                                        | 0.56 s | 23 ms          | 89 ms       | 60         | 20            | 260          | 340          |
| PBT 10                                                                                                    | 0.24 s | 24 ms          | 41 ms       | 43         | 10            | 124          | 167          |
| PBT 100                                                                                                   | 2.0 s  | 20 ms          | 30 ms       | 335        | 100           | 1,211        | 1,456        |
| PBT 300                                                                                                   | 5.4 s  | 18 ms          | 26 ms       | 1,035      | 300           | 3,648        | 4,443        |
| MBT 10                                                                                                    | 0.23 s | 25 ms          | 54 ms       | 24         | 24            | 186          | 279          |
| MBT 100                                                                                                   | 2.1 s  | 19 ms          | 42 ms       | 264        | 264           | 1,956        | 2,832        |
| PBT finds `first-space`: 14 runs to the first failure, then 18 more while shrinking (7 shrinks succeeded) | 0.54 s | 16 ms          | 30 ms       | 98         | 32            | 374          | 437          |
| PBT finds `stale-cache`: 20 runs to the first failure, then 24 more while shrinking (7 shrinks succeeded) | 0.80 s | 18 ms          | 29 ms       | 153        | 44            | 520          | 658          |
| chained vs independent ×10 each                                                                           | 0.46 s | 22 ms          | 35 ms       | 40         | 30            | 330          | 480          |

Every measured run must pass (a failed run aborts the measurement), and a mutant counts as found only as a contract violation. Seam queries count what Seam issued (reads and setup's inserts), not the harness's resets. Totals vary between runs of the same measurement by up to about 40 % on this host (an earlier run gave PBT 100 in 1.3 s and MBT 100 in 1.5 s).

Where PBT 100 spends its time: the app's HTTP handling 37 %, Seam (setup 16 %, verify 21 %) 37 %, resetting the database and mailbox 24 %. Building manifests costs 0.05 ms per flow; restarting the app 0.1 ms.

**Before a simplification of the harness**, every run waited a fixed 30 ms for MailPit after the app's requests, which was 65–75 % of the time: PBT 100 took 5.0 s and MBT 100 10.9 s. The wait was unnecessary: the app awaits MailPit's send API, which answers after it stored the message, so the mail is there before the run's window closes.

So with a real database and mailbox, 100 PBT runs take about 1.3–2.0 s and 100 MBT sequences about 1.5–2.1 s here; several hundred runs fit an ordinary CI job. Seam is about a third of the time, the application and the reset the rest. Shrinking costs about as many runs again as finding the failure (18–24 executions after the first failure).

## What a verification covered

Every verification returns `coverage` (ADR 0015). For the registration step, verified from a fixture of the re-proposed state with `before`, an excerpt:

```json
{
  "verdict": "satisfied",
  "entries": {
    "prospect0": {
      "store": "db",
      "resource": "parking_prospects",
      "role": "checked",
      "identity": "bound",
      "pinned": false,
      "fields": {
        "id": {
          "expression": "generated",
          "against": "expression",
          "redeclared": false,
          "references": [],
          "secret": false
        },
        "space_id": {
          "expression": "reference",
          "against": "expression",
          "redeclared": false,
          "references": ["space1"],
          "secret": false
        }
      },
      "unconstrained": []
    },
    "proposal2": {
      "store": "db",
      "resource": "parking_proposals",
      "role": "checked",
      "identity": "bound",
      "pinned": true,
      "fields": {
        "status": {
          "expression": "literal",
          "against": "observed",
          "redeclared": false,
          "references": [],
          "secret": false
        }
      },
      "unconstrained": []
    },
    "proposal2Mail": {
      "store": "mail",
      "resource": "messages",
      "role": "carried",
      "identity": "bound",
      "pinned": false,
      "fields": {},
      "unconstrained": ["cc", "created", "html", "messageId"]
    }
  }
}
```

The new prospect is checked against its declaration, with its space a live reference to the space the test chose. The re-proposed proposal is pinned, and its status is held at the value `before` observed. The proposal mail happened in an earlier run, so it is carried, not checked again; its unconstrained fields show what that entry never constrained. There are no ids, emails or other values.
