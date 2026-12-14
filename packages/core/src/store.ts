/**
 * The store adapter protocol, as far as the core needs it today (ADR 0006).
 * Adapters do I/O and value mapping only: they receive and return
 * `SeamValue`s, and they never evaluate rules or compare values.
 */

import type { TimePrecision } from "./rules.js"
import type { SeamValue } from "./values.js"

export type Record_ = Readonly<Record<string, SeamValue>>

export interface ResourceSpec {
  /** Fields that identify a resource. Its location is their values. */
  readonly key: readonly string[]
  /** Fields the store assigns when the manifest marks them `generated()`. */
  readonly generated?: readonly string[]
  /** Time precision of instant fields, used by rules that judge time. */
  readonly precision?: Readonly<Record<string, TimePrecision>>
}

/** A conjunction of equalities. An empty filter matches every resource. */
export type Filter = Readonly<Record<string, SeamValue>>

export interface StoreAdapter {
  readonly resources: Readonly<Record<string, ResourceSpec>>
  /** Writes a resource and returns it as stored, generated fields included. */
  materialize(resource: string, values: Record_): Promise<Record_>
  /** Every resource of the type that matches at least one filter. */
  discover(resource: string, filters: readonly Filter[]): Promise<Record_[]>
}
