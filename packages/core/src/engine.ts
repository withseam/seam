/**
 * Setup and verification (DESIGN.md §8–§10, ADR 0010). Verification is a
 * short pipeline:
 *
 *   plan (pure) → per stratum: resolve → gather evidence (I/O) → decide (pure)
 *   → final barrier → absence and removals → frozen decision → snapshot
 *   → explain (after the decision; it cannot change it)
 */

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
import { locate, type Located } from "./location.js"
import type { EntryDef, Manifest } from "./manifest.js"
import { decideType, filterOf, satisfies } from "./match.js"
import { bind, makePlan, own, specOf, strata, typeKey, type Plan, type Purpose } from "./plan.js"
import { storedRange, type RuleContext } from "./rules.js"
import type { SandboxLedger } from "./sandbox.js"
import { freezeSnapshot, type EntryObservation, type Snapshot } from "./snapshot.js"
import type { Filter, Record_, ResourceSpec, StoreAdapter } from "./store.js"
import { Instant, formatValue, toSeamValue, valueEquals, type SeamValue } from "./values.js"

export interface RunEnvironment {
  /** The sandbox's name and unique id, recorded in snapshots. */
  readonly sandbox: string
  readonly sandboxId: string
  /** The sandbox's event ledger, shared by every instance on the sandbox. */
  readonly ledger: SandboxLedger
  readonly stores: Readonly<Record<string, StoreAdapter>>
  readonly clock: Clock
  readonly random: Random
}

export interface VerifyOptions {
  /** A snapshot of a passed run of this manifest or one of its ancestors. */
  readonly precondition?: Snapshot
  /** When the application ran. Required when a rule judges time or events are verified. */
  readonly window?: TimeWindow
  /**
   * `full` verifies every entry. `delta` verifies the entries that a layer
   * after the precondition added or changed, entries whose references reach
   * them, and inherited entries the precondition did not locate.
   */
  readonly depth?: "full" | "delta"
  /**
   * Explain failures field by field (default true). Explanation runs after
   * the decision and may query the stores again; it never changes the verdict.
   */
  readonly explain?: boolean
}

export interface VerifyResult {
  readonly passed: boolean
  readonly failures: readonly Failure[]
  /** Entries carried from the precondition without being verified. */
  readonly skipped: readonly string[]
  readonly snapshot: Snapshot
}

function runId(): string {
  return crypto.randomUUID()
}

// ---------------------------------------------------------------------------
// Verification

interface Participant {
  readonly entry: EntryDef
  readonly fields: ReadonlyMap<string, Expr>
}

interface Bound {
  readonly record: Record_
  readonly located: Located
}

/** What an entry that no candidate satisfied needs for an explanation. */
interface MissingContext {
  readonly participant: Participant
  readonly spec: ResourceSpec
  readonly records: readonly Record_[]
  readonly secretMismatch: ReadonlySet<string>
}

/** The frozen result of the decision stages. */
interface Decision {
  readonly bound: ReadonlyMap<string, Bound>
  readonly unbound: ReadonlySet<string>
  /** Entries that failed, with the failures that explain them. */
  readonly failedEntries: ReadonlyMap<string, readonly Failure[]>
  /** Failures not tied to one entry: scopes, conflicts, absence, removals. */
  readonly failures: readonly Failure[]
  readonly missing: ReadonlyMap<string, MissingContext>
}

type Resolved = { ok: true; expr: Expr } | { ok: false; failure: Failure }

/** Values a reference can resolve through: bound before this stage, or carried. */
interface View {
  readonly bound: ReadonlyMap<string, Bound>
  readonly unbound: ReadonlySet<string>
}

