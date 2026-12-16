import type { SandboxLedger } from "./sandbox.js"
import type { StoreAdapter } from "./store.js"

type Gone = "deleted" | "gone"

type CleanupStatus =
  | { readonly status: Gone | "unsupported" | "unconfirmed" | "not-owned" }
  | { readonly status: "blocked"; readonly blockedBy: readonly string[] }
  | { readonly status: "failed"; readonly cause: unknown }

export type CleanupItem = CleanupStatus & {
  readonly entry: string
  readonly store: string
  readonly resource: string
}

export interface CleanupResult {
  /** Every attempted write was deleted or is known to be gone. */
  readonly complete: boolean
  readonly items: readonly CleanupItem[]
}

/** @internal An attempt in setup order, including writes with an unknown outcome. */
export interface CleanupWrite {
  readonly entry: string
  readonly store: string
  readonly resource: string
  readonly dependencies: ReadonlySet<string>
  readonly remove?: StoreAdapter["cleanup"]
  returned: boolean
  ownership?: object
  done?: true
}

const receipts = new WeakMap<
  object,
  { readonly owner: SandboxLedger; readonly writes: readonly CleanupWrite[] }
>()

/** @internal Attach private capabilities to the original setup result or error. */
export function retainCleanup<T extends object>(
  source: T,
  owner: SandboxLedger,
  writes: readonly CleanupWrite[],
): T {
  receipts.set(source, { owner, writes })
  return source
}

async function remove(write: CleanupWrite, blockedBy: readonly string[]): Promise<CleanupStatus> {
  if (write.done) return { status: "gone" }
  if (!write.remove) return { status: write.returned ? "unsupported" : "unconfirmed" }
  if (!write.ownership) return { status: "unconfirmed" }
  if (blockedBy.length) return { status: "blocked", blockedBy: Object.freeze(blockedBy) }
  try {
    const status = await write.remove(write.resource, write.ownership)
    if (status === "deleted" || status === "gone") write.done = true
    else if (status !== "not-owned") throw new Error("[seam] invalid adapter cleanup outcome")
    return { status }
  } catch (cause) {
    return { status: "failed", cause }
  }
}

/** @internal The caller serializes this with setup and verification on the same sandbox. */
export async function cleanup(owner: SandboxLedger, source: object): Promise<CleanupResult> {
  const receipt = receipts.get(source)
  if (!receipt) throw new Error("[seam] cleanup requires an original setup snapshot or SetupError")
  if (receipt.owner !== owner) throw new Error("[seam] cleanup receipt is from another sandbox")

  const items: CleanupItem[] = []
  const blockers = new Map<string, string[]>()
  let complete = true
  for (const write of [...receipt.writes].reverse()) {
    const result = await remove(write, blockers.get(write.entry) ?? [])
    items.push(
      Object.freeze({
        entry: write.entry,
        store: write.store,
        resource: write.resource,
        ...result,
      }),
    )
    if (result.status === "deleted" || result.status === "gone") continue
    complete = false
    for (const dependency of write.dependencies) {
      const entries = blockers.get(dependency) ?? []
      entries.push(write.entry)
      blockers.set(dependency, entries)
    }
  }
  return Object.freeze({ complete, items: Object.freeze(items) })
}
