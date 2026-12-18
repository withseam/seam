/**
 * The store adapter protocol, as far as the core needs it today (ADR 0006).
 * Adapters do I/O and value mapping only: they receive and return
 * `SeamValue`s, and they never evaluate rules or compare values.
 */

import type { TimePrecision, ValueType } from "./rules.js"
import type { SeamValue } from "./values.js"

export type StoreRecord = Readonly<Record<string, SeamValue>>

/** The operations a resource supports. */
export interface ResourceCapabilities {
  readonly setup: boolean
  /** A partitioned resource needs concrete equalities on these key fields in every filter. */
  readonly discover: "all" | false | { readonly partition: readonly string[] }
  /** Can conditionally delete a setup-owned insertion using its private token. */
  readonly cleanup?: true
}

export interface ResourceSpec {
  readonly capabilities: ResourceCapabilities
  /** Fields that identify a resource. Its location is their values. */
  readonly key: readonly string[]
  /** Fields the store assigns when the manifest marks them `generated()`. */
  readonly generated?: readonly string[]
  /** Fields that must be supplied when creating a fixture. Verification may omit them. */
  readonly requiredOnSetup?: readonly string[]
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

/** Part of a physical store that a registration can read or write. */
export interface StorageClaim {
  /** Compare objects by identity and strings by value. Never include credentials. */
  readonly domain: string | object
  /** A table, bucket, or other partition in the domain; equal names can overlap. */
  readonly partition: string
  /** Omit for the whole partition. Nested prefixes overlap. */
  readonly prefix?: string
}

/**
 * What an adapter is connected to (ADR 0017). `names` lists every namespace
 * the adapter can read or write (a database, a project, buckets), asked from
 * the server where it can tell; empty when the adapter cannot identify them.
 */
export type StoreTarget =
  | { readonly kind: "memory"; readonly storage?: readonly StorageClaim[] }
  | {
      readonly kind: "external"
      readonly system: string
      /** Where the client is configured to connect; never resolved. */
      readonly endpoint: string
      readonly names: readonly string[]
      /** Known physical resources, independently of logical store names. */
      readonly storage: readonly StorageClaim[]
    }

export type OwnedCleanupOutcome = "deleted" | "gone" | "not-owned"

export interface StoreAdapter {
  readonly resources: Readonly<Record<string, ResourceSpec>>
  /** What the adapter is connected to, for the sandbox's connection guard. */
  target(): Promise<StoreTarget>
  /**
   * Writes a resource and returns it as stored, generated fields included.
   * For a resource that supports cleanup, invoke `recordOwnership` once with
   * the opaque token of the newly created resource, before any later work
   * that could fail. Never report a matched, replaced or existing resource.
   */
  materialize(
    resource: string,
    values: StoreRecord,
    recordOwnership?: (token: object) => void,
  ): Promise<StoreRecord>
  /**
   * Conditionally deletes the original insertion identified by this token,
   * without affecting other resources. Checking ownership and deleting must
   * be one atomic operation. `gone` proves the original insertion is absent;
   * `not-owned` leaves it unresolved. I/O failures reject.
   */
  cleanup?(resource: string, token: object): Promise<OwnedCleanupOutcome>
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
