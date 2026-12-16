/**
 * Manifests and their composition (DESIGN.md §5). A manifest is its parent plus a
 * new layer. Every field and constraint remembers the layer that wrote it,
 * which decides what a `before` snapshot carries and pins (§9).
 */

import { Expr, GeneratedExpr, refsOf, toExpr } from "./expr.js"
import type { EntryFields, EntryHandle, FieldConditions, Resource, Untyped } from "./schema.js"

export interface FieldDef {
  readonly expr: Expr
  /** Index into `Manifest.layers` of the layer that wrote the field. */
  readonly layer: number
}

export interface EntryDef {
  readonly key: string
  readonly store: string
  readonly resource: string
  readonly fields: ReadonlyMap<string, FieldDef>
  /** Layers that added or changed the entry. */
  readonly touched: readonly number[]
}

export interface ConstraintDef {
  readonly kind: "complete" | "absent"
  readonly store: string
  readonly resource: string
  readonly where: ReadonlyMap<string, Expr>
  readonly layer: number
}

export interface RemovalDef {
  readonly entry: EntryDef
  readonly layer: number
}

export interface ManifestBuilder {
  /** Declares a new entry and returns its handle. */
  entry<R extends Resource>(key: string, resource: R, fields: EntryFields<R>): EntryHandle<R>
  /** Changes fields of an inherited entry. */
  update<R extends Resource>(entry: EntryHandle<R>, fields: FieldConditions<R>): void
  /** Removes an inherited entry: the resource must no longer exist. */
  remove(entry: EntryHandle): void
  /** The resources matching `where` are exactly the manifest's entries among them. */
  complete<R extends Resource>(resource: R, where: FieldConditions<R>): void
  /** No resource matches `where`. */
  absent<R extends Resource>(resource: R, where: FieldConditions<R>): void
  /**
   * The handle of an entry a parent manifest declared, for a parent that did
   * not return it. Given a resource, the entry must be of that resource; the
   * check is made here, when the manifest is defined.
   */
  inherited(key: string): EntryHandle<Resource<Untyped, string>>
  inherited<R extends Resource>(key: string, resource: R): EntryHandle<R>
}

/** The entry handles a manifest's definition returns, for references and child manifests. */
export type Handles = { readonly [key: string]: EntryHandle }

export class Manifest<H extends Handles = Handles> {
  /** Names of the layers from the root to this manifest. */
  readonly layers: readonly string[]
  /**
   * Unique ids of the layers from the root to this manifest. Names are for
   * people; ids identify a manifest, so a sibling that reuses an ancestor's name
   * is never mistaken for it.
   */
  readonly ancestry: readonly string[]

  /** This manifest's unique id. */
  get id(): string {
    return this.ancestry[this.ancestry.length - 1]!
  }

  private constructor(
    readonly name: string,
    layers: readonly string[],
    ancestry: readonly string[],
    readonly entries: ReadonlyMap<string, EntryDef>,
    readonly removals: ReadonlyMap<string, RemovalDef>,
    readonly constraints: readonly ConstraintDef[],
    /** The handles the definition returned. */
    readonly handles: H,
  ) {
    this.layers = Object.freeze([...layers])
    this.ancestry = Object.freeze([...ancestry])
    Object.freeze(this)
  }

  /** @internal */
  static define<R>(name: string, build: (s: ManifestBuilder) => R): Manifest<HandlesOf<R>> {
    return Manifest.compose(name, [], [], new Map(), new Map(), [], {}, build) as never
  }

  /** A child manifest: this manifest plus a delta. */
  extend<R>(
    name: string,
    build: (s: ManifestBuilder, inherited: H) => R,
  ): Manifest<H & HandlesOf<R>> {
    if (this.layers.includes(name))
      throw new Error(`[seam] manifest "${name}" is already one of its ancestors`)
    return Manifest.compose(
      name,
      this.layers,
      this.ancestry,
      this.entries,
      this.removals,
      this.constraints,
      this.handles,
      build,
    ) as never
  }

