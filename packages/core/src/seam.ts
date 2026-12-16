/**
 * A Seam instance (ADR 0006): a sandbox, a clock and a random source, with
 * no global state. Each setup or verify call is its own run. Manifests are
 * independent of instances: one manifest works with any instance.
 */

import { cryptoRandom, systemClock, type Clock, type Random } from "./context.js"
import { cleanup, type CleanupResult } from "./cleanup.js"
import { setup, verify, type SetupError, type VerifyOptions, type VerifyResult } from "./engine.js"
import { VerificationError } from "./failure.js"
import type { Manifest } from "./manifest.js"
import { createSandbox, guard, ledgerOf, type Sandbox, type TargetPattern } from "./sandbox.js"
import type { Snapshot } from "./snapshot.js"
import type { StoreAdapter } from "./store.js"

export type SeamOptions = (
  | {
      /**
       * The sandbox to work in. It owns the stores and the event ledger;
       * instances that work against the same stores share it.
       */
      readonly sandbox: Sandbox
      readonly stores?: never
      readonly targets?: never
    }
  | {
      /** Shorthand for a private sandbox with these stores. */
      readonly stores: Readonly<Record<string, StoreAdapter>>
      /** The private sandbox's allowed targets (`SandboxOptions.targets`). */
      readonly targets?: readonly TargetPattern[]
      readonly sandbox?: never
    }
) & {
  readonly clock?: Clock
  readonly random?: Random
}

export interface Seam {
  readonly sandbox: Sandbox
  /** Materializes the state the manifest declares, as a fixture. */
  setup(manifest: Manifest): Promise<Snapshot>
  /** Returns the verified snapshot or throws VerificationError if the manifest does not pass. */
  assert(manifest: Manifest, options?: VerifyOptions): Promise<Snapshot>
  /** Cleans up the owned resources of an original setup, in reverse dependency order. */
  cleanup(source: Snapshot | SetupError): Promise<CleanupResult>
  /** Checks that the stores hold the state the manifest declares. */
  verify(manifest: Manifest, options?: VerifyOptions): Promise<VerifyResult>
}

export function createSeam(options: SeamOptions): Seam {
  const sandbox =
    options.sandbox ?? createSandbox({ stores: options.stores!, targets: options.targets })
  const ledger = ledgerOf(sandbox)
  const env = Object.freeze({
    sandbox: sandbox.name,
    sandboxId: sandbox.id,
    ledger,
    stores: sandbox.stores,
    clock: options.clock ?? systemClock,
    random: options.random ?? cryptoRandom,
  })
  // Runs on one sandbox never overlap, across every instance that shares it
  // (ADR 0010 §4). Use separate sandboxes to run in parallel.
  const serial = <T>(run: () => Promise<T>): Promise<T> => {
    const guarded = () => guard(sandbox).then(run)
    const next = ledger.queue.then(guarded, guarded)
    ledger.queue = next.catch(() => undefined)
    return next
  }
  const verifyManifest: Seam["verify"] = (manifest, verifyOptions) =>
    serial(() => verify(env, manifest, verifyOptions))
  return Object.freeze({
    sandbox,
    setup: (manifest: Manifest) => serial(() => setup(env, manifest)),
    async assert(manifest: Manifest, options?: VerifyOptions) {
      const result = await verifyManifest(manifest, options)
      if (!result.passed) throw new VerificationError(manifest.name, result)
      return result.snapshot
    },
    cleanup: (source: Snapshot | SetupError) => serial(() => cleanup(ledger, source)),
    verify: verifyManifest,
  })
}