async function decide(env: RunEnvironment, plan: Plan, now: Instant): Promise<Decision> {
  const { manifest } = plan
  const carried = (key: string): EntryObservation | undefined =>
    own(plan.precondition?.entries, key)
  const skipped = new Set(plan.skipped)
  const ruleContext = (spec: ResourceSpec, field: string): RuleContext => ({
    now,
    random: env.random,
    window: plan.window,
    precision: spec.precision?.[field],
  })

  const bound = new Map<string, Bound>()
  const unbound = new Map<string, Participant>()
  const failedEntries = new Map<string, Failure[]>()
  const failures: Failure[] = []
  const missing = new Map<string, MissingContext>()
  const reserved = new Set(plan.reserved)
  const view = (): View => ({ bound: new Map(bound), unbound: new Set(unbound.keys()) })
  const fail = (key: string, f: Failure | undefined) => {
    failedEntries.set(key, [...(failedEntries.get(key) ?? []), ...(f ? [f] : [])])
    unbound.delete(key)
    bound.delete(key)
  }

  // Skipped persistent entries that something references are read again at
  // their location: references see the current state (ADR 0010 §1).
  const refreshed = new Map<string, Record_ | undefined>()
  for (const key of plan.refresh) {
    const prior = carried(key)!
    const entry = manifest.entries.get(key)!
    const at = locate(entry.store, entry.resource, specOf(env, entry), prior.location!)
    refreshed.set(
      key,
      (await fetch(env, plan, entry.store, entry.resource, [at.location])).get(at.id)?.record,
    )
  }

  /** References resolve through observations only, from a fixed view. */
  const resolve = (expr: Expr, path: string, from: View): Resolved => {
    if (expr instanceof RefExpr) {
      const inRun = from.bound.get(expr.entry)
      const value = inRun
        ? own(inRun.record, expr.field)
        : refreshed.has(expr.entry)
          ? own(refreshed.get(expr.entry), expr.field)
          : skipped.has(expr.entry)
            ? own(carried(expr.entry)?.fields, expr.field)?.value
            : undefined
      if (value !== undefined) return { ok: true, expr: new Literal(value) }
      if (refreshed.has(expr.entry) && refreshed.get(expr.entry) === undefined) {
        return {
          ok: false,
          failure: failure(
            path,
            "unresolved",
            `ref("${expr.entry}", "${expr.field}"): "${expr.entry}" no longer exists at its location`,
          ),
        }
      }
      if (from.unbound.has(expr.entry)) {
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
        const r = resolve(ref, path, from)
        if (!r.ok) return r
      }
      const substitute = (e: Expr): unknown =>
        e instanceof RefExpr
          ? (resolve(e, path, from) as { expr: Expr }).expr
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

  const resolveFields = (fields: ReadonlyMap<string, Expr>, path: string, from: View) => {
    const resolved = new Map<string, Expr>()
    for (const [field, expr] of fields) {
      const r = resolve(expr, `${path}.${field}`, from)
      if (!r.ok) return r
      resolved.set(field, r.expr)
    }
    return { ok: true as const, fields: resolved }
  }

  const lastStratum = new Map<string, number>()
  const stratumOf = new Map<string, number>()
  plan.strata.forEach((group, index) =>
    group.forEach((entry) => {
      lastStratum.set(typeKey(entry), index)
      stratumOf.set(entry.key, index)
    }),
  )
  const scopesOf = (type: string) =>
    manifest.constraints.filter((c) => c.kind === "complete" && typeKey(c) === type)
  // A type's complete scopes take part in its last stratum when everything
  // they reference is decided before it; otherwise at the final barrier.
  const scopesReadyAt = (type: string, index: number) =>
    scopesOf(type).every((c) =>
      [...c.where.values()]
        .flatMap(refsOf)
        .every((ref) => (stratumOf.get(ref.entry) ?? -1) < index),
    )
  const scopesDone = new Set<string>()

  /** Gathers evidence for one resource type (I/O), then decides it (pure). */
  const gatherAndDecide = async (
    store: string,
    resource: string,
    participants: readonly Participant[],
    withScopes: boolean,
    from: View,
  ) => {
    const spec = specOf(env, { store, resource })
    const scopes: { fields: ReadonlyMap<string, Expr>; path: string }[] = []
    if (withScopes) {
      for (const constraint of scopesOf(typeKey({ store, resource }))) {
        const path = `complete(${store}.${resource})`
        const r = resolveFields(constraint.where, path, from)
        if (!r.ok) failures.push(r.failure)
        else scopes.push({ fields: r.fields, path })
      }
    }
    if (participants.length === 0 && scopes.length === 0) return
    const filters = [
      ...participants.map((p) => filterOf(p.fields, spec)),
      ...scopes.map((s) => filterOf(s.fields)),
    ]
    const records = await fetch(env, plan, store, resource, filters)
    const context = (field: string) => ruleContext(spec, field)

    const candidates = new Map<string, Bound>()
    const required = new Set<string>()
    for (const [id, item] of records) {
      if (reserved.has(id)) continue // held by a bound or skipped entry: covered
      candidates.set(id, item)
      if (
        scopes.some((s) => satisfies(spec, s.fields, item.record, s.path, context).length === 0)
      ) {
        required.add(id)
      }
    }

    // Evidence per participant: field constraints and pins (pure), then
    // secret checks (I/O). Pins narrow candidates, never scopes.
    const edges = new Map<string, Set<string>>()
    const secretMismatch = new Map<string, Set<string>>()
    for (const p of participants) {
      const pin = plan.pins.get(p.entry.key)
      const ok = new Set(
        [...candidates]
          .filter(([id]) => !pin || id === pin.id)
          .filter(([, c]) => satisfies(spec, p.fields, c.record, p.entry.key, context).length === 0)
          .map(([id]) => id),
      )
      for (const [field, expr] of p.fields) {
        if (!spec.secrets?.includes(field)) continue
        for (const id of [...ok]) {
          const matches = await env.stores[store]!.checkSecret!(
            resource,
            candidates.get(id)!.located.location,
            field,
            (expr as Literal).value,
          )
          if (!matches) {
            ok.delete(id)
            if (!secretMismatch.has(p.entry.key)) secretMismatch.set(p.entry.key, new Set())
            secretMismatch.get(p.entry.key)!.add(id)
          }
        }
      }
      edges.set(p.entry.key, ok)
    }

    const decided = decideType({ edges, required })
    for (const [entry, id] of decided.bound) {
      bound.set(entry, candidates.get(id)!)
      unbound.delete(entry)
      reserved.add(id)
    }
    for (const entry of decided.unbound) {
      unbound.set(
        entry,
        participants.find((p) => p.entry.key === entry)!,
      )
    }
    for (const entry of decided.missing) {
      const p = participants.find((q) => q.entry.key === entry)!
      fail(
        entry,
        failure(entry, "missing", `${entry}: no ${store}.${resource} resource satisfies the entry`),
      )
      missing.set(entry, {
        participant: p,
        spec,
        records: [...records.values()].map((r) => r.record),
        secretMismatch: secretMismatch.get(entry) ?? new Set(),
      })
    }
    for (const entries of decided.conflicting) {
      for (const entry of entries) fail(entry, undefined)
      failures.push(
        failure(
          entries.join(", "),
          "identity_conflict",
          `entries ${entries.join(", ")} cannot each have their own resource`,
        ),
      )
    }
    for (const { entries, required: extra } of decided.incomplete) {
      for (const entry of entries) fail(entry, undefined)
      const shown = extra.map((id) => formatValue(records.get(id)!.located.location)).join(", ")
      failures.push(
        failure(
          `complete(${store}.${resource})`,
          "unexpected",
          `resources in a complete scope that no entry can account for, among: ${shown}`,
        ),
      )
    }
  }

  // Strata: every stratum resolves against the decisions made before it.
  for (const [index, group] of plan.strata.entries()) {
    const from = view()
    const byType = new Map<string, Participant[]>()
    for (const entry of group) {
      const r = resolveFields(plan.expected.get(entry.key)!, entry.key, from)
      if (!r.ok) {
        fail(entry.key, r.failure)
        continue
      }
      const list = byType.get(typeKey(entry)) ?? []
      list.push({ entry, fields: r.fields })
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
      await gatherAndDecide(store, resource, participants, withScopes, from)
    }
  }

  // Final barrier: every remaining complete scope resolves against the same
  // view, so no scope sees another's results; a reference to an entry still
  // unbound here is rejected (ADR 0004).
  const barrier = view()
  const remaining = new Map(
    manifest.constraints.filter((c) => c.kind === "complete").map((c) => [typeKey(c), c] as const),
  )
  for (const [type, { store, resource }] of [...remaining].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (scopesDone.has(type)) continue
    const participants = [...unbound.values()].filter((p) => typeKey(p.entry) === type)
    await gatherAndDecide(store, resource, participants, true, barrier)
  }

  // Absence and removals.
  const final = view()
  for (const constraint of manifest.constraints) {
    if (constraint.kind !== "absent") continue
    const path = `absent(${constraint.store}.${constraint.resource})`
    const r = resolveFields(constraint.where, path, final)
    if (!r.ok) {
      failures.push(r.failure)
      continue
    }
    const spec = specOf(env, constraint)
    const records = await fetch(env, plan, constraint.store, constraint.resource, [
      filterOf(r.fields),
    ])
    for (const { record, located } of records.values()) {
      if (satisfies(spec, r.fields, record, path, (f) => ruleContext(spec, f)).length === 0) {
        failures.push(
          failure(path, "unexpected", `${path}: found ${formatValue(located.location)}`),
        )
      }
    }
  }
  for (const [key, removal] of plan.removals) {
    const prior = carried(key)!
    const at = locate(
      removal.entry.store,
      removal.entry.resource,
      specOf(env, removal.entry),
      prior.location!,
    )
    const records = await fetch(env, plan, removal.entry.store, removal.entry.resource, [
      at.location,
    ])
    if (records.has(at.id)) {
      failures.push(failure(key, "unexpected", `${key}: removed, but its resource still exists`))
    }
  }

  return Object.freeze({
    bound,
    unbound: new Set(unbound.keys()),
    failedEntries,
    failures,
    missing,
  })
}

/**
 * The only discovery path. Records are copied, located canonically and
 * de-duplicated (two different records at one location are an error); for
 * events, only those that occurred in the window and that no setup created.
 */
async function fetch(
  env: RunEnvironment,
  plan: Plan,
  store: string,
  resource: string,
  filters: readonly Filter[],
): Promise<Map<string, Bound>> {
  const spec = specOf(env, { store, resource })
  const found = new Map<string, Bound>()
  for (const raw of await env.stores[store]!.discover(resource, filters)) {
    const record = toSeamValue(raw, `${store}.${resource}`) as Record_
    const located = locate(store, resource, spec, record)
    const seen = found.get(located.id)
    if (seen) {
      if (!valueEquals(seen.record, record)) {
        throw new Error(
          `[seam] ${store}.${resource} returned two different records at one location ${formatValue(located.location)}`,
        )
      }
      continue
    }
    found.set(located.id, { record, located })
  }
  if (!plan.isEvent({ store, resource })) return found
  const window = plan.window!
  const precision = spec.precision?.[spec.occurredAt!]
  const start = storedRange(window.start, precision)[0]
  const end = storedRange(window.end, precision)[1]
  for (const [id, { record }] of [...found]) {
    const at = record[spec.occurredAt!]
    const inWindow = at instanceof Instant && at.compare(start) >= 0 && at.compare(end) <= 0
    // Store names are sandbox-wide, so location ids identify events for every instance.
    if (!inWindow || plan.excludedEvents.has(id)) found.delete(id)
  }
  return found
}

/**
 * Explains why entries found no resource. Runs after the decision, may query
 * the stores, and only rewrites the failure messages of those entries.
 */
async function explain(
  env: RunEnvironment,
  plan: Plan,
  now: Instant,
  decision: Decision,
): Promise<Map<string, Failure[]>> {
  const explained = new Map<string, Failure[]>()
  for (const [key, context] of decision.missing) {
    try {
      explained.set(key, await explainEntry(env, plan, now, context))
    } catch {
      // A failing explanation never obscures the decided failure.
    }
  }
  return explained
}

async function explainEntry(
  env: RunEnvironment,
  plan: Plan,
  now: Instant,
  context: MissingContext,
): Promise<Failure[]> {
  const { participant: p, spec } = context
  const { store, resource, key } = p.entry
  const ctx = (field: string): RuleContext => ({
    now,
    random: env.random,
    window: plan.window,
    precision: spec.precision?.[field],
  })
  // With a known key (or pin), compare against that resource; otherwise each
  // literal is left out once, so a resource differing in one field shows up.
  const pin = plan.pins.get(key)
  const literal = filterOf(p.fields, spec)
  const keyFilter = spec.key.every((f) => p.fields.get(f) instanceof Literal)
    ? Object.fromEntries(spec.key.map((f) => [f, (p.fields.get(f) as Literal).value]))
    : pin?.location
  const relaxed = keyFilter
    ? [keyFilter]
    : Object.keys(literal).map((left) =>
        Object.fromEntries(Object.entries(literal).filter(([field]) => field !== left)),
      )
  const nearby =
    relaxed.length > 0 ? await fetch(env, plan, store, resource, relaxed) : new Map<string, Bound>()
  const byId = new Map<string, Record_>()
  for (const record of context.records) byId.set(locate(store, resource, spec, record).id, record)
  for (const [id, item] of nearby) if (!byId.has(id)) byId.set(id, item.record)
  const records = [...byId].filter(([id]) => !pin || id === pin.id)
  const generic = [
    failure(key, "missing", `${key}: no ${store}.${resource} resource satisfies the entry`),
  ]
  if (records.length === 0) return generic
  const scored = records.map(([id, record]) => ({
    id,
    problems: satisfies(spec, p.fields, record, key, ctx),
  }))
  const best = Math.min(...scored.map((c) => c.problems.length))
  const closest = scored.filter((c) => c.problems.length === best)
  if (closest.length !== 1 || best >= p.fields.size) return generic
  const { id, problems } = closest[0]!
  if (problems.length === 0 && context.secretMismatch.has(id)) {
    return [failure(key, "cell_mismatch", `${key}: a secret field does not match`)]
  }
  if (problems.length === 0) {
    return [
      failure(key, "identity_conflict", `${key}: its resource is already held by another entry`),
    ]
  }
  return problems.map((message) =>
    failure(message.slice(0, message.indexOf(": ")), "cell_mismatch", message),
  )
}

/** Runs the decision stages, then the explanation. */
async function run(env: RunEnvironment, plan: Plan, now: Instant, explainFailures: boolean) {
  const decision = await decide(env, plan, now)
  const explanations = explainFailures
    ? await explain(env, plan, now, decision)
    : new Map<string, Failure[]>()
  const failures: Failure[] = []
  for (const [key, decided] of decision.failedEntries)
    for (const f of explanations.get(key) ?? decided) failures.push(f)
  for (const f of decision.failures) failures.push(f)
  return { decision, failures }
}

export async function verify(
  env: RunEnvironment,
  manifest: Manifest,
  options: VerifyOptions = {},
): Promise<VerifyResult> {
  const purpose: Purpose = {
    kind: "application",
    precondition: options.precondition,
    window: options.window,
    depth: options.depth ?? "full",
  }
  const plan = makePlan(env, manifest, purpose)
  const id = runId()
  const now = env.clock.now()
  const { decision, failures } = await run(env, plan, now, options.explain ?? true)

  // The snapshot: facts only.
  const entries = new Map<string, EntryObservation>()
  for (const entry of manifest.entries.values()) {
    if (plan.skipped.includes(entry.key)) {
      entries.set(entry.key, own(plan.precondition?.entries, entry.key)!)
      continue
    }
    const base = { run: id, store: entry.store, resource: entry.resource }
    const b = decision.bound.get(entry.key)
    if (b && !decision.failedEntries.has(entry.key)) {
      entries.set(entry.key, {
        ...base,
        outcome: "verified",
        location: b.located.location,
        fields: Object.fromEntries(
          Object.entries(b.record).map(([f, value]) => [f, { value, provenance: "observed" }]),
        ),
      })
    } else if (decision.unbound.has(entry.key) && !decision.failedEntries.has(entry.key)) {
      entries.set(entry.key, { ...base, outcome: "unbound", fields: {} })
    } else {
      entries.set(entry.key, { ...base, outcome: "failed", fields: {} })
    }
  }
  const passed = failures.length === 0
  return Object.freeze({
    passed,
    failures: Object.freeze(failures),
    skipped: Object.freeze([...plan.skipped].sort()),
    snapshot: freezeSnapshot({
      runId: id,
      passed,
      lineage: manifest.lineage,
      manifest: manifest.name,
      manifestId: manifest.id,
      sandbox: env.sandbox,
      sandboxId: env.sandboxId,
      entries: Object.fromEntries(entries),
    }),
  })
}

// ---------------------------------------------------------------------------
// Setup

const OMIT = Symbol("omit")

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

export async function setup(env: RunEnvironment, manifest: Manifest): Promise<Snapshot> {
  bind(env, manifest)
  for (const entry of manifest.entries.values()) {
    for (const [field, def] of entry.fields) assertSampleable(def.expr, `${entry.key}.${field}`)
  }
  const id = runId()
  const now = env.clock.now()
  const window = { start: now, end: now }
  const materialized = new Map<string, EntryObservation>()
  const writtenValues = new Map<string, [string, SeamValue][]>()
  const snapshot = (passed: boolean, entries: ReadonlyMap<string, EntryObservation>) =>
    freezeSnapshot({
      runId: id,
      passed,
      lineage: manifest.lineage,
      manifest: manifest.name,
      manifestId: manifest.id,
      sandbox: env.sandbox,
      sandboxId: env.sandboxId,
      entries: Object.fromEntries(entries),
    })
  const fail = (failures: readonly Failure[]) =>
    new SetupError(
      `[seam] setup of "${manifest.name}" does not satisfy its own contract:\n${failures
        .map((f) => `  ${f.kind} ${f.path}: ${f.message}`)
        .join("\n")}`,
      failures,
      snapshot(false, materialized),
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
      const value = own(materialized.get(expr.entry)?.fields, expr.field)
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
          Object.entries(expr.fields).map(([k, item]) => [
            k,
            evaluate(item, `${path}.${k}`, false, ctx) as SeamValue,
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
      writtenValues.set(entry.key, written)
      const values = Object.freeze(Object.fromEntries(written)) as Record_

      // An event write is pending until its location is recorded; any failure
      // in between taints the type in the sandbox (ADR 0010 §4).
      const eventType = spec.kind === "event" ? typeKey(entry) : undefined
      let stored: Record_
      let located: Located
      try {
        const raw = await env.stores[entry.store]!.materialize(entry.resource, values)
        stored = toSeamValue(raw, `${entry.key} (stored)`) as Record_
        located = locate(entry.store, entry.resource, spec, stored)
        if (eventType) env.ledger.createdEvents.add(located.id)
      } catch (error) {
        if (eventType) env.ledger.tainted.add(eventType)
        throw error
      }
      materialized.set(entry.key, {
        outcome: "materialized",
        run: id,
        store: entry.store,
        resource: entry.resource,
        location: located.location,
        fields: Object.fromEntries(
          Object.entries(stored).map(([f, value]) => [f, { value, provenance: "materialized" }]),
        ),
      })
      // The store must keep exactly what setup wrote.
      const changed: Failure[] = []
      for (const [field, value] of written) {
        if (spec.secrets?.includes(field)) continue // never returned; the fixture check asks the store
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

  // The fixture check: the same decision kernel, pinned to what setup wrote,
  // with setup's own events as the subject (ADR 0010 §6).
  const written = new Map([...materialized].map(([key, e]) => [key, e.location!]))
  const plan = makePlan(env, manifest, { kind: "fixture", written, now })
  const { decision, failures } = await run(env, plan, now, true)
  if (failures.length > 0) throw fail(failures)

  // The fixture is what setup constructed, read back after every write
  // (ADR 0010 §3): each written value must still be there.
  const changed: Failure[] = []
  const readback = new Map<string, EntryObservation>()
  for (const entry of manifest.entries.values()) {
    const b = decision.bound.get(entry.key)!
    const spec = specOf(env, entry)
    for (const [field, value] of writtenValues.get(entry.key)!) {
      if (spec.secrets?.includes(field)) continue
      const current = own(b.record, field)
      if (current === undefined || !valueEquals(current, value)) {
        changed.push(
          failure(
            `${entry.key}.${field}`,
            "cell_mismatch",
            `setup wrote ${formatValue(value)}, but it is now ${current === undefined ? "missing" : formatValue(current)}`,
          ),
        )
      }
    }
    readback.set(entry.key, {
      outcome: "materialized",
      run: id,
      store: entry.store,
      resource: entry.resource,
      location: b.located.location,
      fields: Object.fromEntries(
        Object.entries(b.record).map(([f, value]) => [f, { value, provenance: "observed" }]),
      ),
    })
  }
  if (changed.length > 0) throw fail(changed)
  return snapshot(true, readback)
}
