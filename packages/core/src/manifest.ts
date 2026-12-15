/**
 * Manifests and their composition (DESIGN.md §5). A manifest is its parent plus a
 * delta. Every field and constraint remembers the layer that wrote it, which
 * drives precondition inheritance and delta verification (§9).
 */

import { Expr, GeneratedExpr, refsOf, toExpr } from "./expr.js"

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
  /** Declares a new entry. */
  entry(key: string, store: string, resource: string, fields: Record<string, unknown>): void
  /** Changes fields of an inherited entry. */
  update(key: string, fields: Record<string, unknown>): void
  /** Removes an inherited entry: the resource must no longer exist. */
  remove(key: string): void
  /** The resources matching `where` are exactly the manifest's entries among them. */
  complete(store: string, resource: string, where: Record<string, unknown>): void
  /** No resource matches `where`. */
  absent(store: string, resource: string, where: Record<string, unknown>): void
}

export class Manifest {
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
  ) {
    this.layers = Object.freeze([...layers])
    this.ancestry = Object.freeze([...ancestry])
    Object.freeze(this)
  }

  /** @internal */
  static define(name: string, build: (s: ManifestBuilder) => void): Manifest {
    return Manifest.compose(name, [], [], new Map(), new Map(), [], build)
  }

  /** A child manifest: this manifest plus a delta. */
  extend(name: string, build: (s: ManifestBuilder) => void): Manifest {
    if (this.layers.includes(name))
      throw new Error(`[seam] manifest "${name}" is already one of its ancestors`)
    return Manifest.compose(
      name,
      this.layers,
      this.ancestry,
      this.entries,
      this.removals,
      this.constraints,
      build,
    )
  }

  private static compose(
    name: string,
    parentLayers: readonly string[],
    parentAncestry: readonly string[],
    parentEntries: ReadonlyMap<string, EntryDef>,
    parentRemovals: ReadonlyMap<string, RemovalDef>,
    parentConstraints: readonly ConstraintDef[],
    build: (s: ManifestBuilder) => void,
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

    build({
      entry(key, store, resource, fields) {
        guard()
        if (entries.has(key) || removals.has(key)) throw new Error(`${at(key)}: already declared`)
        entries.set(
          key,
          freezeEntry({ key, store, resource, fields: toFields(key, fields), touched: [layer] }),
        )
      },
      update(key, fields) {
        guard()
        inherited(key, "update")
        const entry = entries.get(key)
        if (!entry) throw new Error(`${at(key)}: update() needs an inherited entry`)
        entries.set(
          key,
          freezeEntry({
            ...entry,
            fields: new Map([...entry.fields, ...toFields(key, fields)]),
            touched: entry.touched.includes(layer) ? entry.touched : [...entry.touched, layer],
          }),
        )
      },
      remove(key) {
        guard()
        inherited(key, "remove")
        const entry = entries.get(key)
        if (!entry) throw new Error(`${at(key)}: remove() needs an inherited entry`)
        entries.delete(key)
        removals.set(key, Object.freeze({ entry, layer }))
      },
      complete(store, resource, where) {
        guard()
        constraints.push(
          Object.freeze({ kind: "complete", store, resource, where: toWhere(where), layer }),
        )
      },
      absent(store, resource, where) {
        guard()
        constraints.push(
          Object.freeze({ kind: "absent", store, resource, where: toWhere(where), layer }),
        )
      },
    })
    open = false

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

export function defineManifest(name: string, build: (s: ManifestBuilder) => void): Manifest {
  return Manifest.define(name, build)
}
