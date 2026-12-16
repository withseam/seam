/**
 * The store adapter protocol, as far as the core needs it today (ADR 0006).
 * Adapters do I/O and value mapping only: they receive and return
 * `SeamValue`s, and they never evaluate rules or compare values.
 */

import type { TimePrecision, ValueType } from "./rules.js"
import type { SeamValue } from "./values.js"

export type StoreRecord = Readonly<Record<string, SeamValue>>

/** The writes and exhaustive reads a resource supports. */
export interface ResourceCapabilities {
  readonly setup: boolean
  /** A partitioned resource needs concrete equalities on these key fields in every filter. */
  readonly discover: "all" | false | { readonly partition: readonly string[] }
}

export interface ResourceSpec {
  readonly capabilities: ResourceCapabilities
  /** Fields that identify a resource. Its location is their values. */
  readonly key: readonly string[]
  /** Fields the store assigns when the manifest marks them `generated()`. */
  readonly generated?: readonly string[]
  /** Time precision of instant fields, used by rules that judge time. */
  readonly precision?: Readonly<Record<string, TimePrecision>>
  /**
   * The resource's fields and their value types, when the store knows them.
   * With fields declared, binding a manifest rejects unknown fields and
   * literals, rules or references of another type, before any I/O.
   */
  readonly fields?: Readonly<Record<string, FieldSpec>>
  /**
   * `persistent` (default): state that setup can reconstruct and verification
   * reads as it is now. `event`: something that happened (a sent message, a
   * published event). An event satisfies a verification only if it occurred
   * inside the run's window and setup did not create it.
   */
  readonly kind?: "persistent" | "event"
  /** For events: the field holding when the event occurred (an instant). */
  readonly occurredAt?: string
  /**
   * Fields the store accepts but never returns, such as passwords. Setup
   * writes them; verification asks the adapter to check them (`checkSecret`).
   * They never appear in observations.
   */
  readonly secrets?: readonly string[]
}

/** `json` accepts any JSON value: null, booleans, strings, numbers, objects, arrays. */
export type FieldType = ValueType | "json"

export interface FieldSpec {
  readonly type: FieldType
  readonly nullable: boolean
}

/** A conjunction of equalities. An empty filter matches every resource. */
export type Filter = Readonly<Record<string, SeamValue>>

/**
 * What an adapter is connected to (ADR 0017). `names` lists every namespace
 * the adapter can read or write (a database, a project, buckets), asked from
 * the server where it can tell; empty when the adapter cannot identify them.
 */
export type StoreTarget =
  | { readonly kind: "memory" }
  | {
      readonly kind: "external"
      readonly system: string
      /** Where the client is configured to connect; never resolved. */
      readonly endpoint: string
      readonly names: readonly string[]
    }

export interface StoreAdapter {
  readonly resources: Readonly<Record<string, ResourceSpec>>
  /** What the adapter is connected to, for the sandbox's connection guard. */
  target(): Promise<StoreTarget>
  /** Writes a resource and returns it as stored, generated fields included. */
  materialize(resource: string, values: StoreRecord): Promise<StoreRecord>
  /**
   * The resources of the type that match at least one filter. An adapter may
   * return more (a filter it cannot push down, such as equality on a JSON
   * column, may be dropped): the core evaluates every constraint itself.
   */
  discover(resource: string, filters: readonly Filter[]): Promise<StoreRecord[]>
  /** Whether the resource at `location` holds `value` in a secret field. */
  checkSecret?(
    resource: string,
    location: StoreRecord,
    field: string,
    value: SeamValue,
  ): Promise<boolean>
}
