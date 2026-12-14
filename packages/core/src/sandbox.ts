/**
 * A sandbox: the set of stores a group of instances works against, and the
 * ledger of events setups created in it (ADR 0010 §4). Instances that share
 * stores share the sandbox object; a name alone is not a ledger.
 */

export interface Sandbox {
  readonly name: string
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

export function createSandbox(name: string): Sandbox {
  const sandbox: Sandbox = Object.freeze({ name })
  ledgers.set(sandbox, { createdEvents: new Set(), tainted: new Set(), queue: Promise.resolve() })
  return sandbox
}

/** @internal */
export function ledgerOf(sandbox: Sandbox): SandboxLedger {
  const ledger = ledgers.get(sandbox)
  if (!ledger) throw new Error("[seam] not a sandbox created with createSandbox()")
  return ledger
}
