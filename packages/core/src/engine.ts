/**
 * Setup and verification (DESIGN.md §8–§10, ADR 0010, ADR 0011).
 * Verification is a short pipeline:
 *
 *   plan (pure) → decide (decide.ts: evidence, domains, search; frozen)
 *   → snapshot → explain (after the decision; it cannot change it)
 */

import type { Clock, Random, TimeWindow } from "./context.js"
import { retainCleanup, type CleanupWrite } from "./cleanup.js"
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
  textOf,
} from "./expr.js"
import { failure, type Failure } from "./failure.js"
import { locate, type Located } from "./location.js"
import type { EntryDef, Manifest } from "./manifest.js"
import { filterOf, satisfies } from "./match.js"
import { coverageOf, type Coverage } from "./coverage.js"
import { decide, fetch, type Bound, type Decision, type MissingContext } from "./decide.js"
import {
  bind,
  dependencyOrder,
  makePlan,
  own,
  requireDiscovery,
  specOf,
  typeKey,
  type Plan,
  type Purpose,
} from "./plan.js"
import { storedRange, type RuleContext } from "./rules.js"
import type { SandboxLedger } from "./sandbox.js"
import { freezeSnapshot, type EntryObservation, type Snapshot } from "./snapshot.js"
import type { Filter, StoreRecord, ResourceSpec, StoreAdapter } from "./store.js"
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
  /**
   * The snapshot of an earlier passed run of this manifest or one of its
   * ancestors: the evidence that the precondition held before the
   * application ran. It supplies pins and carried observations.
   */
  readonly before?: Snapshot
  /** When the application ran. Required when a rule judges time or events are verified. */
  readonly window?: TimeWindow
  /**
   * Explain failures field by field (default true). Explanation runs after
   * the decision and may query the stores again; it never changes the verdict.
   */
  readonly explain?: boolean
}

export interface VerifyResult {
  readonly passed: boolean
  readonly failures: readonly Failure[]
  /** Inherited events carried from the precondition: events are history. */
  readonly carried: readonly string[]
  readonly snapshot: Snapshot
  /**
   * What this verification checked and what it did not (ADR 0015). Derived
   * from the decision after it is made: no query, no search, no values.
   */
  readonly coverage: Coverage
}

/** An ambiguous entry's fields: frozen, without a prototype, so every read is undefined. */
const NO_FIELDS: Readonly<Record<string, undefined>> = Object.freeze(Object.create(null))

/**
 * A record's fields as observations. Secret fields never become
 * observations, even when a store returns them (DESIGN.md §11).
 */
function observe(
  env: RunEnvironment,
  entry: { store: string; resource: string },
  record: StoreRecord,
  provenance: "observed" | "materialized",
) {
  const secrets = new Set(specOf(env, entry).secrets ?? [])
  return Object.fromEntries(
    Object.entries(record)
      .filter(([f]) => !secrets.has(f))
      .map(([f, value]) => [f, { value, provenance }]),
  )
}

function runId(): string {
  return crypto.randomUUID()
}

// ---------------------------------------------------------------------------
// Verification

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
  const byId = new Map<string, StoreRecord>()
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
  return problems.map(({ path, message }) => failure(path, "cell_mismatch", message))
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
    precondition: options.before,
    window: options.window,
  }
  const plan = makePlan(env, manifest, purpose)
  const id = runId()
  const now = env.clock.now()
  const { decision, failures } = await run(env, plan, now, options.explain ?? true)

  // The snapshot: facts only, and only from a satisfied run (ADR 0011 §4).
  const { verdict } = decision
  const entries = new Map<string, EntryObservation>()
  if (verdict === "satisfied") {
    for (const entry of manifest.entries.values()) {
      if (plan.carried.includes(entry.key)) {
        entries.set(entry.key, own(plan.precondition?.entries, entry.key)!)
        continue
      }
      const base = { run: id, store: entry.store, resource: entry.resource }
      const b = decision.bound.get(entry.key)
      entries.set(
        entry.key,
        b
          ? {
              ...base,
              identity: "bound",
              location: b.located.location,
              fields: observe(env, entry, b.record, "observed"),
            }
          : { ...base, identity: "ambiguous", fields: NO_FIELDS },
      )
    }
  }
  const passed = verdict === "satisfied" && failures.length === 0
  return Object.freeze({
    passed,
    failures: Object.freeze(failures),
    carried: Object.freeze([...plan.carried].sort()),
    coverage: coverageOf(env, plan, decision),
    snapshot: freezeSnapshot(
      {
        runId: id,
        verdict,
        manifest: manifest.name,
        manifestId: manifest.id,
        sandbox: env.sandbox,
        sandboxId: env.sandboxId,
        entries: Object.fromEntries(entries),
      },
      manifest,
      env.stores,
    ),
  })
}

