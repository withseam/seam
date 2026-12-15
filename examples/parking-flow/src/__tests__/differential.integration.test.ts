/**
 * Differential testing at a seam (#93): the same downstream scenario, run
 * chained after the real upstream steps and run independently from a
 * fixture of the boundary contract.
 *
 * Both start from states that satisfy the boundary manifest `reproposed`. If
 * the downstream behaviour depends on state the manifest does not declare (a
 * client cache, an undeclared column), the two runs can disagree. Then the
 * boundary contract is insufficient: splitting the flow at this seam hides a
 * bug that the chained flow shows.
 *
 * The runs are compared on the business state, keyed by business keys
 * (emails, space codes): generated ids and timestamps never count as
 * differences, while joins follow the real references, so a wrong reference
 * still shows as a different space.
 *
 * Agreement on a finite number of runs is evidence, not proof that every
 * future operation behaves the same from both states.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest"
import type { Mutant } from "../app.js"
import { after, start } from "../manifests.js"
import { available, openHarness, type Harness } from "./harness.js"
import { exampleWorld as world } from "./flows.js"

const initial = start(world)
const proposed = after(initial, "proposed", world, [{ propose: { customer: 0, space: 0 } }])
const reproposed = after(proposed, "reproposed", world, [{ propose: { customer: 0, space: 1 } }])
const registered = after(reproposed, "registered", world, [{ register: 0 }])
const alice = "alice@example.test"

describe.skipIf(!available)("parking flow, chained versus independent", () => {
  let h: Harness
  beforeAll(async () => {
    h = await openHarness()
  })
  afterAll(async () => {
    await h?.useApp()
    await h?.close()
  })
  beforeEach(async () => h.reset())

  /** Registration after the real proposals. */
  async function chained() {
    await h.reset()
    const fixture = await h.seam.setup(initial.manifest)
    let window = await h.perform(fixture, [
      { propose: { customer: 0, space: 0 } },
      { propose: { customer: 0, space: 1 } },
    ])
    const boundary = await h.seam.verify(reproposed.manifest, { before: fixture, window })
    expect(boundary.failures, "the boundary contract holds in the chained run").toEqual([])
    window = await h.perform(boundary.snapshot, [{ register: 0 }])
    const before = boundary.snapshot
    const result = await h.seam.verify(registered.manifest, { before, window })
    return { passed: result.passed, state: await h.businessState() }
  }

  /** Registration from a fixture of the boundary contract. */
  async function independent() {
    await h.reset()
    const fixture = await h.seam.setup(reproposed.manifest)
    const window = await h.perform(fixture, [{ register: 0 }])
    const result = await h.seam.verify(registered.manifest, { before: fixture, window })
    return { passed: result.passed, state: await h.businessState() }
  }

  const compare = async (mutant?: Mutant) => {
    await h.useApp(mutant)
    return { chained: await chained(), independent: await independent() }
  }

  test("the correct app behaves the same from both states", async () => {
    const { chained, independent } = await compare()
    expect(chained.passed).toBe(true)
    expect(independent.passed).toBe(true)
    expect(chained.state).toEqual(independent.state)
    expect(chained.state.prospects).toEqual({ [alice]: "N2" })
  })

  test("a stale client cache: only the chained run shows the bug", async () => {
    // The boundary contract declares the database, not the cache. The fixture
    // has no cache, so the independent run registers the right space; the
    // chained run registers the space the cache remembered.
    const { chained, independent } = await compare("stale-cache")
    expect(independent.passed).toBe(true)
    expect(independent.state.prospects).toEqual({ [alice]: "N2" })
    expect(chained.passed).toBe(false)
    expect(chained.state.prospects).toEqual({ [alice]: "N1" })
    // The proposals agree: the registration alone differs.
    expect(chained.state.proposals).toEqual(independent.state.proposals)
  })
})
