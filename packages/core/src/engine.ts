/**
 * Setup and verification (DESIGN.md §8–§10). Both evaluate the same manifest
 * IR; the stores only write and return values.
 */

import { solveAssignment, type AssignmentProblem } from "./assignment.js"
import type { Clock, Random, TimeWindow } from "./context.js"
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
import { failure, type Failure } from "./failure.js"
import { evaluateMembership, storedRange, type RuleContext } from "./rules.js"
import {
  freezeSnapshot,
  type EntryObservation,
  type FieldObservation,
  type Snapshot,
} from "./snapshot.js"
import type { EntryDef, Manifest } from "./manifest.js"
import type { Filter, Record_, ResourceSpec, StoreAdapter } from "./store.js"
import {
  Instant,
  formatValue,
  toSeamValue,
  valueEquals,
  valueKind,
  type SeamObject,
  type SeamValue,
} from "./values.js"

export interface RunEnvironment {
  /** The sandbox the stores belong to. Snapshots never cross sandboxes. */
  readonly sandbox: string
  readonly stores: Readonly<Record<string, StoreAdapter>>
  readonly clock: Clock
  readonly random: Random
  /**
   * Locations of events this instance's setups created. They are never
   * evidence, even when no precondition records them.
   */
  readonly materializedEvents: Set<string>
  /**
   * Event types where a setup write failed before its location was known:
   * an event it may have created cannot be excluded, so verifying events of
   * that type on this instance is refused from then on.
   */
  readonly unaccountedEvents: Set<string>
}

export interface VerifyOptions {
  /** A snapshot of a passed run of this manifest or one of its ancestors. */
  readonly precondition?: Snapshot
  /** When the application ran. Required when a rule judges time. */
  readonly window?: TimeWindow
  /**
   * `full` verifies every entry. `delta` verifies the entries that a layer
   * after the precondition added or changed, plus inherited entries the
   * precondition did not locate.
   */
  readonly depth?: "full" | "delta"
}

export interface VerifyResult {
  readonly passed: boolean
  readonly failures: readonly Failure[]
  /** Entries carried from the precondition without being verified. */
  readonly skipped: readonly string[]
  readonly snapshot: Snapshot
}

// ---------------------------------------------------------------------------
// Shared helpers

function specOf(env: RunEnvironment, entry: { store: string; resource: string }): ResourceSpec {
  const store = env.stores[entry.store]
  if (!store) throw new Error(`[seam] unknown store "${entry.store}"`)
  const spec = store.resources[entry.resource]
  if (!spec)
    throw new Error(`[seam] store "${entry.store}" has no resource type "${entry.resource}"`)
  return spec
}

/**
 * Binds the manifest to the instance: every store, resource type and generated
 * field exists, and, where the store declares field types, every literal,
 * rule and reference has the field's type.
 */