// ---------------------------------------------------------------------------
// Setup

const OMIT = Symbol("omit")

/** Setup wrote resources, but the stores do not hold the declared state. */
export class SetupError extends Error {
  constructor(
    message: string,
    readonly failures: readonly Failure[],
    /** Materialized observations for diagnosis. Pass this error to cleanup. */
    readonly materialized: Readonly<Record<string, EntryObservation>>,
    options?: { readonly cause?: unknown },
  ) {
    super(message, options)
    this.name = "SetupError"
  }
}

// Render only declaration names and evidence from the receipt. The cause and
// detailed observations may contain values. Only cleanup can determine removal.
function recoverySummary(order: readonly EntryDef[], writes: readonly CleanupWrite[]): string {
  const lines = order.map(({ key }, index) => {
    const write = writes[index]
    if (!write) return `  ${key}: not attempted`
    const evidence = write.returned
      ? "materialized"
      : write.ownership
        ? "creation confirmed"
        : "write outcome unknown"
    const cleanup = !write.remove
      ? "cleanup unsupported"
      : write.ownership
        ? "conditional cleanup available"
        : "no ownership proof"
    return `  ${key}: ${evidence}, ${cleanup}`
  })
  return [
    ...lines,
    "Use seam.cleanup(error) with the original error. If recovery is incomplete, replace the isolated target before retrying.",
  ].join("\n")
}

export async function setup(env: RunEnvironment, manifest: Manifest): Promise<Snapshot> {
  bind(env, manifest)
  for (const entry of manifest.entries.values()) {
    const spec = specOf(env, entry)
    if (!spec.capabilities.setup || typeof env.stores[entry.store]!.materialize !== "function")
      throw new Error(`[seam] ${entry.store}.${entry.resource} does not support setup`)
    for (const field of spec.requiredOnSetup ?? []) {
      if (!entry.fields.has(field))
        throw new Error(
          `[seam] setup entry "${entry.key}" requires ${entry.store}.${entry.resource}.${field}. Supply a value, reference or rule with a sample.`,
        )
    }
    // Setup's readback knows the complete location of everything it writes.
    requireDiscovery(env, entry, [])
  }
  for (const constraint of manifest.constraints)
    requireDiscovery(env, constraint, [filterOf(constraint.where, specOf(env, constraint))])
  const materialized = new Map<string, EntryObservation>()
  const order = dependencyOrder([...manifest.entries.values()])
  const cleanupWrites: CleanupWrite[] = []
  let reported: SetupError | undefined
  const report: ReportSetupFailure = (message, failures = [], options) => {
    reported = new SetupError(
      message + "\n" + recoverySummary(order, cleanupWrites),
      failures,
      Object.freeze(Object.fromEntries(materialized)),
      options,
    )
    return reported
  }
  try {
    const snapshot = await buildFixture(env, manifest, order, materialized, cleanupWrites, report)
    return retainCleanup(snapshot, env.ledger, cleanupWrites)
  } catch (error) {
    // Every failure after a write attempt keeps its receipt, including errors
    // between writes and while planning or checking the finished fixture.
    if (!reported || error !== reported) {
      if (cleanupWrites.length === 0) throw error
      const last = cleanupWrites[cleanupWrites.length - 1]!
      reported = report(
        `[seam] setup of "${manifest.name}" failed after writing "${last.entry}"`,
        [],
        {
          cause: error,
        },
      )
    }
    throw retainCleanup(reported, env.ledger, cleanupWrites)
  }
}

type ReportSetupFailure = (
  message: string,
  failures?: readonly Failure[],
  options?: ErrorOptions,
) => SetupError

