/**
 * Where a real-database PBT or MBT run spends its time. Prints one JSON line
 * per case: median and p95 per run, total, phases (reset, app restart, setup,
 * HTTP, MailPit settle, verify), queries Seam issued, records it read,
 * business operations and verifications.
 */

import fc from "fast-check"
import { afterAll, beforeAll, test } from "vitest"
import { after, start } from "../manifests.js"
import { available, openHarness, type Harness } from "../__tests__/harness.js"
import { Meter } from "../__tests__/meter.js"
import {
  commands,
  exampleFlow,
  exampleWorld,
  flows,
  historyCommands,
  historyFlows,
  runFlow,
  runModel,
} from "../__tests__/flows.js"

const results: unknown[] = []
const stats = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b)
  const q = (p: number) => s[Math.min(s.length - 1, Math.floor(p * s.length))]!
  return {
    runs: s.length,
    median: +q(0.5).toFixed(1),
    p95: +q(0.95).toFixed(1),
    total: Math.round(s.reduce((a, b) => a + b, 0)),
  }
}

let meter: Meter
let h: Harness
beforeAll(async () => {
  meter = new Meter()
  h = await openHarness(meter)
})
afterAll(async () => {
  await h?.useApp()
  await h?.close()
  console.log(JSON.stringify(results, null, 1))
})

async function measured(name: string, run: () => Promise<number[]>) {
  meter.time.clear()
  Object.assign(meter, { queries: 0, discovered: 0, operations: 0, verifications: 0 })
  const t = performance.now()
  const perRun = await run()
  results.push({
    case: name,
    wall: Math.round(performance.now() - t),
    ...stats(perRun),
    ...meter.snapshot(),
  })
}
const timed = async (f: () => Promise<unknown>, into: number[]) => {
  const t = performance.now()
  await f()
  into.push(performance.now() - t)
}

test.skipIf(!available)("measure", async () => {
  await measured("manifest: start + after (x1000)", async () => {
    const xs: number[] = []
    for (let i = 0; i < 1000; i++)
      await timed(
        async () => after(start(exampleWorld), "flow", exampleWorld, exampleFlow.steps),
        xs,
      )
    return xs
  })
  await measured("app restart (x10)", async () => {
    const xs: number[] = []
    for (let i = 0; i < 10; i++) await timed(() => h.useApp(), xs)
    return xs
  })
  await measured("fixed scenario (x20)", async () => {
    const xs: number[] = []
    for (let i = 0; i < 20; i++) await timed(() => runFlow(h, exampleFlow), xs)
    return xs
  })
  for (const numRuns of [10, 100, 300]) {
    await measured(`PBT ${numRuns}`, async () => {
      const xs: number[] = []
      await fc.assert(
        fc.asyncProperty(flows, async (flow) => {
          await timed(() => runFlow(h, flow), xs)
        }),
        { numRuns, seed: 20261215, examples: historyFlows.map((f) => [f]) },
      )
      return xs
    })
  }
  for (const numRuns of [10, 100]) {
    await measured(`MBT ${numRuns}`, async () => {
      const xs: number[] = []
      await fc.assert(
        fc.asyncProperty(commands, async (cmds) => {
          await timed(() => runModel(h, cmds), xs)
        }),
        { numRuns, seed: 20261216, examples: historyCommands.map((c) => [c]) },
      )
      return xs
    })
  }
  for (const mutant of ["first-space", "stale-cache"] as const) {
    await measured(`PBT finds and shrinks "${mutant}"`, async () => {
      await h.useApp(mutant)
      const xs: number[] = []
      const r = await fc.check(
        fc.asyncProperty(flows, async (flow) => {
          let ok = true
          await timed(async () => {
            ok = (await runFlow(h, flow)).kind === "passed"
          }, xs)
          return ok
        }),
        { numRuns: 100, seed: 20261215 },
      )
      results.push({
        case: `  ${mutant}: runs to failure, shrinks`,
        numRuns: r.numRuns,
        numShrinks: r.numShrinks,
      })
      await h.useApp()
      return xs
    })
  }
  await measured("chained vs independent registration (x10 each)", async () => {
    const xs: number[] = []
    const initial = start(exampleWorld)
    const reproposed = after(initial, "reproposed", exampleWorld, exampleFlow.steps.slice(0, 2))
    const registered = after(reproposed, "registered", exampleWorld, exampleFlow.steps.slice(2))
    for (let i = 0; i < 10; i++) {
      await timed(async () => {
        await h.reset()
        const fixture = await h.seam.setup(initial.manifest)
        let window = await h.perform(fixture, exampleFlow.steps.slice(0, 2))
        const b = await h.seam.verify(reproposed.manifest, { before: fixture, window })
        window = await h.perform(b.snapshot, exampleFlow.steps.slice(2))
        await h.seam.verify(registered.manifest, { before: b.snapshot, window })
      }, xs)
      await timed(async () => {
        await h.reset()
        const fixture = await h.seam.setup(reproposed.manifest)
        const window = await h.perform(fixture, exampleFlow.steps.slice(2))
        await h.seam.verify(registered.manifest, { before: fixture, window })
      }, xs)
    }
    return xs
  })
})
