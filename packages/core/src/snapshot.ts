/**
 * Observations (DESIGN.md §10, ADR 0005). A snapshot is the only thing that
 * crosses from one run to the next. It holds facts: values written or read in
 * a run, each with its provenance, never declared expectations.
 */

import type { Record_ } from "./store.js"
import type { SeamValue } from "./values.js"

export type Provenance = "materialized" | "observed" | "carried"
export type Outcome = "materialized" | "verified" | "failed" | "unbound"

export interface FieldObservation {
  readonly value: SeamValue
  readonly provenance: Provenance
}

export interface EntryObservation {
  readonly outcome: Outcome
  /** The run that established the outcome; earlier than the snapshot's run when carried. */
  readonly run: string
  readonly store: string
  readonly resource: string
  /** The resource's key values, when the entry is located. */
  readonly location?: Record_
  readonly fields: Readonly<Record<string, FieldObservation>>
}

export interface Snapshot {
  readonly runId: string
  readonly passed: boolean
  readonly lineage: string
  /** The name of the manifest the run was for, for people. */
  readonly manifest: string
  /** The manifest's unique id: what preconditions are checked against. */
  readonly manifestId: string
  /** The sandbox the run observed. A snapshot never crosses sandboxes. */
  readonly sandbox: string
  /** The sandbox object's unique id: what preconditions are checked against. */
  readonly sandboxId: string
  readonly entries: Readonly<Record<string, EntryObservation>>
}

export function freezeSnapshot(snapshot: Snapshot): Snapshot {
  for (const entry of Object.values(snapshot.entries)) {
    for (const field of Object.values(entry.fields)) Object.freeze(field)
    Object.freeze(entry.fields)
    Object.freeze(entry)
  }
  Object.freeze(snapshot.entries)
  return Object.freeze(snapshot)
}
