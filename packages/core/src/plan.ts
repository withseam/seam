/**
 * Planning (DESIGN.md §8–§9, ADR 0010): everything verification can decide
 * before any I/O. Binding the manifest to the instance, validating the
 * precondition, choosing which entries to verify, their expected
 * expressions, pins, reservations and reference strata. Every configuration
 * error is thrown here.
 */

import type { TimeWindow } from "./context.js"
import {
  ArrayExpr,
  Expr,
  GeneratedExpr,
  Literal,
  ObjectExpr,
  RefExpr,
  RuleExpr,
  refsOf,
} from "./expr.js"
import { locate, type Located } from "./location.js"
import type { ConstraintDef, EntryDef, Manifest, RemovalDef } from "./manifest.js"
import type { SandboxLedger } from "./sandbox.js"
import type { EntryObservation, Snapshot } from "./snapshot.js"
import type { Record_, ResourceSpec, StoreAdapter } from "./store.js"
import { valueKind, type Instant, type SeamObject, type SeamValue } from "./values.js"

export interface PlanEnvironment {
  readonly sandbox: string
  readonly sandboxId: string
  readonly stores: Readonly<Record<string, StoreAdapter>>
  readonly ledger: SandboxLedger
}

/** Why verification runs (ADR 0010 §6). Internal: never a public option. */
export type Purpose =
  | {
      readonly kind: "application"
      readonly precondition?: Snapshot
      readonly window?: TimeWindow
      readonly depth: "full" | "delta"
    }
  | {
      readonly kind: "fixture"
      /** Where setup wrote each entry. */
      readonly written: ReadonlyMap<string, Record_>
      readonly now: Instant
    }

export interface Plan {
  readonly manifest: Manifest
  readonly purpose: Purpose
  readonly window?: TimeWindow
  readonly precondition?: Snapshot
  readonly preconditionLayer: number
  /** Entries verified in this run, in reference strata. */
  readonly strata: readonly (readonly EntryDef[])[]
  readonly toVerify: readonly EntryDef[]
  /** Entries carried from the precondition unverified. */
  readonly skipped: readonly string[]
  readonly expected: ReadonlyMap<string, ReadonlyMap<string, Expr>>
  /** Entries that may only bind to one location. */
  readonly pins: ReadonlyMap<string, Located>
  /** Locations held by skipped entries. */
  readonly reserved: ReadonlySet<string>
  /**
   * Skipped persistent entries that a verified entry or a constraint
   * references: read again at their location, so references see the current
   * state (ADR 0010 §1).
   */
  readonly refresh: readonly string[]
  readonly removals: readonly (readonly [string, RemovalDef])[]
  /** Event locations that are never evidence. */
  readonly excludedEvents: ReadonlySet<string>
  readonly isEvent: (e: { store: string; resource: string }) => boolean
}

export function typeKey(e: { store: string; resource: string }): string {
  return JSON.stringify([e.store, e.resource])
}

export function specOf(env: PlanEnvironment, e: { store: string; resource: string }): ResourceSpec {
  const store = env.stores[e.store]
  if (!store) throw new Error(`[seam] unknown store "${e.store}"`)
  const spec = store.resources[e.resource]
  if (!spec) throw new Error(`[seam] store "${e.store}" has no resource type "${e.resource}"`)
  return spec
}

/** Own-property read: an inherited property never stands in for a missing one. */
export function own<T>(
  record: Readonly<Record<string, T>> | undefined,
  key: string,
): T | undefined {
  return record !== undefined && Object.hasOwn(record, key) ? record[key] : undefined
}

// ---------------------------------------------------------------------------
// Binding

/**
 * Binds the manifest to the instance: every store, resource type and
 * generated field exists, event and secret capabilities are present, and
 * where the store declares field types, every literal, rule and reference has
 * the field's type.
 */