  private static compose(
    name: string,
    parentLayers: readonly string[],
    parentAncestry: readonly string[],
    parentEntries: ReadonlyMap<string, EntryDef>,
    parentRemovals: ReadonlyMap<string, RemovalDef>,
    parentConstraints: readonly ConstraintDef[],
    parentHandles: Handles,
    build: (s: ManifestBuilder, inherited: never) => unknown,
  ): Manifest {
    const layer = parentLayers.length
    const entries = new Map(parentEntries)
    const removals = new Map(parentRemovals)
    const constraints = [...parentConstraints]
    const at = (key: string) => `[seam] manifest "${name}", entry "${key}"`
    const toFields = (key: string, fields: Record<string, unknown>) =>
      new Map(
        Object.entries(fields).map(([field, value]) => [
          field,
          Object.freeze({ expr: toExpr(value, `${key}.${field}`), layer }),
        ]),
      )
    const toWhere = (where: Record<string, unknown>) =>
      new Map(Object.entries(where).map(([field, value]) => [field, toExpr(value, field)]))
    // The builder is closed once the callback returns: a published manifest
    // never changes. Use extend() for a new layer.
    let open = true
    const guard = () => {
      if (!open)
        throw new Error(`[seam] manifest "${name}" is already defined; use extend() to change it`)
    }
    const inherited = (key: string, method: string) => {
      if (!parentEntries.has(key)) {
        throw new Error(`${at(key)}: ${method}() needs an entry inherited from a parent manifest`)
      }
    }
    const freezeEntry = (entry: EntryDef): EntryDef =>
      Object.freeze({ ...entry, touched: Object.freeze([...entry.touched]) })

    const handleOf = (key: string, store: string, resource: string): EntryHandle => {
      const handle = Object.freeze({ key, store, resource })
      issued.add(handle)
      return handle
    }
    const keyOf = (entry: EntryHandle, method: string): string => {
      if (typeof entry?.key !== "string")
        throw new Error(`[seam] manifest "${name}": ${method}() needs an entry handle`)
      return entry.key
    }
    const builder: ManifestBuilder = {
      entry(key, { store, resource }, fields) {
        guard()
        if (entries.has(key) || removals.has(key)) throw new Error(`${at(key)}: already declared`)
        entries.set(
          key,
          freezeEntry({
            key,
            store,
            resource,
            fields: toFields(key, fields as Record<string, unknown>),
            touched: [layer],
          }),
        )
        return handleOf(key, store, resource)
      },
      update(handle, fields) {
        guard()
        const key = keyOf(handle, "update")
        inherited(key, "update")
        const entry = entries.get(key)
        if (!entry) throw new Error(`${at(key)}: update() needs an inherited entry`)
        entries.set(
          key,
          freezeEntry({
            ...entry,
            fields: new Map([...entry.fields, ...toFields(key, fields as Record<string, unknown>)]),
            touched: entry.touched.includes(layer) ? entry.touched : [...entry.touched, layer],
          }),
        )
      },
      remove(handle) {
        guard()
        const key = keyOf(handle, "remove")
        inherited(key, "remove")
        const entry = entries.get(key)
        if (!entry) throw new Error(`${at(key)}: remove() needs an inherited entry`)
        entries.delete(key)
        removals.set(key, Object.freeze({ entry, layer }))
      },
      complete({ store, resource }, where) {
        guard()
        constraints.push(
          Object.freeze({
            kind: "complete",
            store,
            resource,
            where: toWhere(where as Record<string, unknown>),
            layer,
          }),
        )
      },
      absent({ store, resource }, where) {
        guard()
        constraints.push(
          Object.freeze({
            kind: "absent",
            store,
            resource,
            where: toWhere(where as Record<string, unknown>),
            layer,
          }),
        )
      },
      inherited(key: string, resource?: Resource): EntryHandle {
        guard()
        const entry = parentEntries.get(key)
        if (!entry)
          throw new Error(`${at(key)}: inherited() needs an entry a parent manifest declared`)
        if (resource && (resource.store !== entry.store || resource.resource !== entry.resource)) {
          throw new Error(
            `${at(key)}: declared as ${entry.store}.${entry.resource}, not ${resource.store}.${resource.resource}`,
          )
        }
        return handleOf(key, entry.store, entry.resource)
      },
    } as ManifestBuilder
    const returned = build(builder, parentHandles as never)
    open = false
    const handles: Handles = Object.freeze({ ...parentHandles, ...handlesIn(name, returned) })

    for (const entry of entries.values()) {
      if ([...entry.fields.values()].every((field) => field.expr instanceof GeneratedExpr)) {
        throw new Error(
          `${at(entry.key)}: every field is generated, so nothing can locate the resource`,
        )
      }
      for (const field of entry.fields.values()) checkRefs(field.expr, entries, at(entry.key))
    }
    for (const constraint of constraints) {
      for (const expr of constraint.where.values()) {
        checkRefs(
          expr,
          entries,
          `[seam] manifest "${name}", ${constraint.kind} ${constraint.resource}`,
        )
        if (expr instanceof GeneratedExpr) {
          throw new Error(`[seam] manifest "${name}": generated() is not a constraint`)
        }
      }
    }
    return new Manifest(
      name,
      [...parentLayers, name],
      [...parentAncestry, `manifest-${crypto.randomUUID()}`],
      new FrozenMap([...entries].map(([k, e]) => [k, sealEntry(e)] as const)),
      new FrozenMap(
        [...removals].map(
          ([k, r]) => [k, Object.freeze({ ...r, entry: sealEntry(r.entry) })] as const,
        ),
      ),
      Object.freeze(constraints.map((c) => Object.freeze({ ...c, where: new FrozenMap(c.where) }))),
      handles,
    )
  }
}

