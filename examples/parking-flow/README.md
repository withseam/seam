# Parking flow: one contract, five testing methods

A small parking-space business flow, tested five ways with the same state contracts:

1. A customer is proposed a space.
2. They are proposed another space, which supersedes the first proposal.
3. They register as a prospect for the space proposed last.

The application ([src/app.ts](src/app.ts)) is a tiny HTTP API on PostgreSQL that mails proposals through MailPit. It knows nothing about Seam. Approval, applications and pricing are not part of it yet.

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

## What the mutants show

| Mutant              | The bug                                               | Caught by                                                     |
| ------------------- | ----------------------------------------------------- | ------------------------------------------------------------- |
| `first-space`       | registers the lot's first space                       | the prospect's reference to the chosen space                  |
| `ignore-reproposal` | ignores a second proposal                             | the missing proposal and mail                                 |
| `other-customer`    | supersedes another customer's proposal                | the bystander's row, kept at its observed value with `before` |
| `insert-not-update` | adds a proposal without superseding the old one       | the old proposal's declared status                            |
| `skip-mail`         | sends no proposal mail                                | the mail entries                                              |
| `stale-cache`       | registers from a cache that re-proposals never update | the chained flow only (see below)                             |

These are manual mutants, chosen because each is a plausible business bug. Automated mutation testing (Stryker) is a complement: it mutates code mechanically and measures which mutants the suite kills. Neither kind proves the business rules right. A detected mutant only shows that the tests would catch that particular bug.

## The seam can hide a bug

The boundary contract after re-proposal (`reproposed`) declares the database, not the app's per-customer cache. With the `stale-cache` mutant:

- **Chained:** the boundary contract holds, then registration uses the stale cache and registers the first space. The registered contract fails.
- **Independent:** setup builds the boundary state with an empty cache, so registration reads the database and passes.

Both runs start from a state that satisfies the same manifest, yet they disagree. The manifest is not sufficient at this seam. The differential test makes that visible, and the research behind it is tracked in #93. Agreement between the two runs is evidence, not proof: finitely many runs cannot show that every later operation behaves the same from both states.

## Running

```sh
# with a PostgreSQL and a MailPit running
SEAM_TEST_POSTGRES_URL=postgres://postgres:postgres@127.0.0.1:5432/seam_test \
SEAM_TEST_MAILPIT_URL=http://127.0.0.1:8025 \
vp exec vitest run examples/parking-flow
```
