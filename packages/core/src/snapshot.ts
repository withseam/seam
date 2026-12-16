/**
 * Observations (DESIGN.md §10, ADR 0005). A snapshot is the only thing that
 * crosses from one run to the next. It holds facts: values written or read in
 * a run, each with its provenance, never declared expectations.
 */

import type { Manifest } from "./manifest.js"
import type { AnyResource, EntryHandle, FieldsOf } from "./schema.js"
import type { StoreAdapter, StoreRecord } from "./store.js"
import type { SeamValue } from "./values.js"

export type Provenance = "materialized" | "observed" | "carried"

/**
 * What a run can safely report (ADR 0011 §3). `satisfied` needs a proven
 * solution and every identity decided; `inconclusive` is never a pass.
 */
export type Verdict = "satisfied" | "violated" | "inconclusive"

export interface FieldObservation {
  readonly value: SeamValue
  readonly provenance: Provenance
}

export type SnapshotRead<T> =
  | { readonly status: "observed"; readonly value: T; readonly provenance: Provenance }
  | { readonly status: "absent" | "ambiguous" | "unobserved" | "secret" }

/**
 * An entry's identity in a satisfied run (ADR 0011 §2). Bound: every
 * solution gives it this resource, so its fields are observed. Ambiguous:
 * solutions disagree, so nothing about it leaves the run.
 */
export type EntryObservation =
  | {
      readonly identity: "bound"
      /** The run that observed it; earlier than the snapshot's run when carried. */
      readonly run: string
      readonly store: string
      readonly resource: string
      /** The resource's key values. */
      readonly location: StoreRecord
      readonly fields: Readonly<Record<string, FieldObservation>>
    }
  | {
      readonly identity: "ambiguous"
      readonly run: string
      readonly store: string
      readonly resource: string
      /** Never known: present only so reads need no narrowing. */
      readonly location?: undefined
      /** Always empty: a read yields undefined, so callers check or narrow. */
      readonly fields: Readonly<Record<string, undefined>>
    }

export interface Snapshot {
  readonly runId: string
  /** Only a satisfied snapshot holds entries, and only it is accepted as `before`. */
  readonly verdict: Verdict
  /** The name of the manifest the run was for, for people. */
  readonly manifest: string
  /** The manifest's unique id: what `before` is checked against. */
  readonly manifestId: string
  /** The sandbox the run observed. A snapshot never crosses sandboxes. */
  readonly sandbox: string
  /** The sandbox object's unique id: what `before` is checked against. */
  readonly sandboxId: string
  readonly entries: Readonly<Record<string, EntryObservation>>
  /** Read through the declaration handle. Its field types describe the adapter's values. */
  get<R extends AnyResource, K extends keyof FieldsOf<R> & string>(
    entry: EntryHandle<R>,
    field: K,
  ): SnapshotRead<FieldsOf<R>[K]>
}

/** Snapshots this process returned: only these are accepted as `before`. */
const issued = new WeakSet<Snapshot>()

export function isIssued(snapshot: Snapshot): boolean {
  return issued.has(snapshot)
}

export function freezeSnapshot(
  snapshot: Omit<Snapshot, "get">,
  manifest: Manifest,
  stores: Readonly<Record<string, StoreAdapter>>,
): Snapshot {
  const secrets = new Map<string, Set<string>>()
  for (const entry of Object.values(snapshot.entries)) {
    for (const field of Object.values(entry.fields)) Object.freeze(field)
    Object.freeze(entry.fields)
    if (entry.location) Object.freeze(entry.location)
    Object.freeze(entry)
    const secretFields = stores[entry.store]?.resources[entry.resource]?.secrets
    if (secretFields?.length) {
      const type = JSON.stringify([entry.store, entry.resource])
      if (!secrets.has(type)) secrets.set(type, new Set(secretFields))
    }
  }
  Object.freeze(snapshot.entries)

  const get: Snapshot["get"] = <R extends AnyResource, K extends keyof FieldsOf<R> & string>(
    handle: EntryHandle<R>,
    field: K,
  ): SnapshotRead<FieldsOf<R>[K]> => {
    const key = handle.key
    if (
      !Object.is(manifest.entries.get(key)?.declaration, handle) ||
      !Object.hasOwn(snapshot.entries, key)
    )
      return { status: "absent" }
    const entry = snapshot.entries[key]!
    if (entry.identity === "ambiguous") return { status: "ambiguous" }
    if (secrets.get(JSON.stringify([entry.store, entry.resource]))?.has(field))
      return { status: "secret" }
    const observation = Object.hasOwn(entry.fields, field) ? entry.fields[field] : undefined
    if (!observation) return { status: "unobserved" }
    return {
      status: "observed",
      value: observation.value as FieldsOf<R>[K],
      provenance: observation.provenance,
    }
  }
  const result = Object.defineProperty(snapshot, "get", { value: get }) as Snapshot
  issued.add(result)
  return Object.freeze(result)
}