async function buildFixture(
  env: RunEnvironment,
  manifest: Manifest,
  order: readonly EntryDef[],
  materialized: Map<string, EntryObservation>,
  cleanupWrites: CleanupWrite[],
  report: ReportSetupFailure,
): Promise<Snapshot> {
  const id = runId()
  const now = env.clock.now()
  const window = { start: now, end: now }
  const writtenValues = new Map<string, [string, SeamValue][]>()
  const snapshot = (entries: ReadonlyMap<string, EntryObservation>) =>
    freezeSnapshot(
      {
        runId: id,
        verdict: "satisfied",
        manifest: manifest.name,
        manifestId: manifest.id,
        sandbox: env.sandbox,
        sandboxId: env.sandboxId,
        entries: Object.fromEntries(entries),
      },
      manifest,
      env.stores,
    )
  const fail = (failures: readonly Failure[], stage = "final readback") =>
    report(
      `[seam] setup of "${manifest.name}" does not satisfy its own contract during ${stage}:\n${failures
        .map((f) => `  ${f.kind} ${f.path}`)
        .join("\n")}`,
      failures,
    )

  const evaluate = (
    expr: Expr,
    path: string,
    topLevel: boolean,
    ctx: RuleContext,
  ): SeamValue | typeof OMIT => {
    if (expr instanceof Literal) return expr.value
    if (expr instanceof RuleExpr) return expr.rule.sample(ctx)
    if (expr instanceof ConcatExpr)
      return expr.parts
        .map((p) =>
          typeof p === "string" ? p : textOf(p, evaluate(p, path, false, ctx) as SeamValue),
        )
        .join("")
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

  for (const entry of order) {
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
      try {
        const value = evaluate(def.expr, `${entry.key}.${field}`, true, ctx)
        if (value !== OMIT) written.push([field, value])
      } catch (cause) {
        if (!cleanupWrites.length) throw cause
        throw report(
          `[seam] setup of "${manifest.name}" failed evaluating "${entry.key}".${field}`,
          [],
          { cause },
        )
      }
    }
    writtenValues.set(entry.key, written)
    const values = Object.freeze(Object.fromEntries(written)) as StoreRecord

    // An event write is pending until its location is recorded; any failure
    // in between taints the type in the sandbox (ADR 0010 §4).
    const eventType = spec.kind === "event" ? typeKey(entry) : undefined
    const adapter = env.stores[entry.store]!
    const cleanupWrite: CleanupWrite = {
      entry: entry.key,
      store: entry.store,
      resource: entry.resource,
      dependencies: new Set(
        [...entry.fields.values()].flatMap(({ expr }) => refsOf(expr).map((ref) => ref.entry)),
      ),
      remove:
        !eventType && spec.capabilities.cleanup === true && typeof adapter.cleanup === "function"
          ? adapter.cleanup.bind(adapter)
          : undefined,
      returned: false,
    }
    cleanupWrites.push(cleanupWrite)
    let acceptingOwnership = true
    let invalidOwnership = false
    const recordOwnership = (token: object) => {
      if (!acceptingOwnership || invalidOwnership) return
      if (cleanupWrite.ownership || token === null || typeof token !== "object") {
        delete cleanupWrite.ownership
        invalidOwnership = true
      } else cleanupWrite.ownership = token
    }
    let stored: StoreRecord
    let located: Located
    try {
      const raw = await adapter.materialize(
        entry.resource,
        values,
        cleanupWrite.remove ? recordOwnership : undefined,
      )
      stored = toSeamValue(raw, `${entry.key} (stored)`) as StoreRecord
      located = locate(entry.store, entry.resource, spec, stored)
      cleanupWrite.returned = true
      if (eventType) env.ledger.createdEvents.add(located.id)
    } catch (error) {
      if (eventType) env.ledger.tainted.add(eventType)
      throw report(`[seam] setup of "${manifest.name}" failed while writing "${entry.key}"`, [], {
        cause: error,
      })
    } finally {
      acceptingOwnership = false
    }
    materialized.set(entry.key, {
      identity: "bound",
      run: id,
      store: entry.store,
      resource: entry.resource,
      location: located.location,
      fields: observe(env, entry, stored, "materialized"),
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
    if (changed.length > 0) throw fail(changed, `write check for "${entry.key}"`)
  }

  // The fixture check: the same decision kernel, pinned to what setup wrote,
  // with setup's own events as the subject (ADR 0010 §6).
  const written = new Map(
    [...materialized].map(([key, e]) => [
      key,
      (e as Extract<EntryObservation, { identity: "bound" }>).location,
    ]),
  )
  const plan = makePlan(env, manifest, { kind: "fixture", written, now })
  // A check that cannot decide (a store refusing) still keeps the receipt.
  const { decision, failures } = await run(env, plan, now, true).catch((error: unknown) => {
    throw report(`[seam] setup of "${manifest.name}" failed during final readback`, [], {
      cause: error,
    })
  })
  if (decision.verdict !== "satisfied" || failures.length > 0) throw fail(failures)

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
      identity: "bound",
      run: id,
      store: entry.store,
      resource: entry.resource,
      location: b.located.location,
      // Setup constructed these values: later runs recognise its events by it.
      fields: observe(env, entry, b.record, "materialized"),
    })
  }
  if (changed.length > 0) throw fail(changed)
  return snapshot(readback)
}
