/**
 * A sandbox: the stores a group of instances works against, registered once
 * under sandbox-wide names, and the ledger of events setups created in it
 * (ADR 0010 §4). Instances share the sandbox, never their own store maps, so
 * a store has one name and one adapter for everyone.
 */

import type { StorageClaim, StoreAdapter, StoreTarget } from "./store.js"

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
  /**
   * The external targets runs may use (ADR 0017). Default: `[testTargets]`,
   * every namespace named as a test one. `[{}]` allows everything.
   */
  readonly targets?: readonly TargetPattern[]
}

/** Matches a target when every property it gives matches; strings match exactly. */
export interface TargetPattern {
  readonly system?: string | RegExp
  readonly endpoint?: string | RegExp
  /**
   * Every one of the target's names must match: a string exactly, a regular
   * expression, or a list of exact names. A target without names never
   * matches. A pattern without `names` allows every namespace at its system
   * and endpoint, which gives up the guard's main protection; use it only for
   * targets that have no names.
   */
  readonly names?: string | RegExp | readonly string[]
}

/** The default policy: every namespace contains "test" or "tests" as a word. */
export const testTargets: TargetPattern = Object.freeze({
  names: /(?:^|[^a-z0-9])tests?(?:[^a-z0-9]|$)/i,
})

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
  /** The connection guard's verdict, checked once before the first run. */
  guard?: Promise<void>
  readonly targets: readonly TargetPattern[]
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
  const targets = Object.freeze([...(options.targets ?? [testTargets])])
  ledgers.set(sandbox, {
    createdEvents: new Set(),
    tainted: new Set(),
    queue: Promise.resolve(),
    targets,
  })
  return sandbox
}

const matches = (pattern: string | RegExp, value: string) =>
  typeof pattern === "string"
    ? pattern === value
    : new RegExp(pattern.source, pattern.flags.replace("g", "")).test(value)

function allowed(target: StoreTarget, patterns: readonly TargetPattern[]): boolean {
  if (target.kind === "memory") return true
  return patterns.some(
    (p) =>
      (p.system === undefined || matches(p.system, target.system)) &&
      (p.endpoint === undefined || matches(p.endpoint, target.endpoint)) &&
      (p.names === undefined ||
        (target.names.length > 0 &&
          target.names.every((n) =>
            Array.isArray(p.names) ? p.names.includes(n) : matches(p.names as string | RegExp, n),
          ))),
  )
}

function checkStorage(targets: ReadonlyMap<string, StoreTarget>) {
  const claimed = new Map<
    StorageClaim["domain"],
    Map<string, { store: string; prefix: string }[]>
  >()
  for (const [store, target] of targets) {
    for (const { domain, partition, prefix = "" } of target.storage ?? []) {
      const partitions = claimed.get(domain) ?? new Map()
      claimed.set(domain, partitions)
      const registrations = partitions.get(partition) ?? []
      for (const other of registrations) {
        if (prefix.startsWith(other.prefix) || other.prefix.startsWith(prefix)) {
          const conflict =
            other.store === store
              ? `store ${JSON.stringify(store)} declares overlapping physical resources`
              : `stores ${JSON.stringify(other.store)} and ${JSON.stringify(store)} overlap in physical storage`
          throw new Error(`[seam] ${conflict}; register each resource once per sandbox`)
        }
      }
      registrations.push({ store, prefix })
      partitions.set(partition, registrations)
    }
  }
}

/**
 * @internal The connection guard (ADR 0017): every store's target must be
 * allowed before a run's first read or write. Checked once per sandbox; a
 * refusal stays a refusal.
 */
export function guard(sandbox: Sandbox): Promise<void> {
  const ledger = ledgerOf(sandbox)
  ledger.guard ??= (async () => {
    const checked = new Map<string, StoreTarget>()
    for (const [name, store] of Object.entries(sandbox.stores)) {
      let target: StoreTarget
      try {
        target = await store.target()
      } catch (cause) {
        throw new Error(
          `[seam] store "${name}": its target cannot be identified, so no run may use it`,
          { cause },
        )
      }
      if (allowed(target, ledger.targets)) {
        if (
          target.kind === "external" &&
          Object.keys(store.resources).length &&
          !target.storage?.length
        ) {
          throw new Error(
            `[seam] store ${JSON.stringify(name)} does not identify its physical resources; no run may use it`,
          )
        }
        checked.set(name, target)
        continue
      }
      const t = target as Extract<StoreTarget, { kind: "external" }>
      const what = `${t.system} at ${t.endpoint || "an unknown endpoint"}, ${t.names.length ? `names ${t.names.map((n) => JSON.stringify(n)).join(", ")}` : "no identifiable names"}`
      throw new Error(
        `[seam] store "${name}" is connected to ${what}, which the sandbox's targets do not allow. ` +
          (t.names.length
            ? 'Test targets are allowed by default when every name contains the word "test". ' +
              `If this one really is a test target, allow exactly its names: targets: [testTargets, { system: ${JSON.stringify(t.system)}, names: ${JSON.stringify(t.names)} }]. `
            : "A target without names needs an explicit pattern: " +
              `targets: [testTargets, { system: ${JSON.stringify(t.system)}, endpoint: ${JSON.stringify(t.endpoint)} }]. `) +
          "The guard catches mistakes; it does not replace separate credentials (ADR 0017).",
      )
    }
    checkStorage(checked)
  })()
  return ledger.guard
}

/** @internal */
export function ledgerOf(sandbox: Sandbox): SandboxLedger {
  const ledger = ledgers.get(sandbox)
  if (!ledger) throw new Error("[seam] not a sandbox created with createSandbox()")
  return ledger
}
