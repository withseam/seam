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

With the same bug on both sides, PBT, whose expectation comes entirely from the model, passed. The example-based test still failed, because it also checks the registered space directly against the space the test chose, and MBT failed because it builds the contract from one step at a time, where the model's mistake does not apply. Independent fixed assertions and a second decomposition are what protect a shared model; neither is optional.