/**
 * A read-only view: a published manifest never changes. The storage is
 * private and the view is not a Map, so no Map method can reach it.
 */
class FrozenMap<K, V> implements ReadonlyMap<K, V> {
  readonly #map: Map<K, V>
  constructor(entries: Iterable<readonly [K, V]>) {
    this.#map = new Map(entries)
    Object.freeze(this)
  }
  get size() {
    return this.#map.size
  }
  get(key: K) {
    return this.#map.get(key)
  }
  has(key: K) {
    return this.#map.has(key)
  }
  forEach(fn: (value: V, key: K, map: ReadonlyMap<K, V>) => void, thisArg?: unknown) {
    this.#map.forEach((value, key) => fn.call(thisArg, value, key, this))
  }
  entries() {
    return this.#map.entries()
  }
  keys() {
    return this.#map.keys()
  }
  values() {
    return this.#map.values()
  }
  [Symbol.iterator]() {
    return this.#map[Symbol.iterator]()
  }
}

const sealEntry = (entry: EntryDef): EntryDef =>
  Object.freeze({ ...entry, fields: new FrozenMap(entry.fields) })

function checkRefs(expr: Expr, entries: ReadonlyMap<string, EntryDef>, where: string): void {
  for (const ref of refsOf(expr)) {
    if (!entries.has(ref.entry)) {
      throw new Error(
        `${where}: ref("${ref.entry}", "${ref.field}") targets no entry of this manifest`,
      )
    }
  }
}

/**
 * What a definition returned, as handles: an object of entry handles; nothing
 * for anything else (a concise arrow that returns one handle or nothing).
 */
export type HandlesOf<R> = R extends Handles ? R : {}

const issued = new WeakSet<object>()
const isHandle = (value: unknown): value is EntryHandle =>
  typeof value === "object" && value !== null && issued.has(value)

function handlesIn(name: string, returned: unknown): Handles {
  if (returned === undefined || isHandle(returned)) return {}
  if (typeof returned !== "object" || returned === null || Array.isArray(returned))
    throw new Error(
      `[seam] manifest "${name}": a definition returns nothing or an object of entry handles`,
    )
  for (const [key, value] of Object.entries(returned)) {
    if (!isHandle(value))
      throw new Error(`[seam] manifest "${name}": returned "${key}" is not an entry handle`)
  }
  return returned as Handles
}

export function defineManifest<R>(
  name: string,
  build: (s: ManifestBuilder) => R,
): Manifest<HandlesOf<R>> {
  return Manifest.define(name, build)
}
