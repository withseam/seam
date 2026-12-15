/**
 * A sandbox: the stores a group of instances works against, registered once
 * under sandbox-wide names, and the ledger of events setups created in it
 * (ADR 0010 §4). Instances share the sandbox, never their own store maps, so
 * a store has one name and one adapter for everyone.
 */

import type { StoreAdapter } from "./store.js"

declare const sandboxBrand: unique symbol

/** Created only by `createSandbox`. */
export interface Sandbox {
  readonly name: string
  /** Unique per sandbox object: two sandboxes with one name are different. */
  readonly id: string
  readonly stores: Readonly<Record<string, StoreAdapter>>
  readonly [sandboxBrand]: true
}

export interface SandboxOptions {
  /** For messages and snapshots (default: a generated name). */
  readonly name?: string
  readonly stores: Readonly<Record<string, StoreAdapter>>
}

/** @internal The ledger behind a sandbox. */
export interface SandboxLedger {
  /** Location ids of events setups created. Never evidence. */
  readonly createdEvents: Set<string>
  /** Event types with a write that may have happened but was not recorded. */
  readonly tainted: Set<string>
  /**
   * Runs on the sandbox, one at a time. A verification must see every event
   * setups created, so no setup on the sandbox may interleave with it.
   */
  queue: Promise<unknown>
}

const ledgers = new WeakMap<Sandbox, SandboxLedger>()

export function createSandbox(options: SandboxOptions): Sandbox {
  const stores = Object.freeze({ ...options.stores })
  // One adapter, one name: a second name would split its event provenance.
  const seen = new Map<StoreAdapter, string>()
  for (const [name, adapter] of Object.entries(stores)) {
    const other = seen.get(adapter)
    if (other !== undefined) {
      throw new Error(
        `[seam] one adapter is registered as both "${other}" and "${name}"; give a store one name`,
      )
    }
    seen.set(adapter, name)
  }
  const id = `sandbox-${crypto.randomUUID()}`
  const sandbox = Object.freeze({ name: options.name ?? id, id, stores }) as Sandbox
  ledgers.set(sandbox, { createdEvents: new Set(), tainted: new Set(), queue: Promise.resolve() })
  return sandbox
}

/** @internal */
export function ledgerOf(sandbox: Sandbox): SandboxLedger {
  const ledger = ledgers.get(sandbox)
  if (!ledger) throw new Error("[seam] not a sandbox created with createSandbox()")
  return ledger
}
