/**
 * Manifests and their composition (DESIGN.md §5). A manifest is its parent plus a
 * new layer. Every field and constraint remembers the layer that wrote it,
 * which decides what a `before` snapshot carries and pins (§9).
 */

import { Expr, GeneratedExpr, refsOf, toExpr } from "./expr.js"
import type { AnyResource, EntryFields, EntryHandle, FieldConditions, Resource } from "./schema.js"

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
  /**
   * The handle issued when the entry was declared. It identifies the
   * declaration: inherited entries keep it, and only it names the entry.
   */
  readonly declaration: EntryHandle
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
  entry<R extends AnyResource>(key: string, resource: R, fields: EntryFields<R>): EntryHandle<R>
  /** Changes fields of an inherited entry. */
  // generated() re-declares a generated value in this layer (ADR 0013).
  update<R extends AnyResource>(entry: EntryHandle<R>, fields: EntryFields<R>): void
  /** Removes an inherited entry: the resource must no longer exist. */
  remove(entry: EntryHandle<AnyResource>): void
  /** The resources matching `where` are exactly the manifest's entries among them. */
  complete<R extends AnyResource>(resource: R, where: FieldConditions<R>): void
  /** No resource matches `where`. */
  absent<R extends AnyResource>(resource: R, where: FieldConditions<R>): void
  /**
   * The handle of an entry a parent manifest declared, for a parent that did
   * not publish it. The entry must be of `resource`; checked here, when the
   * manifest is defined.
   */
  inherited<R extends AnyResource>(key: string, resource: R): EntryHandle<R>
}

/** The entry handles a manifest's definition returns, for references and child manifests. */
export type Handles = Readonly<Record<PropertyKey, EntryHandle<AnyResource>>>

/** What a definition may return: nothing, one handle, or an object of handles. */
export type Definition = Handles | EntryHandle<AnyResource> | void | undefined

const issued = new WeakSet<Manifest>()

/** A different copy of Core has different expression classes. */
export function isIssuedManifest(manifest: Manifest): boolean {
  return issued.has(manifest)
}

export class Manifest<H extends Handles = {}> {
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
    issued.add(this)
    Object.freeze(this)
  }

  /** @internal */
  static define<R extends Definition>(
    name: string,
    build: (s: ManifestBuilder) => R,
  ): Manifest<HandlesOf<R>> {
    return Manifest.compose(
      name,
      [],
      [],
      new Map(),
      new Map(),
      [],
      Object.freeze({}),
      build,
    ) as never
  }

  /** A child manifest: this manifest plus a delta. */
  extend<R extends Definition>(
    name: string,
    build: (s: ManifestBuilder) => R,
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
    build: (s: ManifestBuilder) => unknown,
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

    /** The live entry `handle` declared, if this manifest holds that declaration. */
    const declared = (handle: EntryHandle<AnyResource>, method: string): EntryDef => {
      const entry = typeof handle?.key === "string" ? entries.get(handle.key) : undefined
      if (!entry || entry.declaration !== handle)
        throw new Error(
          `[seam] manifest "${name}": ${method}() got a handle not declared by this manifest ` +
            "(another manifest's entry, a removed entry, or a copy)",
        )
      return entry
    }
    const builder: ManifestBuilder = {
      entry(key, { store, resource }, fields) {
        guard()
        if (entries.has(key) || removals.has(key)) throw new Error(`${at(key)}: already declared`)
        const declaration: EntryHandle = Object.freeze({ key, store, resource })
        entries.set(
          key,
          freezeEntry({
            key,
            store,
            resource,
            fields: toFields(key, fields as Record<string, unknown>),
            declaration,
            touched: [layer],
          }),
        )
        return declaration
      },
      update(handle, fields) {
        guard()
        const entry = declared(handle, "update")
        const key = entry.key
        inherited(key, "update")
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
        const entry = declared(handle, "remove")
        const key = entry.key
        inherited(key, "remove")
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
      inherited(key: string, resource: Resource): EntryHandle {
        guard()
        const entry = parentEntries.get(key)
        if (!entry || !entries.has(key))
          throw new Error(`${at(key)}: inherited() needs a live entry a parent manifest declared`)
        if (resource?.store !== entry.store || resource.resource !== entry.resource) {
          throw new Error(
            `${at(key)}: declared as ${entry.store}.${entry.resource}, not ${resource?.store}.${resource?.resource}`,
          )
        }
        return entry.declaration
      },
    } as ManifestBuilder
    const returned = build(builder)
    open = false
    const handles = publish(name, returned, parentHandles, entries)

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
    const entry = entries.get(ref.entry)
    if (!entry) {
      throw new Error(
        `${where}: a reference to "${ref.entry}" names no live entry of this manifest (removed, or never declared)`,
      )
    }
    if (entry.declaration !== ref.declaration) {
      throw new Error(
        `${where}: a reference to "${ref.entry}.${ref.field}" uses a handle not declared by this manifest ` +
          "(another manifest's entry of that key, or a copy)",
      )
    }
  }
}

/**
 * What a definition returned, as handles: an object of entry handles; nothing
 * for anything else (a concise arrow that returns one handle or nothing).
 */
export type HandlesOf<R> = R extends Handles ? R : {}

/**
 * The handles a manifest publishes: its parent's, plus those its definition
 * returned. A returned handle must name a live entry of this manifest, and a
 * name the parent publishes keeps its handle.
 */
function publish(
  name: string,
  returned: unknown,
  parent: Handles,
  entries: ReadonlyMap<string, EntryDef>,
): Handles {
  const live = (value: unknown): value is EntryHandle =>
    typeof value === "object" &&
    value !== null &&
    entries.get((value as EntryHandle).key)?.declaration === value
  // A concise arrow may return nothing or the one handle it declared.
  if (returned === undefined || live(returned)) return parent
  // A plain object only: a promise (an async definition) or another class
  // instance would publish nothing while entries declared later are lost.
  const prototype =
    typeof returned === "object" && returned !== null ? Object.getPrototypeOf(returned) : undefined
  // The definition error is synchronous. Its rejected promise must not also escape the caller.
  if (returned instanceof Promise) void returned.catch(() => {})
  if (prototype !== Object.prototype && prototype !== null)
    throw new Error(
      `[seam] manifest "${name}": a definition must be synchronous and return nothing, an entry handle or a plain object of entry handles` +
        (typeof (returned as { then?: unknown })?.then === "function"
          ? " (it returned a promise)"
          : ""),
    )
  const handles: Record<PropertyKey, EntryHandle<AnyResource>> = { ...parent }
  for (const key of Reflect.ownKeys(returned as object)) {
    const value = (returned as Record<PropertyKey, unknown>)[key]
    if (!live(value))
      throw new Error(
        `[seam] manifest "${name}": "${String(key)}" is not an entry handle declared by this manifest`,
      )
    if (Object.hasOwn(parent, key) && parent[key] !== value)
      throw new Error(`[seam] manifest "${name}": a parent already publishes "${String(key)}"`)
    // defineProperty: a name like __proto__ stays an own property.
    Object.defineProperty(handles, key, { value, enumerable: true })
  }
  return Object.freeze(handles)
}

export function defineManifest<R extends Definition>(
  name: string,
  build: (s: ManifestBuilder) => R,
): Manifest<HandlesOf<R>> {
  return Manifest.define(name, build)
}
