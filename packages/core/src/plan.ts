/**
 * Planning (DESIGN.md §8–§9, ADR 0010): everything verification can decide
 * before any I/O. Binding the manifest to the instance, validating the
 * precondition, choosing which entries to verify, their expected
 * expressions, pins, reservations and dependency order. Every configuration
 * error is thrown here.
 */

import type { TimeWindow } from "./context.js"
import {
  ArrayExpr,
  ConcatExpr,
  Expr,
  GeneratedExpr,
  Literal,
  ObjectExpr,
  RefExpr,
  RuleExpr,
  refsOf,
} from "./expr.js"
import { locate, type Located } from "./location.js"
import {
  isIssuedManifest,
  type ConstraintDef,
  type EntryDef,
  type Manifest,
  type RemovalDef,
} from "./manifest.js"
import type { SandboxLedger } from "./sandbox.js"
import { isIssued, type EntryObservation, type Snapshot } from "./snapshot.js"
import type { Filter, ResourceSpec, StoreAdapter, StoreRecord } from "./store.js"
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
    }
  | {
      readonly kind: "fixture"
      /** Where setup wrote each entry. */
      readonly written: ReadonlyMap<string, StoreRecord>
      readonly now: Instant
    }

export interface Plan {
  readonly manifest: Manifest
  readonly purpose: Purpose
  readonly window?: TimeWindow
  readonly precondition?: Snapshot
  readonly preconditionLayer: number
  /** Entries verified in this run, in dependency order. */
  readonly order: readonly EntryDef[]
  readonly toVerify: readonly EntryDef[]
  /** Inherited events carried from the precondition: events are history (ADR 0012). */
  readonly carried: readonly string[]
  readonly expected: ReadonlyMap<string, ReadonlyMap<string, Expr>>
  /** Entries that may only bind to one location. */
  readonly pins: ReadonlyMap<string, Located>
  /** Locations held by carried events. */
  readonly reserved: ReadonlySet<string>
  readonly removals: readonly (readonly [string, RemovalDef])[]
  /** Event locations that are never evidence. */
  readonly excludedEvents: ReadonlySet<string>
  readonly isEvent: (e: { store: string; resource: string }) => boolean
}

export function typeKey(e: { store: string; resource: string }): string {
  return JSON.stringify([e.store, e.resource])
}

export function specOf(env: PlanEnvironment, e: { store: string; resource: string }): ResourceSpec {
  const store = own(env.stores, e.store)
  if (!store) throw new Error(`[seam] unknown store "${e.store}"`)
  const spec = own(store.resources, e.resource)
  if (!spec) throw new Error(`[seam] store "${e.store}" has no resource type "${e.resource}"`)
  return spec
}