export function bind(env: PlanEnvironment, manifest: Manifest): void {
  const entries = [
    ...manifest.entries.values(),
    ...[...manifest.removals.values()].map((r) => r.entry),
  ]
  const byKey = new Map(entries.map((entry) => [entry.key, entry]))
  for (const [key, removal] of manifest.removals) {
    if (specOf(env, removal.entry).kind === "event") {
      throw new Error(`[seam] "${key}" is an event: an event that happened cannot be removed`)
    }
  }
  for (const used of [...entries, ...manifest.constraints]) {
    const spec = specOf(env, used)
    if (spec.key.length === 0) {
      throw new Error(
        `[seam] ${used.store}.${used.resource} declares no key fields; Seam needs them to locate resources`,
      )
    }
    if (spec.kind === "event" && !spec.occurredAt) {
      throw new Error(
        `[seam] ${used.store}.${used.resource} is an event type without an occurredAt field`,
      )
    }
    if (spec.secrets?.length && !env.stores[used.store]!.checkSecret) {
      throw new Error(
        `[seam] ${used.store}.${used.resource} declares secret fields, but the store cannot check them`,
      )
    }
  }
  for (const entry of entries) {
    const spec = specOf(env, entry)
    for (const [field, def] of entry.fields) {
      const path = `${entry.key}.${field}`
      rejectNestedGenerated(def.expr, path, true)
      if (def.expr instanceof GeneratedExpr && !(spec.generated ?? []).includes(field)) {
        throw new Error(
          `[seam] ${path}: generated() needs a field the store generates (${entry.resource} generates: ${(spec.generated ?? []).join(", ") || "none"})`,
        )
      }
      checkFieldType(env, spec, entry.resource, field, def.expr, path, byKey)
      if (spec.secrets?.includes(field) && !(def.expr instanceof Literal)) {
        throw new Error(
          `[seam] ${path}: a secret field can only hold a literal, which setup writes and verification checks`,
        )
      }
    }
  }
  for (const constraint of manifest.constraints) {
    const spec = specOf(env, constraint)
    for (const [field, expr] of constraint.where) {
      const path = `${constraint.kind}(${constraint.resource}).${field}`
      checkFieldType(env, spec, constraint.resource, field, expr, path, byKey)
      if (spec.secrets?.includes(field)) {
        throw new Error(`[seam] ${path}: a secret field cannot select resources for a scope`)
      }
    }
  }
}

/** generated() names a whole field the store assigns; it never appears inside a structure. */
function rejectNestedGenerated(expr: Expr, path: string, topLevel: boolean): void {
  if (expr instanceof GeneratedExpr && !topLevel) {
    throw new Error(`[seam] ${path}: generated() is only allowed for a whole field`)
  }
  if (expr instanceof ObjectExpr) {
    for (const [key, item] of Object.entries(expr.fields))
      rejectNestedGenerated(item, `${path}.${key}`, false)
  }
  if (expr instanceof ArrayExpr)
    expr.items.forEach((item, i) => rejectNestedGenerated(item, `${path}[${i}]`, false))
}

function checkFieldType(
  env: PlanEnvironment,
  spec: ResourceSpec,
  resource: string,
  field: string,
  expr: Expr,
  path: string,
  entries: ReadonlyMap<string, EntryDef>,
): void {
  if (!spec.fields) return
  const declared = spec.fields[field]
  if (!declared) {
    throw new Error(
      `[seam] ${path}: ${resource} has no field "${field}" (fields: ${Object.keys(spec.fields).join(", ")})`,
    )
  }
  checkExpr(env, declared.type, declared.nullable, expr, path, `${resource}.${field}`, entries)
}

const JSON_SCALARS = new Set<string>(["string", "number", "boolean"])
const JSON_KINDS = new Set(["null", "boolean", "string", "number", "object", "array"])

/** A value of type `source` can be stored where `target` is expected. */
function assignable(source: string, target: string): boolean {
  return source === target || (target === "json" && (JSON_SCALARS.has(source) || source === "json"))
}