function bind(env: RunEnvironment, manifest: Manifest): void {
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
  // Every event type the manifest touches, through entries or constraints alone.
  for (const used of [...entries, ...manifest.constraints]) {
    const spec = specOf(env, used)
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
      if (spec.secrets?.includes(field)) {
        if (!env.stores[entry.store]!.checkSecret) {
          throw new Error(
            `[seam] ${path}: ${entry.resource}.${field} is secret, but the store cannot check it`,
          )
        }
        if (!(def.expr instanceof Literal)) {
          throw new Error(
            `[seam] ${path}: a secret field can only hold a literal, which setup writes and verification checks`,
          )
        }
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

const JSON_KINDS = new Set(["null", "boolean", "string", "number", "object", "array"])

function checkFieldType(
  env: RunEnvironment,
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

/** A value of type `source` can be stored where `target` is expected. */
function assignable(source: string, target: string): boolean {
  return source === target || (target === "json" && (JSON_SCALARS.has(source) || source === "json"))
}

/** Checks an expression against a field type, descending into JSON structures. */
function checkExpr(
  env: RunEnvironment,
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
    // Every leaf of a JSON structure must itself be JSON (null included).
    if (expr instanceof ObjectExpr) {
      for (const [key, item] of Object.entries(expr.fields)) {
        checkExpr(env, "json", true, item, `${path}.${key}`, where, entries)
      }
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

/** Reference strata: an entry comes after everything it references. */
function strata(entries: readonly EntryDef[]): EntryDef[][] {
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

function locationOf(spec: ResourceSpec, record: Record_): Record_ {
  return Object.freeze(Object.fromEntries(spec.key.map((field) => [field, record[field]!])))
}

function locationId(store: string, resource: string, location: Record_): string {
  return JSON.stringify([store, resource, formatValue(location as SeamObject)])
}

function runId(): string {
  return crypto.randomUUID()
}

// ---------------------------------------------------------------------------
// Setup

const OMIT = Symbol("omit")

/** Own-property read: an inherited property never stands in for a missing one. */
function own<T>(record: Readonly<Record<string, T>> | undefined, key: string): T | undefined {
  return record !== undefined && Object.hasOwn(record, key) ? record[key] : undefined
}

/** Every rule setup will meet can be sampled; checked before the first write. */
function assertSampleable(expr: Expr, path: string): void {
  if (expr instanceof RuleExpr && !expr.rule.sample) {
    throw new Error(`[seam] setup ${path}: ${expr.rule.id} is assertion-only and cannot be set up`)
  }
  if (expr instanceof ObjectExpr) {
    for (const [key, item] of Object.entries(expr.fields)) assertSampleable(item, `${path}.${key}`)
  }
  if (expr instanceof ArrayExpr)
    expr.items.forEach((item, i) => assertSampleable(item, `${path}[${i}]`))
}

export async function setup(env: RunEnvironment, manifest: Manifest): Promise<Snapshot> {
  bind(env, manifest)
  for (const entry of manifest.entries.values()) {
    for (const [field, def] of entry.fields) assertSampleable(def.expr, `${entry.key}.${field}`)
  }
  const id = runId()
  const now = env.clock.now()
  // Setup writes "now": the window it is checked against is that instant.
  const window = { start: now, end: now }
  const entries = new Map<string, EntryObservation>()
  const snapshot = (passed: boolean) =>
    freezeSnapshot({
      runId: id,
      passed,
      lineage: manifest.lineage,
      manifest: manifest.name,
      manifestId: manifest.id,
      sandbox: env.sandbox,
      entries: Object.fromEntries(entries),
    })
  const fail = (failures: readonly Failure[]) =>
    new SetupError(
      `[seam] setup of "${manifest.name}" does not satisfy its own contract:\n${failures
        .map((f) => `  ${f.kind} ${f.path}: ${f.message}`)
        .join("\n")}`,
      failures,
      snapshot(false),
    )

  const evaluate = (
    expr: Expr,
    path: string,
    topLevel: boolean,
    ctx: RuleContext,
  ): SeamValue | typeof OMIT => {
    if (expr instanceof Literal) return expr.value
    if (expr instanceof RuleExpr) return expr.rule.sample!(ctx)
    if (expr instanceof RefExpr) {
      const value = own(entries.get(expr.entry)?.fields, expr.field)
      if (!value) {
        throw new Error(
          `[seam] setup ${path}: ref("${expr.entry}", "${expr.field}") is not available after "${expr.entry}" was materialized`,
        )
      }
      return value.value
    }
    if (expr instanceof GeneratedExpr) {
      if (!topLevel)
        throw new Error(`[seam] setup ${path}: generated() is only allowed for a field`)
      return OMIT
    }
    if (expr instanceof ObjectExpr) {
      return Object.freeze(
        Object.fromEntries(
          Object.entries(expr.fields).map(([key, item]) => [
            key,
            evaluate(item, `${path}.${key}`, false, ctx) as SeamValue,
          ]),
        ),
      )
    }
    if (expr instanceof ArrayExpr) {
      return Object.freeze(
        expr.items.map((item, i) => evaluate(item, `${path}[${i}]`, false, ctx) as SeamValue),
      )
    }
    throw new Error(`[seam] setup ${path}: unknown expression`)
  }

  for (const stratum of strata([...manifest.entries.values()])) {
    for (const entry of stratum) {
      const spec = specOf(env, entry)
      const written: [string, SeamValue][] = []
      for (const [field, def] of entry.fields) {
        // Rules sample with the field's store precision, as the store keeps it.
        const ctx: RuleContext = {
          now,
          random: env.random,
          window,
          precision: spec.precision?.[field],
        }
        const value = evaluate(def.expr, `${entry.key}.${field}`, true, ctx)
        if (value !== OMIT) written.push([field, value])
      }
      const values = Object.freeze(Object.fromEntries(written)) as Record_
      // A copy: the snapshot never shares values the adapter could change later.
      let raw: Record_
      try {
        raw = await env.stores[entry.store]!.materialize(entry.resource, values)
      } catch (error) {
        if (spec.kind === "event")
          env.unaccountedEvents.add(JSON.stringify([entry.store, entry.resource]))
        throw error
      }
      const stored = toSeamValue(raw, `${entry.key} (stored)`) as Record_
      if (spec.kind === "event") {
        env.materializedEvents.add(
          locationId(entry.store, entry.resource, locationOf(spec, stored)),
        )
      }
      entries.set(entry.key, {
        outcome: "materialized",
        run: id,
        store: entry.store,
        resource: entry.resource,
        location: locationOf(spec, stored),
        fields: Object.fromEntries(
          Object.entries(stored).map(([field, value]) => [
            field,
            { value, provenance: "materialized" },
          ]),
        ),
      })
      // The store must keep exactly what setup wrote: a different value that
      // still satisfies the declaration is a different fixture.
      const changed: Failure[] = []
      for (const [field, value] of written) {
        if (spec.secrets?.includes(field)) continue // never returned; the self-check asks the store
        const kept = own(stored, field)
        if (kept === undefined || !valueEquals(kept, value)) {
          changed.push(
            failure(
              `${entry.key}.${field}`,
              "cell_mismatch",
              `setup wrote ${formatValue(value)}, but the store kept ${kept === undefined ? "nothing" : formatValue(kept)}`,
            ),
          )
        }
      }
      for (const [field, def] of entry.fields) {
        if (def.expr instanceof GeneratedExpr && own(stored, field) === undefined) {
          changed.push(
            failure(
              `${entry.key}.${field}`,
              "missing",
              "the store did not return the generated value",
            ),
          )
        }
      }
      if (changed.length > 0) throw fail(changed)
    }
  }

  // Setup and verification share one meaning: the rows setup wrote must
  // satisfy the same contract, completeness and absence included.
  const locations = new Map([...entries].map(([key, entry]) => [key, entry.location!]))
  const check = await verify(
    env,
    manifest,
    { window },
    { written: locations, selfCheck: true, now },
  )
  if (!check.passed) throw fail(check.failures)
  return snapshot(true)
}

/** Setup wrote resources, but the stores do not hold the declared state. */
export class SetupError extends Error {
  constructor(
    message: string,
    readonly failures: readonly Failure[],
    /** What was materialized, for cleanup and diagnosis. Never a precondition. */
    readonly materialized: Snapshot,
  ) {
    super(message)
    this.name = "SetupError"
  }
}

// ---------------------------------------------------------------------------
// Verification

type Resolved = { ok: true; expr: Expr } | { ok: false; failure: Failure }

interface Participant {
  readonly entry: EntryDef
  readonly fields: ReadonlyMap<string, Expr>
}

export async function verify(
  env: RunEnvironment,
  manifest: Manifest,
  options: VerifyOptions = {},
  internal: {
    /**
     * Setup checking what it wrote: each entry may bind only to the location
     * setup wrote it at, so an existing look-alike can never stand in for it.
     */
    readonly selfCheck?: boolean
    readonly written?: ReadonlyMap<string, Record_>
    /** Setup's own reference time, so rules judge the instant setup sampled. */
    readonly now?: Instant
  } = {},
): Promise<VerifyResult> {
  bind(env, manifest)
  const selfCheck = internal.selfCheck === true
  const written = internal.written ?? new Map<string, Record_>()
  const id = runId()
  const depth = options.depth ?? "full"
  const precondition = options.precondition

  // Preconditions: a passed run, same lineage, this manifest or an ancestor.
  let preconditionLayer = -1
  if (precondition) {
    if (!precondition.passed)
      throw new Error(`[seam] the precondition comes from a run that did not pass`)
    if (precondition.sandbox !== env.sandbox) {
      throw new Error(
        `[seam] the precondition comes from sandbox "${precondition.sandbox}", not "${env.sandbox}"`,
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

  // Which entries to verify.
  const all = [...manifest.entries.values()]
  const isNew = (entry: EntryDef) => entry.touched.some((layer) => layer > preconditionLayer)
  const isEvent = (e: { store: string; resource: string }) =>
    !selfCheck && specOf(env, e).kind === "event"
  // An event happened in the run that observed it: an inherited event is
  // carried, never verified again, whatever the depth.
  for (const entry of all) {
    if (isEvent(entry) && !isNew(entry) && !located(entry.key)) {
      throw new Error(
        `[seam] event "${entry.key}" is inherited, but no precondition observed it; verify the manifest that adds it first`,
      )
    }
  }
  const toVerify = all.filter((entry) =>
    isEvent(entry) ? isNew(entry) : depth === "full" || isNew(entry) || !located(entry.key),
  )
  const skipped = all.filter((entry) => !toVerify.includes(entry)).map((entry) => entry.key)
  // Events setup created are never evidence that the application produced them.
  const createdBySetup = new Set([
    ...env.materializedEvents,
    ...Object.values(precondition?.entries ?? {})
      .filter((e) => e.outcome === "materialized" && e.location && isEvent(e))
      .map((e) => locationId(e.store, e.resource, e.location!)),
  ])

  // Expected expressions: fields written at or above the precondition's
  // manifest compare against its observations; newer layers win.
  const expected = new Map<string, Map<string, Expr>>()
  for (const entry of toVerify) {
    const fields = new Map<string, Expr>()
    const observed = carried(entry.key)
    for (const [field, def] of entry.fields) {
      const fact = observed?.fields[field]
      fields.set(field, def.layer <= preconditionLayer && fact ? new Literal(fact.value) : def.expr)
    }
    expected.set(entry.key, fields)
  }

  // Configuration errors before any I/O.
  // A removal newer than the precondition is checked at the location the
  // precondition observed; without one it cannot be checked, so it is refused
  // instead of passing silently. Older removals were verified by the
  // precondition's own run.
  // Setup builds a fresh fixture: a removed entry is simply not created.
  const removalsToCheck = selfCheck
    ? []
    : [...manifest.removals].filter(([, removal]) => removal.layer > preconditionLayer)
  for (const [key] of removalsToCheck) {
    if (!located(key)) {
      throw new Error(
        `[seam] "${key}" is removed in "${manifest.name}", but no precondition located it; pass a precondition whose run observed "${key}"`,
      )
    }
  }
  const needsWindow = (expr: Expr): boolean =>
    (expr instanceof RuleExpr && expr.rule.needsWindow === true) ||
    (expr instanceof ObjectExpr && Object.values(expr.fields).some(needsWindow)) ||
    (expr instanceof ArrayExpr && expr.items.some(needsWindow))
  const windowNeeded =
    [...expected.values()].some((fields) => [...fields.values()].some(needsWindow)) ||
    manifest.constraints.some((c) => [...c.where.values()].some(needsWindow))
  if (windowNeeded && !options.window) {
    throw new Error(`[seam] a rule in "${manifest.name}" judges time; pass { window } to verify()`)
  }
  if (options.window && options.window.start.compare(options.window.end) > 0) {
    throw new Error(`[seam] the window starts after it ends`)
  }
  for (const used of [...toVerify, ...manifest.constraints]) {
    if (isEvent(used) && env.unaccountedEvents.has(JSON.stringify([used.store, used.resource]))) {
      throw new Error(
        `[seam] a setup on this instance may have created ${used.store}.${used.resource} events it could not record; their verification is refused`,
      )
    }
  }
  if (!options.window && (toVerify.some(isEvent) || manifest.constraints.some(isEvent))) {
    throw new Error(
      `[seam] "${manifest.name}" verifies events, which must occur during the run; pass { window } to verify()`,
    )
  }

  const now = internal.now ?? env.clock.now()
  const ruleContext = (spec: ResourceSpec, field: string): RuleContext => ({
    now,
    random: env.random,
    window: options.window,
    precision: spec.precision?.[field],
  })

  /**
   * Discovery through one gate. Every record is copied, so the run never
   * shares adapter-owned values. For events, only those that occurred inside
   * the window (at the store's precision) and that setup did not create.
   */
  const discover = async (store: string, resource: string, filters: readonly Filter[]) => {
    const records = (await env.stores[store]!.discover(resource, filters)).map(
      (record) => toSeamValue(record, `${store}.${resource}`) as Record_,
    )
    if (!isEvent({ store, resource })) return records
    const spec = specOf(env, { store, resource })
    const window = options.window!
    const precision = spec.precision?.[spec.occurredAt!]
    // The same stored forms instantInWindow accepts, for the declared mode.
    const start = storedRange(window.start, precision)[0]
    const end = storedRange(window.end, precision)[1]
    return records.filter((record) => {
      const at = record[spec.occurredAt!]
      return (
        at instanceof Instant &&
        at.compare(start) >= 0 &&
        at.compare(end) <= 0 &&
        !createdBySetup.has(locationId(store, resource, locationOf(spec, record)))
      )
    })
  }

  const failures: Failure[] = []
  const bound = new Map<string, Record_>() // entry -> resource record
  // References resolve through this map; the final pass freezes it, so a
  // reference never depends on the order in which types are solved there.
  let refSource: ReadonlyMap<string, Record_> = bound
  let unboundSource: { has(key: string): boolean } = { has: (key) => unbound.has(key) }
  const unbound = new Map<string, Participant>()
  const failed = new Set<string>()
  const reserved = new Set<string>()
  for (const key of skipped) {
    const entry = carried(key)!
    reserved.add(locationId(entry.store, entry.resource, entry.location!))
  }

  // References resolve through observations only: bound in this run, or carried.
  const resolve = (expr: Expr, path: string): Resolved => {
    if (expr instanceof RefExpr) {
      const fromRun = refSource.get(expr.entry)
      const fromCarried = skipped.includes(expr.entry)
        ? own(carried(expr.entry)?.fields, expr.field)?.value
        : undefined
      const value = fromRun ? own(fromRun, expr.field) : fromCarried
      if (value !== undefined) return { ok: true, expr: new Literal(value) }
      if (unboundSource.has(expr.entry)) {
        return {
          ok: false,
          failure: failure(
            path,
            "ambiguous_identity",
            `ref("${expr.entry}", "${expr.field}"): "${expr.entry}" matches several resources, so its value is unknown`,
          ),
        }
      }
      return {
        ok: false,
        failure: failure(
          path,
          "unresolved",
          `ref("${expr.entry}", "${expr.field}") has no observed value`,
        ),
      }
    }
    if (expr instanceof ObjectExpr || expr instanceof ArrayExpr) {
      for (const ref of refsOf(expr)) {
        const r = resolve(ref, path)
        if (!r.ok) return r
      }
      const substitute = (e: Expr): unknown =>
        e instanceof RefExpr
          ? (resolve(e, path) as { expr: Expr }).expr
          : e instanceof ObjectExpr
            ? new ObjectExpr(
                Object.fromEntries(Object.entries(e.fields).map(([k, v]) => [k, substitute(v)])),
              )
            : e instanceof ArrayExpr
              ? new ArrayExpr(e.items.map(substitute))
              : e
      return { ok: true, expr: substitute(expr) as Expr }
    }
    return { ok: true, expr }
  }

  /** Why `actual` does not satisfy `expr`; empty when it does. */
  const mismatches = (
    expr: Expr,
    actual: SeamValue | undefined,
    path: string,
    ctx: RuleContext,
  ): string[] => {
    if (actual === undefined) return [`${path}: missing`]
    if (expr instanceof GeneratedExpr) return []
    if (expr instanceof Literal) {
      return valueEquals(expr.value, actual)
        ? []
        : [`${path}: expected ${formatValue(expr.value)}, got ${formatValue(actual)}`]
    }
    if (expr instanceof RuleExpr) {
      const verdict = evaluateMembership(expr.rule, actual, ctx)
      return verdict.ok ? [] : [`${path}: ${verdict.reason}`]
    }
    if (expr instanceof ObjectExpr) {
      if (valueKind(actual) !== "object")
        return [`${path}: expected an object, got ${formatValue(actual)}`]
      const object = actual as SeamObject
      const keys = new Set([...Object.keys(expr.fields), ...Object.keys(object)])
      return [...keys].flatMap((key) =>
        key in expr.fields
          ? mismatches(
              expr.fields[key]!,
              Object.hasOwn(object, key) ? object[key] : undefined,
              `${path}.${key}`,
              ctx,
            )
          : [`${path}.${key}: unexpected`],
      )
    }
    if (expr instanceof ArrayExpr) {
      if (!Array.isArray(actual)) return [`${path}: expected an array, got ${formatValue(actual)}`]
      const list = actual as readonly SeamValue[]
      if (list.length !== expr.items.length)
        return [`${path}: expected ${expr.items.length} items, got ${list.length}`]
      return expr.items.flatMap((item, i) => mismatches(item, list[i], `${path}[${i}]`, ctx))
    }
    return [`${path}: unresolved expression`]
  }

  // Secret fields are never returned by the store: they are checked through
  // the adapter (see solveType), not compared here.
  const satisfies = (
    spec: ResourceSpec,
    fields: ReadonlyMap<string, Expr>,
    record: Record_,
    path: string,
  ) =>
    [...fields]
      .filter(([field]) => !spec.secrets?.includes(field))
      .flatMap(([field, expr]) =>
        mismatches(
          expr,
          Object.hasOwn(record, field) ? record[field] : undefined,
          `${path}.${field}`,
          ruleContext(spec, field),
        ),
      )

  const filterOf = (fields: ReadonlyMap<string, Expr>, spec?: ResourceSpec): Filter =>
    Object.fromEntries(
      [...fields]
        .filter(([field, expr]) => expr instanceof Literal && !spec?.secrets?.includes(field))
        .map(([f, expr]) => [f, (expr as Literal).value]),
    )

  const groups = strata(toVerify)
  const typeKey = (e: { store: string; resource: string }) => JSON.stringify([e.store, e.resource])
  const lastStratum = new Map<string, number>()
  const stratumOf = new Map<string, number>()
  groups.forEach((group, index) =>
    group.forEach((entry) => {
      lastStratum.set(typeKey(entry), index)
      stratumOf.set(entry.key, index)
    }),
  )
  // A type's complete scopes take part in its last stratum when everything
  // they reference is observed by then; otherwise in the final pass.
  const scopesReadyAt = (type: string, index: number): boolean =>
    manifest.constraints
      .filter((c) => c.kind === "complete" && typeKey(c) === type)
      .every((c) =>
        [...c.where.values()]
          .flatMap(refsOf)
          .every((ref) => (stratumOf.get(ref.entry) ?? -1) < index),
      )
  const scopesDone = new Set<string>()

  /** Resolves a complete scope's predicate, or reports why it cannot be. */
  const resolveScope = (where: ReadonlyMap<string, Expr>, path: string) => {
    const fields = new Map<string, Expr>()
    for (const [field, expr] of where) {
      const r = resolve(expr, `${path}.${field}`)
      if (!r.ok) return { ok: false as const, failure: r.failure }
      fields.set(field, r.expr)
    }
    return { ok: true as const, fields }
  }

  const explained = new Set<string>()
  const secretMismatch = new Set<string>()

  /**
   * Explains why no resource satisfies an entry. Diagnostics only: the
   * verdict is already decided. When one resource is uniquely closest (fewest
   * mismatching fields), its mismatches are reported field by field.
   */
  const diagnose = async (
    spec: ResourceSpec,
    p: Participant,
    discovered: Record_[],
    store: string,
    resource: string,
  ): Promise<Failure[]> => {
    // The candidate query filtered on every literal, so a resource that
    // differs in one field is not among the discovered ones. With a known
    // key, fetch that resource to compare against.
    const key = spec.key.every((f) => p.fields.get(f) instanceof Literal)
      ? Object.fromEntries(spec.key.map((f) => [f, (p.fields.get(f) as Literal).value]))
      : written.get(p.entry.key)
    const sameLocation = (a: Record_, b: Record_) =>
      valueEquals(locationOf(spec, a) as SeamObject, locationOf(spec, b) as SeamObject)
    // Without a key, each literal is left out once: a resource that differs
    // in one field shows up in one of those queries.
    const literal = filterOf(p.fields, spec)
    const relaxed = key
      ? [key]
      : Object.keys(literal).map((left) =>
          Object.fromEntries(Object.entries(literal).filter(([field]) => field !== left)),
        )
    const nearby = relaxed.length > 0 ? await discover(store, resource, relaxed) : []
    // A location index keeps the merge linear, in discovery order.
    let records = [...discovered]
    const seen = new Set(records.map((r) => locationId(store, resource, locationOf(spec, r))))
    for (const record of nearby) {
      const id = locationId(store, resource, locationOf(spec, record))
      if (!seen.has(id)) {
        seen.add(id)
        records.push(record)
      }
    }
    // Setup's check explains against the row setup wrote, as it decides.
    const writtenAt = selfCheck ? written.get(p.entry.key) : undefined
    if (writtenAt) records = records.filter((r) => sameLocation(r, writtenAt))
    if (records.length === 0) {
      return [
        failure(
          p.entry.key,
          "missing",
          `${p.entry.key}: no ${store}.${resource} resource satisfies the entry`,
        ),
      ]
    }
    const scored = records.map((record) => ({
      record,
      problems: satisfies(spec, p.fields, record, p.entry.key),
    }))
    const best = Math.min(...scored.map((c) => c.problems.length))
    const closest = scored.filter((c) => c.problems.length === best)
    if (closest.length !== 1 || best >= p.fields.size) {
      return [
        failure(
          p.entry.key,
          "missing",
          `${p.entry.key}: no ${store}.${resource} resource satisfies the entry`,
        ),
      ]
    }
    const { record, problems } = closest[0]!
    const rid = locationId(store, resource, locationOf(spec, record))
    explained.add(rid)
    if (problems.length === 0 && secretMismatch.has(`${p.entry.key}|${rid}`)) {
      return [
        failure(p.entry.key, "cell_mismatch", `${p.entry.key}: a secret field does not match`),
      ]
    }
    if (problems.length === 0) {
      return [
        failure(
          p.entry.key,
          "identity_conflict",
          `${p.entry.key}: its resource ${rid} is already held by another entry`,
        ),
      ]
    }
    return problems.map((message) =>
      failure(message.slice(0, message.indexOf(": ")), "cell_mismatch", message),
    )
  }

  /** Solves one resource type: binds forced entries, keeps the rest unbound. */
  const solveType = async (
    store: string,
    resource: string,
    participants: Participant[],
    withScopes: boolean,
  ) => {
    const spec = specOf(env, { store, resource })
    const scopes: { fields: ReadonlyMap<string, Expr>; path: string }[] = []
    if (withScopes) {
      for (const constraint of manifest.constraints) {
        if (
          constraint.kind !== "complete" ||
          constraint.store !== store ||
          constraint.resource !== resource
        )
          continue
        const path = `complete(${store}.${resource})`
        const scope = resolveScope(constraint.where, path)
        if (!scope.ok) failures.push(scope.failure)
        else scopes.push({ fields: scope.fields, path })
      }
    }
    if (participants.length === 0 && scopes.length === 0) return
    const filters = [
      ...participants.map((p) => filterOf(p.fields, spec)),
      ...scopes.map((s) => filterOf(s.fields)),
    ]
    const records = await discover(store, resource, filters)
    const byId = new Map<string, Record_>()
    const required = new Set<string>()
    for (const record of records) {
      const rid = locationId(store, resource, locationOf(spec, record))
      const inScope = scopes.some((s) => satisfies(spec, s.fields, record, s.path).length === 0)
      if (reserved.has(rid)) continue // held by a bound or skipped entry: covered
      byId.set(rid, record)
      if (inScope) required.add(rid)
    }

    // Entries no resource satisfies fail on their own, with a diagnosis. The
    // resource a diagnosis points at is not reported again as unexpected.
    const edges = new Map<string, Set<string>>()
    const live: Participant[] = []
    for (const p of participants) {
      const writtenAt = selfCheck ? written.get(p.entry.key) : undefined
      const ok = new Set(
        [...byId]
          .filter(([rid]) => !writtenAt || rid === locationId(store, resource, writtenAt))
          .filter(([, record]) => satisfies(spec, p.fields, record, p.entry.key).length === 0)
          .map(([rid]) => rid),
      )
      // Secret fields: the adapter checks each remaining candidate.
      for (const [field, expr] of p.fields) {
        if (!spec.secrets?.includes(field)) continue
        for (const rid of [...ok]) {
          const record = byId.get(rid)!
          const matches = await env.stores[store]!.checkSecret!(
            resource,
            locationOf(spec, record),
            field,
            (expr as Literal).value,
          )
          if (!matches) {
            ok.delete(rid)
            secretMismatch.add(`${p.entry.key}|${rid}`)
          }
        }
      }
      if (ok.size > 0) {
        edges.set(p.entry.key, ok)
        live.push(p)
        continue
      }
      failed.add(p.entry.key)
      unbound.delete(p.entry.key)
      failures.push(...(await diagnose(spec, p, records, store, resource)))
    }

    // Independent components are solved separately, so one conflict does not
    // decide unrelated identities.
    const parent = new Map<string, string>()
    const find = (x: string): string => {
      while (parent.get(x) !== x) x = parent.get(x)!
      return x
    }
    const add = (x: string) => parent.has(x) || parent.set(x, x)
    for (const [entry, rs] of edges) {
      add(`e:${entry}`)
      for (const r of rs) {
        add(`r:${r}`)
        parent.set(find(`r:${r}`), find(`e:${entry}`))
      }
    }
    for (const r of explained) required.delete(r)
    for (const r of required) add(`r:${r}`)
    const components = new Map<
      string,
      AssignmentProblem & { edges: Map<string, Set<string>>; required: Set<string> }
    >()
    const component = (root: string) => {
      let c = components.get(root)
      if (!c) components.set(root, (c = { edges: new Map(), required: new Set() }))
      return c
    }
    for (const [entry, rs] of edges) component(find(`e:${entry}`)).edges.set(entry, rs)
    for (const r of required) component(find(`r:${r}`)).required.add(r)

    for (const problem of components.values()) {
      let result = solveAssignment(problem)
      if (!result.valid && result.uncoveredEntries.length === 0) {
        const extra = [...problem.required].sort()
        failures.push(
          failure(
            `complete(${store}.${resource})`,
            "unexpected",
            `resources in a complete scope that no entry can account for, among: ${extra.join(", ")}`,
          ),
        )
        result = solveAssignment({ edges: problem.edges, required: new Set() })
      }
      if (!result.valid) {
        const keys = [...problem.edges.keys()].sort()
        for (const key of keys) {
          failed.add(key)
          unbound.delete(key)
        }
        failures.push(
          failure(
            keys.join(", "),
            "identity_conflict",
            `entries ${keys.join(", ")} cannot each have their own resource`,
          ),
        )
        continue
      }
      for (const [entry, rid] of result.bound) {
        bound.set(entry, byId.get(rid)!)
        unbound.delete(entry)
        reserved.add(rid)
      }
      for (const entry of result.unbound) {
        unbound.set(
          entry,
          live.find((p) => p.entry.key === entry)!,
        )
      }
    }
  }

  for (const [index, group] of groups.entries()) {
    const byType = new Map<string, Participant[]>()
    for (const entry of group) {
      const fields = new Map<string, Expr>()
      let ok = true
      for (const [field, expr] of expected.get(entry.key)!) {
        const r = resolve(expr, `${entry.key}.${field}`)
        if (!r.ok) {
          failures.push(r.failure)
          ok = false
          break
        }
        fields.set(field, r.expr)
      }
      if (!ok) {
        failed.add(entry.key)
        continue
      }
      const list = byType.get(typeKey(entry)) ?? []
      list.push({ entry, fields })
      byType.set(typeKey(entry), list)
    }
    // Entries left unbound by earlier strata take part again.
    for (const p of unbound.values()) {
      const list = byType.get(typeKey(p.entry))
      if (list && !list.some((q) => q.entry.key === p.entry.key)) list.push(p)
    }
    for (const [type, participants] of [...byType].sort(([a], [b]) => (a < b ? -1 : 1))) {
      const { store, resource } = participants[0]!.entry
      const withScopes = lastStratum.get(type) === index && scopesReadyAt(type, index)
      if (withScopes) scopesDone.add(type)
      await solveType(store, resource, participants, withScopes)
    }
  }

  // Final pass: complete scopes not yet decided, with the type's unbound
  // entries. A scope reference resolves only through what was bound before
  // this pass; a reference to an entry still unbound is rejected.
  refSource = new Map(bound)
  unboundSource = new Set(unbound.keys())
  const scoped = new Map(
    manifest.constraints.filter((c) => c.kind === "complete").map((c) => [typeKey(c), c] as const),
  )
  for (const [type, { store, resource }] of [...scoped].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (scopesDone.has(type)) continue
    const participants = [...unbound.values()].filter((p) => typeKey(p.entry) === type)
    await solveType(store, resource, participants, true)
  }

  // Absence constraints and removals.
  for (const constraint of manifest.constraints) {
    if (constraint.kind !== "absent") continue
    const path = `absent(${constraint.store}.${constraint.resource})`
    const scope = resolveScope(constraint.where, path)
    if (!scope.ok) {
      failures.push(scope.failure)
      continue
    }
    const spec = specOf(env, constraint)
    const records = await discover(constraint.store, constraint.resource, [filterOf(scope.fields)])
    for (const record of records) {
      if (satisfies(spec, scope.fields, record, path).length === 0) {
        failures.push(
          failure(
            path,
            "unexpected",
            `${path}: found ${formatValue(locationOf(spec, record) as SeamObject)}`,
          ),
        )
      }
    }
  }
  for (const [key, removal] of removalsToCheck) {
    const location = carried(key)!.location!
    const spec = specOf(env, removal.entry)
    // An adapter may return more than the filter: compare locations.
    const records = (
      await discover(removal.entry.store, removal.entry.resource, [location])
    ).filter((record) =>
      valueEquals(locationOf(spec, record) as SeamObject, location as SeamObject),
    )
    if (records.length > 0)
      failures.push(failure(key, "unexpected", `${key}: removed, but its resource still exists`))
  }

  // The snapshot: facts only.
  const entries = new Map<string, EntryObservation>()
  for (const entry of all) {
    if (skipped.includes(entry.key)) {
      entries.set(entry.key, carried(entry.key)!)
      continue
    }
    const base = { run: id, store: entry.store, resource: entry.resource }
    const record = bound.get(entry.key)
    if (record && !failed.has(entry.key)) {
      const spec = specOf(env, entry)
      entries.set(entry.key, {
        ...base,
        outcome: "verified",
        location: locationOf(spec, record),
        fields: Object.fromEntries(
          Object.entries(record).map(([field, value]) => [
            field,
            { value, provenance: "observed" },
          ]),
        ),
      })
    } else if (unbound.has(entry.key) && !failed.has(entry.key)) {
      entries.set(entry.key, { ...base, outcome: "unbound", fields: {} })
    } else {
      entries.set(entry.key, { ...base, outcome: "failed", fields: {} })
    }
  }
  const passed = failures.length === 0
  return Object.freeze({
    passed,
    failures: Object.freeze(failures),
    skipped: Object.freeze([...skipped].sort()),
    snapshot: freezeSnapshot({
      runId: id,
      passed,
      lineage: manifest.lineage,
      manifest: manifest.name,
      manifestId: manifest.id,
      sandbox: env.sandbox,
      entries: Object.fromEntries(entries),
    }),
  })
}
