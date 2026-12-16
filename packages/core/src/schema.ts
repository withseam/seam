/**
 * Typed resource handles (ADR 0018). A store's resource types are described
 * once, by a schema package (seam-drizzle from Drizzle tables, an adapter for
 * its fixed resources) or by hand, and become handles that a manifest names
 * instead of strings. Handles carry the field types at the type level only:
 * at run time a handle is a store name and a resource name, and every check
 * the types make is made again when a manifest is bound to a store.
 */

import type { Expr, GeneratedExpr } from "./expr.js"
import type { Bytes, Instant, SeamValue } from "./values.js"

/** Field name to value type; a nullable field includes `null`. */
export type FieldTypes = { readonly [field: string]: SeamValue }

declare const typesBrand: unique symbol

/** A resource type before it belongs to a store: its fields and generated fields. */
export interface ResourceType<F extends object = FieldTypes, G extends keyof F = keyof F> {
  /** The store's own name for the resource (a table name), when it differs from the key. */
  readonly name?: string
  /** Phantom. */
  readonly [typesBrand]?: { readonly fields: F; readonly generated: G }
}

/**
 * Declares a resource type by hand, for stores no schema package describes:
 * `resourceType<{ id: number; name: string | null }, "id">()`.
 */
// The constraint is per key, so an interface works as well as a type literal.
export function resourceType<
  F extends { readonly [K in keyof F]: SeamValue },
  G extends keyof F = never,
>(name?: string): ResourceType<F, G> {
  return Object.freeze(name === undefined ? {} : { name })
}

/**
 * A resource of a store, as a manifest names it. Without type arguments it
 * stands for any resource (the builder's constraint), typed or not.
 */
export interface Resource<
  // oxlint-disable-next-line no-explicit-any -- "any resource" must accept interfaces too
  F extends object = any,
  // oxlint-disable-next-line no-explicit-any
  G extends keyof F = any,
  S extends string = string,
> {
  readonly store: S
  readonly resource: string
  readonly [typesBrand]?: { readonly fields: F; readonly generated: G }
}

/** A store's resource handles, keyed as the schema keys them. */
export type Store<S extends string, T> = {
  readonly [K in keyof T]: T[K] extends ResourceType<infer F, infer G>
    ? Resource<F, G, S>
    : undefined
}

/**
 * The handles of a store named `name` in the sandbox. A manifest that uses
 * them works with any sandbox that registers a matching adapter under `name`.
 */
// T is not constrained to resource types: a constraint would make the
// compiler expand every resource type of a large schema up front, and each
// is needed only when a manifest names it (ADR 0018, type-checking cost).
export function defineStore<const S extends string, T extends object>(
  name: S,
  types: T,
): Store<S, T> {
  return Object.freeze(
    Object.fromEntries(
      Object.entries(types as Record<string, ResourceType>).map(([key, type]) => [
        key,
        Object.freeze({ store: name, resource: type.name ?? key }),
      ]),
    ),
  ) as Store<S, T>
}

/** Fields of a resource no schema describes: any name, any value type. */
export type Untyped = { readonly [field: string]: SeamValue }

/** A handle without types, for stores that cannot describe theirs statically. */
export function resource<const S extends string>(
  store: S,
  name: string,
): Resource<Untyped, string, S> {
  return Object.freeze({ store, resource: name })
}

/** A declared entry: names it in references, updates and removals. */
export interface EntryHandle<R extends Resource = Resource> {
  readonly key: string
  readonly store: R["store"]
  readonly resource: string
  /** Phantom. */
  readonly [typesBrand]?: R
}

export type FieldsOf<R> = R extends Resource<infer F, infer _G> ? F : never
export type GeneratedOf<R> = R extends Resource<infer _F, infer G> ? G : never

/**
 * What a field accepts: its value, an expression of its type, and the
 * JavaScript forms a literal normalizes from (`Date`, `Uint8Array`).
 */
export type Input<T> =
  | T
  | Expr<T>
  | (Instant extends T ? Date : never)
  | (Bytes extends T ? Uint8Array : never)

/** An entry's fields; `generated()` only where the store generates. */
export type EntryFields<R extends Resource> = {
  readonly [K in keyof FieldsOf<R>]?:
    | Input<FieldsOf<R>[K]>
    | (K extends GeneratedOf<R> ? GeneratedExpr : never)
}

/** Fields of an update, or of a scope's condition: no `generated()`. */
export type FieldConditions<R extends Resource> = {
  readonly [K in keyof FieldsOf<R>]?: Input<FieldsOf<R>[K]>
}