/** Checks an expression against a field type, descending into JSON structures. */
function checkExpr(
  env: PlanEnvironment,
  type: string,
  nullable: boolean,
  expr: Expr,
  path: string,
  where: string,
  entries: ReadonlyMap<string, EntryDef>,
): void {
  const wrong = (what: string) =>
    new Error(`[seam] ${path}: ${what}, but ${where} holds ${type}${nullable ? " or null" : ""}`)
  if (expr instanceof Literal) {
    const kind = valueKind(expr.value)
    const ok = kind === "null" ? nullable : type === "json" ? jsonOnly(expr.value) : kind === type
    if (!ok) {
      const hint = kind === "number" && type === "bigint" ? ` (write ${String(expr.value)}n)` : ""
      throw wrong(`the literal is a ${kind}${hint}`)
    }
  } else if (expr instanceof RuleExpr) {
    if (!assignable(expr.rule.valueType, type))
      throw wrong(`${expr.rule.id} produces ${expr.rule.valueType}`)
  } else if (expr instanceof RefExpr) {
    const target = entries.get(expr.entry)
    const targetSpec = target && specOf(env, target)
    const targetType = targetSpec?.fields?.[expr.field]
    if (targetSpec?.fields && !targetType) {
      throw new Error(
        `[seam] ${path}: ref("${expr.entry}", "${expr.field}"): ${target!.resource} has no field "${expr.field}"`,
      )
    }
    if (targetType && !assignable(targetType.type, type)) {
      throw wrong(`ref("${expr.entry}", "${expr.field}") is ${targetType.type}`)
    }
  } else if (expr instanceof ObjectExpr || expr instanceof ArrayExpr) {
    if (type !== "json") throw wrong("a structure is only allowed in a json field")
    if (expr instanceof ObjectExpr) {
      for (const [key, item] of Object.entries(expr.fields))
        checkExpr(env, "json", true, item, `${path}.${key}`, where, entries)
    } else {
      expr.items.forEach((item, i) =>
        checkExpr(env, "json", true, item, `${path}[${i}]`, where, entries),
      )
    }
  }
}

/** A JSON value: no bigint, decimal, bytes or time values anywhere inside. */
function jsonOnly(value: SeamValue): boolean {
  const kind = valueKind(value)
  if (!JSON_KINDS.has(kind)) return false
  if (kind === "array") return (value as readonly SeamValue[]).every(jsonOnly)
  if (kind === "object") return Object.values(value as SeamObject).every(jsonOnly)
  return true
}

// ---------------------------------------------------------------------------
// Strata

/** Reference strata: an entry comes after everything it references. */
export function strata(entries: readonly EntryDef[]): EntryDef[][] {
  const byKey = new Map(entries.map((entry) => [entry.key, entry]))
  const depth = new Map<string, number>()
  const visiting = new Set<string>()
  const visit = (entry: EntryDef): number => {
    const known = depth.get(entry.key)
    if (known !== undefined) return known
    if (visiting.has(entry.key)) throw new Error(`[seam] reference cycle through "${entry.key}"`)
    visiting.add(entry.key)
    let level = 0
    for (const field of entry.fields.values()) {
      for (const ref of refsOf(field.expr)) {
        const target = byKey.get(ref.entry)
        if (target) level = Math.max(level, visit(target) + 1)
      }
    }
    visiting.delete(entry.key)
    depth.set(entry.key, level)
    return level
  }
  const result: EntryDef[][] = []
  for (const entry of [...entries].sort((a, b) => (a.key < b.key ? -1 : 1))) {
    const level = visit(entry)
    ;(result[level] ??= []).push(entry)
  }
  return result.filter(Boolean)
}

// ---------------------------------------------------------------------------
// The plan

