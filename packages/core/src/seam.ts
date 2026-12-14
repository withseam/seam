/**
 * A Seam instance (ADR 0006): stores, a clock and a random source, with no
 * global state. Each setup or verify call is its own run.
 */

import { cryptoRandom, systemClock, type Clock, type Random } from "./context.js"
import { setup, verify, type VerifyOptions, type VerifyResult } from "./engine.js"
import type { Snapshot } from "./snapshot.js"
import type { Manifest } from "./manifest.js"
import { createSandbox, ledgerOf, type Sandbox } from "./sandbox.js"
import type { StoreAdapter } from "./store.js"

export interface SeamOptions {
  /**
   * The sandbox the stores belong to (`createSandbox(name)`). Its name is
   * recorded in snapshots, and a snapshot from another sandbox is never a
   * precondition. It also holds the ledger of events setups created, so
   * instances that share stores must share the sandbox object. By default
   * every instance has its own.
   */
  readonly sandbox?: Sandbox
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
  const sandbox = options.sandbox ?? createSandbox(`sandbox-${crypto.randomUUID()}`)
  const env = Object.freeze({
    sandbox: sandbox.name,
    ledger: ledgerOf(sandbox),
    stores: Object.freeze({ ...options.stores }),
    clock: options.clock ?? systemClock,
    random: options.random ?? cryptoRandom,
  })
  // Runs of one instance never overlap. Across instances on one sandbox, a
  // verification refuses event types a setup is still writing (the ledger's
  // pending counts).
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
