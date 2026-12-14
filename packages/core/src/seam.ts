/**
 * A Seam instance (ADR 0006): stores, a clock and a random source, with no
 * global state. Each setup or verify call is its own run.
 */

import { cryptoRandom, systemClock, type Clock, type Random } from "./context.js"
import { setup, verify, type VerifyOptions, type VerifyResult } from "./engine.js"
import type { Snapshot } from "./snapshot.js"
import type { State } from "./state.js"
import type { StoreAdapter } from "./store.js"

export interface SeamOptions {
  readonly stores: Readonly<Record<string, StoreAdapter>>
  readonly clock?: Clock
  readonly random?: Random
}

export interface Seam {
  /** Materializes the state as a fixture. */
  setup(state: State): Promise<Snapshot>
  /** Checks that the stores hold the state. */
  verify(state: State, options?: VerifyOptions): Promise<VerifyResult>
}

export function createSeam(options: SeamOptions): Seam {
  const env = Object.freeze({
    stores: Object.freeze({ ...options.stores }),
    clock: options.clock ?? systemClock,
    random: options.random ?? cryptoRandom,
  })
  return Object.freeze({
    setup: (state: State) => setup(env, state),
    verify: (state: State, verifyOptions?: VerifyOptions) => verify(env, state, verifyOptions),
  })
}