export function makePlan(env: PlanEnvironment, manifest: Manifest, purpose: Purpose): Plan {
  bind(env, manifest)
  const isEventType = (e: { store: string; resource: string }) => specOf(env, e).kind === "event"
  const all = [...manifest.entries.values()]

  if (purpose.kind === "fixture") {
    const pins = new Map<string, Located>()
    for (const entry of all) {
      const at = purpose.written.get(entry.key)
      if (at) pins.set(entry.key, locate(entry.store, entry.resource, specOf(env, entry), at))
    }
    const window = { start: purpose.now, end: purpose.now }
    return Object.freeze({
      manifest,
      purpose,
      window,
      preconditionLayer: -1,
      strata: strata(all),
      toVerify: all,
      skipped: [],
      expected: new Map(
        all.map((e) => [e.key, new Map([...e.fields].map(([f, d]) => [f, d.expr]))]),
      ),
      pins,
      reserved: new Set<string>(),
      refresh: [],
      // A fresh fixture: a removed entry is simply not constructed.
      removals: [],
      // Setup's own events are the subject of its check.
      excludedEvents: new Set<string>(),
      // The fixture check reads events like any resource: no window gate.
      isEvent: () => false,
    })
  }

  // Application evidence.
  const { precondition, window, depth } = purpose
  let preconditionLayer = -1
  if (precondition) {
    if (!precondition.passed)
      throw new Error(`[seam] the precondition comes from a run that did not pass`)
    if (precondition.sandboxId !== env.sandboxId) {
      throw new Error(
        `[seam] the precondition comes from another sandbox ("${precondition.sandbox}"); this run uses "${env.sandbox}"; sandboxes are matched by object, not by name`,
      )
    }
    if (precondition.lineage !== manifest.lineage)
      throw new Error(`[seam] the precondition belongs to another lineage`)
    preconditionLayer = manifest.ancestry.indexOf(precondition.manifestId)
    if (preconditionLayer < 0) {
      throw new Error(
        `[seam] the precondition's manifest "${precondition.manifest}" is not "${manifest.name}" or one of its ancestors (manifests are matched by identity, not by name)`,
      )
    }
  } else if (depth === "delta") {
    throw new Error(`[seam] depth "delta" needs a precondition`)
  }
  if (window && window.start.compare(window.end) > 0)
    throw new Error(`[seam] the window starts after it ends`)

  const carried = (key: string): EntryObservation | undefined => own(precondition?.entries, key)
  const located = (key: string): boolean => {
    const entry = carried(key)
    return (
      entry !== undefined &&
      entry.location !== undefined &&
      entry.outcome !== "unbound" &&
      entry.outcome !== "failed"
    )
  }

  // Dirty entries: touched by a newer layer, or holding a reference that,
  // transitively, points at a dirty entry (ADR 0010 §1).
  const dirty = new Set(
    all.filter((e) => e.touched.some((layer) => layer > preconditionLayer)).map((e) => e.key),
  )
  for (let changed = true; changed;) {
    changed = false
    for (const entry of all) {
      // Events are history: verified once, with the relations of their run.
      if (dirty.has(entry.key) || isEventType(entry)) continue
      const refs = [...entry.fields.values()].flatMap((f) => refsOf(f.expr))
      if (refs.some((ref) => dirty.has(ref.entry))) {
        dirty.add(entry.key)
        changed = true
      }
    }
  }

  // An event happened in the run that observed it: an inherited one is
  // carried, never verified again, whatever the depth.
  for (const entry of all) {
    if (isEventType(entry) && !dirty.has(entry.key) && !located(entry.key)) {
      throw new Error(
        `[seam] event "${entry.key}" is inherited, but no precondition observed it; verify the manifest that adds it first`,
      )
    }
  }
  const toVerify = all.filter((entry) =>
    isEventType(entry)
      ? dirty.has(entry.key)
      : depth === "full" || dirty.has(entry.key) || !located(entry.key),
  )
  const verified = new Set(toVerify.map((e) => e.key))
  const skipped = all.filter((e) => !verified.has(e.key)).map((e) => e.key)

  // Expected expressions. A field written at or above the precondition's
  // manifest compares against its observation, unless it holds a reference:
  // a reference is a live relation, never a captured value (ADR 0010 §1).
  const expected = new Map<string, Map<string, Expr>>()
  for (const entry of toVerify) {
    const fields = new Map<string, Expr>()
    const observed = carried(entry.key)
    for (const [field, def] of entry.fields) {
      const fact = own(observed?.fields, field)
      fields.set(
        field,
        def.layer <= preconditionLayer && fact ? carry(def.expr, fact.value) : def.expr,
      )
    }
    expected.set(entry.key, fields)
  }

  // A located persistent entry keeps its identity (ADR 0010 §2).
  const pins = new Map<string, Located>()
  for (const entry of toVerify) {
    const prior = carried(entry.key)
    if (!isEventType(entry) && located(entry.key) && prior!.location) {
      pins.set(entry.key, locate(entry.store, entry.resource, specOf(env, entry), prior!.location))
    }
  }
  const reserved = new Set(
    skipped.map((key) => {
      const entry = carried(key)!
      return locate(entry.store, entry.resource, specOf(env, entry), entry.location!).id
    }),
  )

  // References from verified entries or constraints into skipped persistent
  // entries read those entries' current values; events are history.
  const referenced = new Set(
    [
      ...[...expected.values()].flatMap((fields) => [...fields.values()]),
      ...manifest.constraints.flatMap((c) => [...c.where.values()]),
    ]
      .flatMap(refsOf)
      .map((ref) => ref.entry),
  )
  const refresh = skipped.filter(
    (key) => referenced.has(key) && !isEventType(manifest.entries.get(key)!),
  )

  // Removals newer than the precondition are transitions, checked where the
  // precondition observed the resource; without one they are refused.
  const removals = [...manifest.removals].filter(([, removal]) => removal.layer > preconditionLayer)
  for (const [key] of removals) {
    if (!located(key)) {
      throw new Error(
        `[seam] "${key}" is removed in "${manifest.name}", but no precondition located it; pass a precondition whose run observed "${key}"`,
      )
    }
  }

  // Time and events need a window; event types with unrecorded writes are refused.
  const needsWindow = (expr: Expr): boolean =>
    (expr instanceof RuleExpr && expr.rule.needsWindow === true) ||
    (expr instanceof ObjectExpr && Object.values(expr.fields).some(needsWindow)) ||
    (expr instanceof ArrayExpr && expr.items.some(needsWindow))
  const usedTypes: { store: string; resource: string }[] = [...toVerify, ...manifest.constraints]
  if (!window) {
    if (
      [...expected.values()].some((fields) => [...fields.values()].some(needsWindow)) ||
      manifest.constraints.some((c) => [...c.where.values()].some(needsWindow))
    ) {
      throw new Error(
        `[seam] a rule in "${manifest.name}" judges time; pass { window } to verify()`,
      )
    }
    if (usedTypes.some(isEventType)) {
      throw new Error(
        `[seam] "${manifest.name}" verifies events, which must occur during the run; pass { window } to verify()`,
      )
    }
  }
  for (const used of usedTypes) {
    if (!isEventType(used)) continue
    if (env.ledger.tainted.has(typeKey(used))) {
      throw new Error(
        `[seam] a setup in this sandbox may have created ${used.store}.${used.resource} events it could not record; their verification is refused`,
      )
    }
  }

  const excludedEvents = new Set([
    ...env.ledger.createdEvents,
    ...Object.values(precondition?.entries ?? {})
      .filter((e) => e.outcome === "materialized" && e.location && isEventType(e))
      .map((e) => locate(e.store, e.resource, specOf(env, e), e.location!).id),
  ])

  return Object.freeze({
    manifest,
    purpose,
    window,
    precondition,
    preconditionLayer,
    strata: strata(toVerify),
    toVerify,
    skipped,
    expected,
    pins,
    reserved,
    refresh,
    removals,
    excludedEvents,
    isEvent: isEventType,
  })
}

/**
 * An inherited expression with its observed value. A reference stays live
 * (ADR 0010 §1); every other leaf, including leaves beside a reference in the
 * same structure, keeps the value the precondition observed.
 */
function carry(expr: Expr, observed: SeamValue): Expr {
  if (expr instanceof RefExpr) return expr
  if (refsOf(expr).length === 0) return new Literal(observed)
  if (expr instanceof ObjectExpr && valueKind(observed) === "object") {
    const object = observed as SeamObject
    return new ObjectExpr(
      Object.fromEntries(
        Object.entries(expr.fields).map(([key, item]) => [
          key,
          Object.hasOwn(object, key) ? carry(item, object[key]!) : item,
        ]),
      ),
    )
  }
  if (
    expr instanceof ArrayExpr &&
    Array.isArray(observed) &&
    observed.length === expr.items.length
  ) {
    const list = observed as readonly SeamValue[]
    return new ArrayExpr(expr.items.map((item, i) => carry(item, list[i]!)))
  }
  // The observed value no longer has the declared shape: check the expression.
  return expr
}

export type { ConstraintDef }
