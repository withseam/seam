/**
 * The parking flow, as ordinary end-to-end tests: each step goes through the
 * app's HTTP API, and the state after it is verified against a manifest.
 */

import { createServer } from "node:http"
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest"
import type { Manifest, Snapshot } from "@withseam/core"
import { proposed, registered, reproposed, start } from "../manifests.js"
import { available, idOf, now, openHarness, type Harness } from "./harness.js"

describe.skipIf(!available)("parking flow", () => {
  let h: Harness
  beforeAll(async () => {
    h = await openHarness()
  })
  afterAll(async () => h?.close())
  beforeEach(async () => {
    await h.useApp()
    await h.reset()
  })

  const propose = (s: Snapshot, customer: string, space: string) =>
    h.post("/proposals", { customerId: idOf(s, customer), spaceId: idOf(s, space) })
  const register = (s: Snapshot, customer: string) =>
    h.post("/prospects", { customerId: idOf(s, customer) })

  /** Runs a request that must succeed, then checks the state it should leave. */
  async function step(before: Snapshot, request: ReturnType<typeof propose>, next: Manifest) {
    const { response, window } = await request
    expect(response.status).toBe(200)
    const result = await h.seam.verify(next, { before, window })
    expect(result.failures).toEqual([])
    return result.snapshot
  }

  test("propose, re-propose, register: the state after every step", async () => {
    const fixture = await h.seam.setup(start)
    const s1 = await step(fixture, propose(fixture, "alice", "N1"), proposed)
    const s2 = await step(s1, propose(s1, "alice", "N2"), reproposed)
    await step(s2, register(s2, "alice"), registered)
  })

  test("registration alone, from a fixture of the re-proposed state", async () => {
    // No need to replay the proposals: the same contract sets the state up.
    const fixture = await h.seam.setup(reproposed)
    await step(fixture, register(fixture, "alice"), registered)
  })

  test("registering twice creates no second prospect", async () => {
    const fixture = await h.seam.setup(reproposed)
    const s1 = await step(fixture, register(fixture, "alice"), registered)
    await step(s1, register(s1, "alice"), registered)
  })

  test("a registration without an active proposal is rejected and changes nothing", async () => {
    const fixture = await h.seam.setup(start)
    const { response, window } = await register(fixture, "alice")
    expect(response.status).toBe(400)
    expect((await h.seam.verify(start, { before: fixture, window })).failures).toEqual([])
  })

  test("a proposal whose mail is refused answers 400 and changes nothing", async () => {
    const refusing = createServer((_, response) => response.writeHead(503).end())
    await new Promise<void>((resolve) => refusing.listen(0, "127.0.0.1", resolve))
    try {
      const { port } = refusing.address() as { port: number }
      await h.useApp({ mailUrl: `http://127.0.0.1:${port}` })
      const fixture = await h.seam.setup(start)
      const { response, window } = await propose(fixture, "alice", "N1")
      expect(response.status).toBe(400)
      expect(await response.text()).toMatch(/the mail was not accepted: 503/)
      expect((await h.seam.verify(start, { before: fixture, window })).failures).toEqual([])
    } finally {
      await new Promise((resolve) => refusing.close(resolve))
    }
  })

  test("a stalled mail service times out, changes nothing and frees the connection", async () => {
    const sockets = new Set<import("node:net").Socket>()
    const stalled = createServer(() => {})
    stalled.on("connection", (socket) => sockets.add(socket))
    await new Promise<void>((resolve) => stalled.listen(0, "127.0.0.1", resolve))
    try {
      const { port } = stalled.address() as { port: number }
      await h.useApp({ mailUrl: `http://127.0.0.1:${port}`, mailTimeoutMs: 300 })
      const fixture = await h.seam.setup(start)
      const begin = now()
      // More proposals than the app's pool has clients: each must release its own.
      for (let i = 0; i < 3; i++)
        expect((await propose(fixture, "alice", "N1")).response.status).toBe(400)
      const window = { start: begin, end: now() }
      expect((await h.seam.verify(start, { before: fixture, window })).failures).toEqual([])
    } finally {
      for (const socket of sockets) socket.destroy()
      await new Promise((resolve) => stalled.close(resolve))
    }
  }, 30_000)

  describe("what the contracts catch", () => {
    /** The paths that failed, for a request that the app accepted. */
    async function failedPaths(
      request: ReturnType<typeof propose>,
      before: Snapshot,
      next: Manifest,
    ) {
      const { response, window } = await request
      expect(response.status).toBe(200)
      const result = await h.seam.verify(next, { before, window })
      return result.failures.map((f) => f.path)
    }

    test("a change to another customer's proposal", async () => {
      await h.useApp({ mutant: "other-customer" })
      const fixture = await h.seam.setup(start)
      const paths = await failedPaths(propose(fixture, "alice", "N1"), fixture, proposed)
      expect(paths).toContain("bobProposal.status")
    })

    test("a missing mail", async () => {
      await h.useApp({ mutant: "skip-mail" })
      const fixture = await h.seam.setup(start)
      const paths = await failedPaths(propose(fixture, "alice", "N1"), fixture, proposed)
      expect(paths).toContain("aliceN1Mail")
    })

    test("a prospect for the wrong space", async () => {
      // The contract names N2 itself, so it fails without reading what the app wrote.
      await h.useApp({ mutant: "first-space" })
      const fixture = await h.seam.setup(reproposed)
      const paths = await failedPaths(register(fixture, "alice"), fixture, registered)
      expect(paths).toContain("aliceProspect.space_id")
    })

    test("a stale in-memory cache shows only in the chained run", async () => {
      await h.useApp({ mutant: "stale-cache" })
      // From a fixture, the app's cache is empty, so registration is right.
      const fixture = await h.seam.setup(reproposed)
      expect(await failedPaths(register(fixture, "alice"), fixture, registered)).toEqual([])
      // Driving the proposals through the app fills the cache with N1 first.
      await h.reset()
      const s0 = await h.seam.setup(start)
      const s1 = await step(s0, propose(s0, "alice", "N1"), proposed)
      const s2 = await step(s1, propose(s1, "alice", "N2"), reproposed)
      expect(await failedPaths(register(s2, "alice"), s2, registered)).toContain(
        "aliceProspect.space_id",
      )
    })
  })

  test("the window: a proposal made before it is not evidence", async () => {
    const fixture = await h.seam.setup(start)
    expect((await propose(fixture, "alice", "N1")).response.status).toBe(200)
    const later = { start: now(), end: now() }
    const result = await h.seam.verify(proposed, { before: fixture, window: later })
    expect(result.failures.map((f) => f.path)).toContain("aliceN1.created_at")
  })
})
