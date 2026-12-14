/**
 * A Seam instance (ADR 0006): stores, a clock and a random source, with no
 * global state. Each setup or verify call is its own run.
 */

import { cryptoRandom, systemClock, type Clock, type Random } from "./context.js"
import { setup, verify, type VerifyOptions, type VerifyResult } from "./engine.js"
import type { Snapshot } from "./snapshot.js"
import type { Manifest } from "./manifest.js"
import type { StoreAdapter } from "./store.js"

export interface SeamOptions {
  /**
   * The sandbox the stores belong to. Snapshots record it, and a snapshot
   * from another sandbox is never accepted as a precondition. Instances that
   * share stores share a sandbox name; by default every instance is its own.
   */
  readonly sandbox?: string
  readonly stores: Readonly<Record<string, StoreAdapter>>
  readonly clock?: Clock
  readonly random?: Random
}

export interface Seam {
  /** Materializes the state the manifest declares, as a fixture. */
  setup(manifest: Manifest): Promise<Snapshot>
  /** Checks that the stores hold the state the manifest declares. */
  verify(manifest: Manifest, options?: VerifyOptions): Promise<VerifyResult>
}

export function createSeam(options: SeamOptions): Seam {
  const env = Object.freeze({
    sandbox: options.sandbox ?? `sandbox-${crypto.randomUUID()}`,
    stores: Object.freeze({ ...options.stores }),
    clock: options.clock ?? systemClock,
    random: options.random ?? cryptoRandom,
    materializedEvents: new Set<string>(),
    unaccountedEvents: new Set<string>(),
  })
  // Runs of one instance never overlap: a verification must know every event
  // the instance's setups created, so a setup cannot interleave with it.
  let queue: Promise<unknown> = Promise.resolve()
  const serial = <T>(run: () => Promise<T>): Promise<T> => {
    const next = queue.then(run, run)
    queue = next.catch(() => undefined)
    return next
  }
  return Object.freeze({
    setup: (manifest: Manifest) => serial(() => setup(env, manifest)),
    verify: (manifest: Manifest, verifyOptions?: VerifyOptions) =>
      serial(() => verify(env, manifest, verifyOptions)),
  })
}
