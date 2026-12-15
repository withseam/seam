/**
 * Example-based testing: fixed inputs and the expected state at every seam.
 *
 * Alice is proposed N1, then N2, and registers as a prospect. Bob, the
 * bystander, already holds an active proposal for N3 and must be untouched.
 */

import { createServer } from "node:http"
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest"
import type { Snapshot } from "seam-core"
import { after, start, type FlowState } from "../manifests.js"
import { exampleWorld } from "./flows.js"
import { available, now, openHarness, type Harness } from "./harness.js"

const world = exampleWorld
const ALICE = 0
const [N1, N2] = [0, 1]

describe.skipIf(!available)("parking flow, example-based", () => {
  let h: Harness
  beforeAll(async () => {
    h = await openHarness()
  })
  afterAll(async () => h?.close())
  beforeEach(async () => h.reset())

  const initial = start(world)
  const proposed = after(initial, "proposed", world, [{ propose: { customer: ALICE, space: N1 } }])
  const reproposed = after(proposed, "reproposed", world, [
    { propose: { customer: ALICE, space: N2 } },
  ])
  const registered = after(reproposed, "registered", world, [{ register: ALICE }])

  /** Runs one step against the app and verifies the next state from `before`. */
  async function step(before: Snapshot, next: FlowState, steps: Parameters<Harness["perform"]>[1]) {
    const window = await h.perform(before, steps)
    const result = await h.seam.verify(next.manifest, { before, window })
    expect(result.failures).toEqual([])
    return result.snapshot
  }

  test("chained: propose, re-propose, register", async () => {
    const fixture = await h.seam.setup(initial.manifest)
    const s1 = await step(fixture, proposed, [{ propose: { customer: ALICE, space: N1 } }])
    const s2 = await step(s1, reproposed, [{ propose: { customer: ALICE, space: N2 } }])
    const s3 = await step(s2, registered, [{ register: ALICE }])
    // The prospect is for the space the test proposed last.
    expect(s3.entries.prospect0!.fields.space_id!.value).toEqual(
      s3.entries.space1!.fields.id!.value,
    )
  })

  test("independent: registration starts from a fixture of the re-proposed state", async () => {
    const fixture = await h.seam.setup(reproposed.manifest)
    await step(fixture, registered, [{ register: ALICE }])
  })

  test("registering twice creates no duplicate", async () => {
    const fixture = await h.seam.setup(reproposed.manifest)
    await step(fixture, registered, [{ register: ALICE }, { register: ALICE }])
  })

  test("a proposal whose mail is refused answers 400 and changes nothing", async () => {
    // A mail endpoint that refuses every message.
    const refusing = createServer((_, response) => response.writeHead(503).end())
    await new Promise<void>((resolve) => refusing.listen(0, "127.0.0.1", resolve))
    const { port } = refusing.address() as { port: number }
    try {
      await h.useApp(undefined, `http://127.0.0.1:${port}`)
      const fixture = await h.seam.setup(initial.manifest)
      const start = now()
      const ids = (key: string) => String(fixture.entries[key]!.fields.id!.value)
      const response = await h.request("/proposals", {
        customerId: ids("customer0"),
        spaceId: ids("space0"),
      })
      expect(response.status).toBe(400)
      expect(await response.text()).toMatch(/the mail was not accepted: 503/)
      // The stored state is still exactly the start state.
      const unchanged = after(initial, "unchanged", world, [])
      const result = await h.seam.verify(unchanged.manifest, {
        before: fixture,
        window: { start, end: now() },
      })
      expect(result.failures).toEqual([])
    } finally {
      await h.useApp()
      await new Promise((resolve) => refusing.close(resolve))
    }
  })

  test("a stalled mail service times out, changes nothing and frees the connection", async () => {
    // A mail endpoint that accepts connections and never answers.
    const sockets = new Set<import("node:net").Socket>()
    const stalled = createServer(() => {})
    stalled.on("connection", (socket) => sockets.add(socket))
    await new Promise<void>((resolve) => stalled.listen(0, "127.0.0.1", resolve))
    const { port } = stalled.address() as { port: number }
    try {
      await h.useApp(undefined, `http://127.0.0.1:${port}`, 300)
      const fixture = await h.seam.setup(initial.manifest)
      const start = now()
      const ids = (key: string) => String(fixture.entries[key]!.fields.id!.value)
      // More proposals than the app's pool has clients: each must release its own.
      for (let i = 0; i < 3; i++) {
        const response = await h.request("/proposals", {
          customerId: ids("customer0"),
          spaceId: ids("space0"),
        })
        expect(response.status).toBe(400)
      }
      const unchanged = after(initial, "unchanged", world, [])
      const result = await h.seam.verify(unchanged.manifest, {
        before: fixture,
        window: { start, end: now() },
      })
      expect(result.failures).toEqual([])
    } finally {
      await h.useApp()
      for (const socket of sockets) socket.destroy()
      await new Promise((resolve) => stalled.close(resolve))
    }
  }, 30_000)
})