export function requireDiscovery(
  env: PlanEnvironment,
  used: { store: string; resource: string },
  filters: readonly Filter[],
): void {
  const { discover } = specOf(env, used).capabilities
  const name = `${used.store}.${used.resource}`
  if (discover === false || typeof env.stores[used.store]!.discover !== "function")
    throw new Error(`[seam] ${name} does not support discovery`)
  if (discover === "all") return
  for (const filter of filters) {
    const missing = discover.partition.filter((field) => own(filter, field) === undefined)
    if (missing.length)
      throw new Error(
        `[seam] ${name}: discovery requires a concrete value for ${missing.join(", ")}`,
      )
  }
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
  if (!isIssuedManifest(manifest)) {
    throw new Error("[seam] define and run the Manifest with the same copy of @withseam/core")
  }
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
    if (spec.secrets?.some((field) => spec.key.includes(field))) {
      throw new Error(
        `[seam] ${used.store}.${used.resource}: a secret field cannot be part of its key`,
      )
    }
    const capability = spec.capabilities?.discover
    if (
      typeof spec.capabilities?.setup !== "boolean" ||
      (capability !== "all" &&
        capability !== false &&
        (!Array.isArray(capability?.partition) ||
          capability.partition.length === 0 ||
          !Array.from(capability.partition).every(
            (field) =>
              typeof field === "string" &&
              spec.key.includes(field) &&
              !spec.secrets?.includes(field),
          )))
    ) {
      throw new Error(`[seam] ${used.store}.${used.resource} has invalid resource capabilities`)
    }
    if (spec.kind === "event" && !spec.occurredAt) {
      throw new Error(
        `[seam] ${used.store}.${used.resource} is an event type without an occurredAt field`,
      )
    }
    // The window gate compares instants; any other time type would make it vacuous.
    if (spec.kind === "event" && spec.fields) {
      const occurred = spec.fields[spec.occurredAt!]
      if (occurred?.type !== "instant") {
        throw new Error(
          `[seam] ${used.store}.${used.resource}: occurredAt "${spec.occurredAt}" must be an instant field, not ${occurred ? occurred.type : "undeclared"}`,
        )
      }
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
      rejectNestedGenerated(expr, path, false)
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
  for (const ref of refsOf(expr)) {
    const target = entries.get(ref.entry)
    if (target && specOf(env, target).secrets?.includes(ref.field)) {
      throw new Error(
        `[seam] ${path}: cannot reference the secret field "${ref.entry}.${ref.field}"`,
      )
    }
  }
  for (const ref of refsOf(expr, true)) {
    const entry = entries.get(ref.entry)
    const fields = entry && specOf(env, entry).fields
    if (!fields) continue
    const source = fields[ref.field]
    if (!source || source.nullable || !["string", "number", "bigint"].includes(source.type))
      throw new Error(
        `[seam] ${path}: expr.concat requires a non-null string, number or bigint field at ${ref.entry}.${ref.field}`,
      )
  }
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
  } else if (expr instanceof ConcatExpr) {
    if (!assignable("string", type)) throw wrong("expr.concat produces a string")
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
export function jsonOnly(value: SeamValue): boolean {
  const kind = valueKind(value)
  if (!JSON_KINDS.has(kind)) return false
  if (kind === "array") return (value as readonly SeamValue[]).every(jsonOnly)
  if (kind === "object") return Object.values(value as SeamObject).every(jsonOnly)
  return true
}

// ---------------------------------------------------------------------------
// Dependency order

/**
 * Entries in dependency order: an entry comes after everything it
 * references; ties by key. Setup writes in this order, and verification
 * computes domains in it. A reference cycle is refused.
 */
export function dependencyOrder(entries: readonly EntryDef[]): EntryDef[] {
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
  for (const entry of entries) visit(entry)
  return [...entries].sort(
    (a, b) => depth.get(a.key)! - depth.get(b.key)! || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
  )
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
      order: dependencyOrder(all),
      toVerify: all,
      carried: [],
      expected: new Map(
        all.map((e) => [e.key, new Map([...e.fields].map(([f, d]) => [f, d.expr]))]),
      ),
      pins,
      reserved: new Set<string>(),
      // A fresh fixture: a removed entry is simply not constructed.
      removals: [],
      // Setup's own events are the subject of its check.
      excludedEvents: new Set<string>(),
      // The fixture check reads events like any resource: no window gate.
      isEvent: () => false,
    })
  }

  // Application evidence.
  const { precondition, window } = purpose
  let preconditionLayer = -1
  if (precondition) {
    if (!isIssued(precondition))
      throw new Error(`[seam] the before snapshot is not a snapshot Seam returned`)
    if (precondition.verdict !== "satisfied")
      throw new Error(`[seam] the before snapshot comes from a run that was not satisfied`)
    if (precondition.sandboxId !== env.sandboxId) {
      throw new Error(
        `[seam] the before snapshot comes from another sandbox ("${precondition.sandbox}"); this run uses "${env.sandbox}"; sandboxes are matched by object, not by name`,
      )
    }
    // Manifest ids are unique, so an ancestor match also proves a shared root.
    preconditionLayer = manifest.ancestry.indexOf(precondition.manifestId)
    if (preconditionLayer < 0) {
      throw new Error(
        `[seam] the before snapshot's manifest "${precondition.manifest}" is not "${manifest.name}" or one of its ancestors (manifests are matched by identity, not by name)`,
      )
    }
  }
  if (window && window.start.compare(window.end) > 0)
    throw new Error(`[seam] the window starts after it ends`)

  const carried = (key: string): EntryObservation | undefined => own(precondition?.entries, key)
  const located = (key: string): boolean => carried(key)?.identity === "bound"

  // Every persistent entry is verified on every run (ADR 0012). An event is
  // verified only by the run whose manifest layers add or change it; an
  // inherited event happened in an earlier run and is carried.
  const isNew = (entry: EntryDef) => entry.touched.some((layer) => layer > preconditionLayer)
  for (const entry of all) {
    const inherited = entry.touched.some((layer) => layer <= preconditionLayer)
    if (isEventType(entry) && inherited && isNew(entry)) {
      throw new Error(
        `[seam] "${entry.key}" is an event: an event that happened cannot be changed in "${manifest.name}"`,
      )
    }
    if (isEventType(entry) && !isNew(entry) && !located(entry.key)) {
      throw new Error(
        `[seam] event "${entry.key}" is inherited, but no before snapshot observed it; verify the manifest that adds it first`,
      )
    }
  }
  const toVerify = all.filter((entry) => !isEventType(entry) || isNew(entry))
  const verified = new Set(toVerify.map((e) => e.key))
  const carriedEvents = all.filter((e) => !verified.has(e.key)).map((e) => e.key)

  // Expected expressions. A field written at or above the precondition's
  // manifest compares against its observation, unless it holds a reference:
  // a reference is a live relation, never a captured value (ADR 0010 §1).
  const expected = new Map<string, Map<string, Expr>>()
  for (const entry of toVerify) {
    const fields = new Map<string, Expr>()
    const observed = carried(entry.key)
    const facts = observed?.identity === "bound" ? observed.fields : undefined
    for (const [field, def] of entry.fields) {
      const fact = own(facts, field)
      fields.set(
        field,
        def.layer <= preconditionLayer && fact ? carry(def.expr, fact.value) : def.expr,
      )
    }
    expected.set(entry.key, fields)
  }

  // A bound persistent entry keeps its identity (ADR 0010 §2). Updating an
  // inherited entry needs that identity: one ambiguous in the before snapshot
  // could be satisfied by a look-alike insert (ADR 0011 §2).
  const pins = new Map<string, Located>()
  for (const entry of toVerify) {
    const prior = carried(entry.key)
    if (!isEventType(entry) && prior?.identity === "bound") {
      pins.set(entry.key, locate(entry.store, entry.resource, specOf(env, entry), prior.location))
    }
    const inherited = entry.touched.some((layer) => layer <= preconditionLayer)
    if (precondition && inherited && isNew(entry) && !located(entry.key)) {
      throw new Error(
        `[seam] "${entry.key}" is updated in "${manifest.name}", but the before snapshot did not bind it; declare a field that tells it apart first`,
      )
    }
  }
  const reserved = new Set(
    carriedEvents.map((key) => {
      const entry = carried(key) as Extract<EntryObservation, { identity: "bound" }>
      return locate(entry.store, entry.resource, specOf(env, entry), entry.location).id
    }),
  )

  // Removals newer than the precondition are transitions, checked where the
  // precondition observed the resource; without one they are refused.
  const removals = [...manifest.removals].filter(([, removal]) => removal.layer > preconditionLayer)
  for (const [key] of removals) {
    if (!located(key)) {
      throw new Error(
        `[seam] "${key}" is removed in "${manifest.name}", but no before snapshot located it; pass a before snapshot whose run observed "${key}"`,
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
      .filter(
        (e): e is Extract<EntryObservation, { identity: "bound" }> =>
          e.identity === "bound" &&
          isEventType(e) &&
          Object.values(e.fields).some((f) => f.provenance === "materialized"),
      )
      .map((e) => locate(e.store, e.resource, specOf(env, e), e.location).id),
  ])

  return Object.freeze({
    manifest,
    purpose,
    window,
    precondition,
    preconditionLayer,
    order: dependencyOrder(toVerify),
    toVerify,
    carried: carriedEvents,
    expected,
    pins,
    reserved,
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
  if (expr instanceof RefExpr || expr instanceof ConcatExpr) return expr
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
