/**
 * The decision (ADR 0011): verification as constraint satisfaction over the
 * whole manifest.
 *
 * - Variables are the verified entries; a value is a resource of the entry's
 *   type; a solution satisfies all-different, every expression (references
 *   are equalities), completeness and absence.
 * - The verdict depends only on whether a solution exists. An entry is bound
 *   iff every solution gives it the same resource (the backbone).
 *
 * Stages: domains (I/O, reference-free), arc consistency on the binary
 * reference equalities, then a search that branches on the values of
 * referenced fields. With those values fixed, every resource type is an
 * independent assignment problem (`decideType`), so a branch's solutions are
 * exactly the product of its types' valid matchings, and the branches
 * partition the solutions. The first branch with a solution is the witness;
 * each entry the witness binds is then decided by searching for a solution
 * that avoids its resource (a counterexample). The search has one budget;
 * running out is `inconclusive`. */

import type { RuleContext } from "./rules.js"
import {
  ArrayExpr,
  ConcatExpr,
  textOf,
  Expr,
  Literal,
  ObjectExpr,
  RefExpr,
  refsOf,
} from "./expr.js"
import { failure, type Failure } from "./failure.js"
import { locate, type Located } from "./location.js"
import type { EntryDef } from "./manifest.js"
import { decideType, filterOf, satisfies } from "./match.js"
import { own, requireDiscovery, specOf, typeKey, type Plan, type PlanEnvironment } from "./plan.js"
import { storedRange } from "./rules.js"
import type { EntryObservation, Verdict } from "./snapshot.js"
import type { Filter, StoreRecord, ResourceSpec } from "./store.js"
import type { Random } from "./context.js"
import {
  Bytes,
  Decimal,
  Instant,
  LocalDate,
  LocalDateTime,
  formatValue,
  toSeamValue,
  valueEquals,
  type SeamObject,
  type SeamValue,
} from "./values.js"

/**
 * Work one decision may spend searching branches before it is inconclusive:
 * each evaluated branch costs the total size of the domains. A decision
 * that needs no branching is never charged.
 */
export const SEARCH_BUDGET = 5_000_000

export interface DecideEnvironment extends PlanEnvironment {
  readonly random: Random
}

export interface Participant {
  readonly entry: EntryDef
  readonly fields: ReadonlyMap<string, Expr>
}

export interface Bound {
  readonly record: StoreRecord
  readonly located: Located
}

export interface MissingContext {
  readonly participant: Participant
  readonly spec: ResourceSpec
  readonly records: readonly StoreRecord[]
  readonly secretMismatch: ReadonlySet<string>
}

export interface Decision {
  readonly verdict: Verdict
  /** Where the budget ran out, when inconclusive. */
  readonly inconclusivePhase?: "witness" | "identity"
  /** The backbone, when the verdict is satisfied. */
  readonly bound: ReadonlyMap<string, Bound>
  readonly ambiguous: ReadonlySet<string>
  /** Diagnosis of a violated or inconclusive run: entries, with their failures. */
  readonly failedEntries: ReadonlyMap<string, readonly Failure[]>
  /** Diagnosis not tied to one entry: scopes, conflicts, absence, removals, budget. */
  readonly failures: readonly Failure[]
  /** Entries to explain field by field. */
  readonly missing: ReadonlyMap<string, MissingContext>
  /** The resource types this decision read, for coverage. */
  readonly read: readonly { readonly store: string; readonly resource: string }[]
}

type Bounded = { readonly id: string } & Bound

/** A dead end the search met first: the diagnosis of a violated run. */
interface DeadEnd {
  readonly failedEntries: Map<string, Failure[]>
  readonly failures: Failure[]
  readonly missing: Map<string, MissingContext>
}

const pairKey = (entry: string, field: string) => JSON.stringify([entry, field])

export async function decide(
  env: DecideEnvironment,
  plan: Plan,
  now: Instant,
  /** Internal: tests pass a small budget; callers use the default. */
  budget: number = SEARCH_BUDGET,
): Promise<Decision> {
  const { manifest } = plan
  const reads = new Map<string, { store: string; resource: string }>()
  const readList = () =>
    Object.freeze([...reads].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, t]) => Object.freeze(t)))
  const entries = plan.toVerify
  const variables = new Set(entries.map((e) => e.key))
  const carriedEvents = new Set(plan.carried)
  const carriedValue = (entry: string, field: string): SeamValue | undefined => {
    const o = own(plan.precondition?.entries, entry)
    return o?.identity === "bound" ? own(o.fields, field)?.value : undefined
  }
  const context =
    (spec: ResourceSpec) =>
    (field: string): RuleContext => ({
      now,
      random: env.random,
      window: plan.window,
      precision: spec.precision?.[field],
    })

  // References to carried events are constants (ADR 0011 §1).
  const unresolved: Failure[] = []
  const constants = (fields: ReadonlyMap<string, Expr>, path: string) => {
    const out = new Map<string, Expr>()
    for (const [field, e] of fields) {
      const s = substitute(e, (ref) =>
        carriedEvents.has(ref.entry) ? carriedValue(ref.entry, ref.field) : KEEP,
      )
      if (s === undefined) {
        unresolved.push(
          failure(
            `${path}.${field}`,
            "unresolved",
            `a reference in ${path}.${field} has no observed value`,
          ),
        )
        return undefined
      }
      out.set(field, s)
    }
    return out
  }
  const isLinked = (e: Expr) => refsOf(e).some((ref) => variables.has(ref.entry))

  interface Var {
    readonly entry: EntryDef
    readonly spec: ResourceSpec
    readonly free: ReadonlyMap<string, Expr>
    readonly linked: ReadonlyMap<string, Expr>
    readonly all: ReadonlyMap<string, Expr>
  }
  const vars = new Map<string, Var>()
  const unresolvedEntries = new Set<string>()
  for (const entry of entries) {
    const all = constants(plan.expected.get(entry.key)!, entry.key)
    if (!all) {
      unresolvedEntries.add(entry.key)
      continue
    }
    const free = new Map([...all].filter(([, e]) => !isLinked(e)))
    const linked = new Map([...all].filter(([, e]) => isLinked(e)))
    vars.set(entry.key, { entry, spec: specOf(env, entry), free, linked, all })
  }
  const scopes = manifest.constraints.map((c, index) => {
    const label = `${c.kind}(${c.store}.${c.resource})`
    return { c, index, label, where: constants(c.where, label) }
  })

  // Evidence: one read per resource type, with reference-free filters, so
  // the read is a superset of every candidate (ADR 0006).
  const types = new Map<string, { store: string; resource: string; filters: Filter[] }>()
  const want = (e: { store: string; resource: string }, filter: Filter) => {
    const t = types.get(typeKey(e)) ?? { store: e.store, resource: e.resource, filters: [] }
    t.filters.push(filter)
    types.set(typeKey(e), t)
  }
  for (const v of vars.values()) {
    // A pin already restricts the candidate to its exact location. Use it for
    // partitioned discovery, with separate filters for scopes on the same type.
    const pin = plan.pins.get(v.entry.key)
    want(
      v.entry,
      pin && typeof v.spec.capabilities.discover === "object"
        ? pin.location
        : filterOf(v.free, v.spec),
    )
  }
  for (const s of scopes) {
    if (!s.where) continue
    want(s.c, filterOf(new Map([...s.where].filter(([, e]) => !isLinked(e)))))
  }
  const records = new Map<string, Map<string, Bound>>()
  for (const [type, { store, resource, filters }] of [...types].sort(([a], [b]) =>
    a < b ? -1 : 1,
  )) {
    reads.set(type, { store, resource })
    records.set(type, await fetch(env, plan, store, resource, union(filters)))
  }

  // Domains: reference-free constraints, pins, reservations, secrets.
  // Candidates come from an index on one scalar literal: an index only
  // narrows which records are checked, every check still runs below.
  const indexes = new Map<string, Map<string, [string, Bound][]>>()
  const indexOf = (type: string, field: string) => {
    const k = JSON.stringify([type, field])
    let index = indexes.get(k)
    if (!index) {
      index = new Map()
      for (const entry of records.get(type)!) {
        if (!Object.hasOwn(entry[1].record, field)) continue
        const key = valueKey(entry[1].record[field]!)
        if (!index.has(key)) index.set(key, [])
        index.get(key)!.push(entry)
      }
      indexes.set(k, index)
    }
    return index
  }
  const candidatesOf = (v: Var): Iterable<[string, Bound]> => {
    const type = typeKey(v.entry)
    const pin = plan.pins.get(v.entry.key)
    if (pin) {
      const item = records.get(type)!.get(pin.id)
      return item ? [[pin.id, item]] : []
    }
    // The most selective index wins: a literal, or `g = ref(t, f)`
    // with t's domain known (only records whose g is one of t's values can
    // be in a solution, which removes no solution).
    let best: [string, Bound][] | undefined
    const consider = (list: [string, Bound][]) => {
      if (!best || list.length < best.length) best = list
    }
    for (const [field, e] of v.free) {
      if (!(e instanceof Literal) || v.spec.secrets?.includes(field)) continue
      consider(indexOf(type, field).get(valueKey(e.value)) ?? [])
    }
    for (const [field, e] of v.linked) {
      // An empty target fails on its own; the referrer keeps its own candidates for diagnosis.
      if (!(e instanceof RefExpr) || !domains.get(e.entry)?.length) continue
      const keys = domains
        .get(e.entry)!
        .flatMap((r) => (Object.hasOwn(r.record, e.field) ? [valueKey(r.record[e.field]!)] : []))
      const index = indexOf(type, field)
      consider([...new Set(keys)].flatMap((k) => index.get(k) ?? []))
    }
    if (best) return best
    return records.get(type)!
  }
  /** Records satisfying resolved fields; the index only narrows what is checked. */
  const matching = (
    type: string,
    spec: ResourceSpec,
    where: ReadonlyMap<string, Expr>,
    label: string,
  ): [string, Bound][] => {
    let candidates: Iterable<[string, Bound]> = records.get(type)!
    for (const [field, e] of [...where].sort(([a], [b]) => (a < b ? -1 : 1))) {
      if (!(e instanceof Literal) || spec.secrets?.includes(field)) continue
      candidates = indexOf(type, field).get(valueKey(e.value)) ?? []
      break
    }
    return [...candidates].filter(
      ([, item]) => satisfies(spec, where, item.record, label, context(spec)).length === 0,
    )
  }
  const domains = new Map<string, Bounded[]>()
  const secretMismatch = new Map<string, Set<string>>()
  // In dependency order, so a referenced entry's domain is known first.
  const ordered = plan.order.filter((e) => vars.has(e.key))
  for (const [key, v] of ordered.map((e) => [e.key, vars.get(e.key)!] as const)) {
    const pin = plan.pins.get(key)
    const domain: Bounded[] = []
    for (const [id, item] of candidatesOf(v)) {
      if (plan.reserved.has(id) || (pin && pin.id !== id)) continue
      if (satisfies(v.spec, v.free, item.record, key, context(v.spec)).length > 0) continue
      let secretsOk = true
      for (const [field, e] of v.free) {
        if (!v.spec.secrets?.includes(field)) continue
        const ok = await env.stores[v.entry.store]!.checkSecret!(
          v.entry.resource,
          item.located.location,
          field,
          (e as Literal).value,
        )
        if (!ok) {
          secretsOk = false
          if (!secretMismatch.has(key)) secretMismatch.set(key, new Set())
          secretMismatch.get(key)!.add(id)
        }
      }
      if (secretsOk) domain.push({ id, ...item })
    }
    domains.set(key, domain)
  }

  const missingContext = (key: string, fields: ReadonlyMap<string, Expr>): MissingContext => {
    const v = vars.get(key)!
    return {
      participant: { entry: v.entry, fields },
      spec: v.spec,
      records: [...records.get(typeKey(v.entry))!.values()].map((b) => b.record),
      secretMismatch: secretMismatch.get(key) ?? new Set(),
    }
  }
  const missingFailure = (key: string) => {
    const { store, resource } = vars.get(key)!.entry
    return failure(key, "missing", `${key}: no ${store}.${resource} resource satisfies the entry`)
  }
  const removalFailures = await checkRemovals(env, plan, reads)
  const violated = (dead: DeadEnd): Decision =>
    Object.freeze({
      verdict: "violated" as const,
      bound: new Map(),
      ambiguous: new Set<string>(),
      failedEntries: dead.failedEntries,
      failures: [...dead.failures, ...removalFailures],
      missing: dead.missing,
      read: readList(),
    })

  // A removal that did not happen disproves the contract, whatever the search would find.
  if (removalFailures.length > 0)
    return violated({ failedEntries: new Map(), failures: [], missing: new Map() })

  if (unresolvedEntries.size > 0 || scopes.some((s) => !s.where)) {
    return violated({
      failedEntries: new Map(
        [...unresolvedEntries].map((k) => [
          k,
          unresolved.filter((f) => f.path.startsWith(`${k}.`)),
        ]),
      ),
      failures: unresolved.filter(
        (f) => ![...unresolvedEntries].some((k) => f.path.startsWith(`${k}.`)),
      ),
      missing: new Map(),
    })
  }

  // Referenced fields: the values the search branches on.
  const pairs = new Map<string, { entry: string; field: string }>()
  const checkedText = new Set<string>()
  const note = (e: Expr) => {
    // Validate before search, so invalid candidates cannot be hidden by an early witness.
    for (const ref of refsOf(e, true)) {
      const k = pairKey(ref.entry, ref.field)
      if (checkedText.has(k)) continue
      checkedText.add(k)
      for (const row of domains.get(ref.entry) ?? []) {
        if (Object.hasOwn(row.record, ref.field)) textOf(ref, row.record[ref.field]!)
      }
    }
    for (const ref of refsOf(e))
      if (variables.has(ref.entry))
        pairs.set(pairKey(ref.entry, ref.field), { entry: ref.entry, field: ref.field })
  }
  for (const v of vars.values()) for (const e of v.linked.values()) note(e)
  for (const s of scopes) for (const e of s.where!.values()) note(e)

  // Arc consistency on the binary reference equalities `e.g = ref(t, f)`.
  // It removes only resources no solution can use.
  const initial = new Map(domains) // before propagation: what diagnosis reasons about
  const binary: { e: string; g: string; t: string; f: string }[] = []
  for (const [key, v] of [...vars].sort(([a], [b]) => (a < b ? -1 : 1))) {
    for (const [g, e] of v.linked) {
      if (e instanceof RefExpr) binary.push({ e: key, g, t: e.entry, f: e.field })
    }
  }
  const valuesIn = (from: ReadonlyMap<string, Bounded[]>, key: string, field: string) =>
    distinct(
      from.get(key)!.flatMap((r) => (Object.hasOwn(r.record, field) ? [r.record[field]!] : [])),
    )
  const keep = (key: string, field: string, allowed: readonly SeamValue[]) => {
    const before = domains.get(key)!
    // By canonical key: equal values share a key, so nothing a solution uses is removed.
    const keys = new Set(allowed.map(valueKey))
    const after = before.filter(
      (r) => Object.hasOwn(r.record, field) && keys.has(valueKey(r.record[field]!)),
    )
    domains.set(key, after)
    return after.length !== before.length
  }
  for (let changed = true; changed;) {
    changed = false
    for (const { e, g, t, f } of binary) {
      if (keep(e, g, valuesIn(domains, t, f))) changed = true
      if (keep(t, f, valuesIn(domains, e, g))) changed = true
    }
  }

  const pairsOf = new Map<string, { entry: string; field: string; k: string }[]>()
  for (const [k, p] of pairs) {
    if (!pairsOf.has(p.entry)) pairsOf.set(p.entry, [])
    pairsOf.get(p.entry)!.push({ ...p, k })
  }
  const needs = new Map<string, ReadonlySet<string>>() // entry → the pairs it depends on
  for (const [key, v] of vars) {
    const set = new Set<string>()
    for (const e of v.linked.values())
      for (const ref of refsOf(e))
        if (variables.has(ref.entry)) set.add(pairKey(ref.entry, ref.field))
    for (const p of pairsOf.get(key) ?? []) set.add(p.k)
    needs.set(key, set)
  }
  const varsByType = new Map<string, string[]>()
  for (const [key, v] of [...vars].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (!varsByType.has(typeKey(v.entry))) varsByType.set(typeKey(v.entry), [])
    varsByType.get(typeKey(v.entry))!.push(key)
  }
  const typeKeys = [
    ...new Set([
      ...[...vars.values()].map((v) => typeKey(v.entry)),
      ...scopes.filter((s) => s.c.kind === "complete").map((s) => typeKey(s.c)),
    ]),
  ].sort()

  /**
   * One branch: the referenced values are fixed (or, for diagnosis, only
   * some). Entries whose references are all fixed get exact edges; the
   * others keep their domain. Completeness and absence apply where their
   * references are fixed. Returns the per-type decisions and what failed.
   */
  const evaluate = (
    values: ReadonlyMap<string, SeamValue>,
    from: ReadonlyMap<string, Bounded[]>,
    shownFields: (key: string) => ReadonlyMap<string, Expr>,
    forbid?: { readonly key: string; readonly id: string },
  ) => {
    const fixed = (e: Expr) =>
      refsOf(e).every(
        (ref) => !variables.has(ref.entry) || values.has(pairKey(ref.entry, ref.field)),
      )
    const resolve = (e: Expr) => substitute(e, (ref) => fixedOr(values, ref))!
    const dead: DeadEnd = { failedEntries: new Map(), failures: [], missing: new Map() }
    const decided: { key: string; id: string | null; resource?: Bounded }[] = []
    for (const type of typeKeys) {
      const { store, resource } = types.get(type)!
      const spec = specOf(env, { store, resource })
      const edges = new Map<string, Set<string>>()
      const byId = new Map<string, Bounded>()
      for (const key of varsByType.get(type) ?? []) {
        const v = vars.get(key)!
        const ownPairs = (pairsOf.get(key) ?? []).filter((p) => values.has(p.k))
        const linked = new Map(
          [...v.linked].filter(([, e]) => fixed(e)).map(([f, e]) => [f, resolve(e)]),
        )
        const list = from
          .get(key)!
          .filter(
            (r) =>
              !(forbid && forbid.key === key && forbid.id === r.id) &&
              ownPairs.every(
                (p) =>
                  Object.hasOwn(r.record, p.field) &&
                  valueEquals(r.record[p.field]!, values.get(p.k)!),
              ) &&
              satisfies(v.spec, linked, r.record, key, context(v.spec)).length === 0,
          )
        for (const r of list) byId.set(r.id, r)
        edges.set(key, new Set(list.map((r) => r.id)))
      }
      const complete = scopes.filter(
        (s) =>
          s.c.kind === "complete" && typeKey(s.c) === type && [...s.where!.values()].every(fixed),
      )
      const required = new Set<string>()
      for (const sc of complete) {
        const where = new Map([...sc.where!].map(([f, e]) => [f, resolve(e)]))
        for (const [id] of matching(type, spec, where, sc.label))
          if (!plan.reserved.has(id)) required.add(id)
      }
      const d = decideType({ edges, required })
      for (const key of d.missing) {
        dead.failedEntries.set(key, [missingFailure(key)])
        dead.missing.set(key, missingContext(key, shownFields(key)))
      }
      for (const group of d.conflicting) {
        for (const key of group) if (!dead.failedEntries.has(key)) dead.failedEntries.set(key, [])
        dead.failures.push(
          failure(
            group.join(", "),
            "identity_conflict",
            `entries ${group.join(", ")} cannot each have their own resource`,
          ),
        )
      }
      for (const { entries: group, required: extra } of d.incomplete) {
        for (const key of group) if (!dead.failedEntries.has(key)) dead.failedEntries.set(key, [])
        const at = extra
          .map((id) => formatValue(records.get(type)!.get(id)!.located.location))
          .join(", ")
        dead.failures.push(
          failure(
            `complete(${store}.${resource})`,
            "unexpected",
            `resources in a complete scope that no entry can account for, among: ${at}`,
          ),
        )
      }
      for (const [key, id] of d.bound) decided.push({ key, id, resource: byId.get(id)! })
      for (const key of d.ambiguous) decided.push({ key, id: null })
    }
    for (const s of scopes) {
      if (s.c.kind !== "absent" || ![...s.where!.values()].every(fixed)) continue
      const spec = specOf(env, s.c)
      const where = new Map([...s.where!].map(([f, e]) => [f, resolve(e)]))
      for (const [, { located }] of matching(typeKey(s.c), spec, where, s.label))
        dead.failures.push(
          failure(s.label, "unexpected", `${s.label}: found ${formatValue(located.location)}`),
        )
    }
    const ok = dead.failedEntries.size === 0 && dead.failures.length === 0
    return { ok, dead, decided }
  }

  /**
   * Diagnosis of a violated run, independent of the search: references with
   * a single possible value (before propagation) are fixed and shown
   * resolved; every entry and scope is judged against that.
   */
  const diagnose = (): DeadEnd => {
    const values = new Map<string, SeamValue>()
    for (const [k, p] of pairs) {
      const vs = valuesIn(initial, p.entry, p.field)
      if (vs.length === 1) values.set(k, vs[0]!)
    }
    const shownFields = (key: string) =>
      new Map(
        [...vars.get(key)!.all].map(([f, e]) => [f, substitute(e, (ref) => fixedOr(values, ref))!]),
      )
    const { ok, dead } = evaluate(values, initial, shownFields)
    if (!ok) {
      // A reference to a failed entry has no value to show: it fails too.
      const failed = new Set(dead.failedEntries.keys())
      for (const [key, v] of [...vars].sort(([a], [b]) => (a < b ? -1 : 1))) {
        if (failed.has(key)) continue
        for (const [field, e] of v.linked) {
          const ref = refsOf(e).find(
            (r) => failed.has(r.entry) && !values.has(pairKey(r.entry, r.field)),
          )
          if (!ref) continue
          dead.failedEntries.set(key, [
            ...(dead.failedEntries.get(key) ?? []),
            failure(
              `${key}.${field}`,
              "unresolved",
              `ref("${ref.entry}", "${ref.field}"): "${ref.entry}" failed, so its value is unknown`,
            ),
          ])
        }
      }
      return dead
    }
    return {
      failedEntries: new Map(),
      failures: [
        failure(
          manifest.name,
          "missing",
          `no assignment of resources satisfies every entry, reference and scope together`,
        ),
      ],
      missing: new Map(),
    }
  }

  if ([...vars.keys()].some((k) => domains.get(k)!.length === 0)) return violated(diagnose())

  // The search. Pairs with fewer values first; ties by key, so the order of
  // declarations and resources never matters.
  // A referenced field with one possible value is fixed, not branched on.
  const fixedValues = new Map<string, SeamValue>()
  const order: { k: string; values: SeamValue[] }[] = []
  for (const [k, p] of pairs) {
    const values = valuesIn(domains, p.entry, p.field)
    if (values.length === 1) fixedValues.set(k, values[0]!)
    else order.push({ k, values })
  }
  order.sort((a, b) => a.values.length - b.values.length || (a.k < b.k ? -1 : 1))
  const noFields = () => new Map<string, Expr>()

  type Leaf = ReturnType<typeof evaluate>["decided"]
  const cost = Math.max(
    1,
    [...domains.values()].reduce((n, d) => n + d.length, 0),
  )
  let spent = 0
  let exhausted = false
  // A type is static when no branching value reaches it: every branch poses
  // the same problem for it, so the witness's forced edges are exact there.
  const branching = new Set(order.map((o) => o.k))
  const dynamic = new Set<string>()
  for (const [key, v] of vars)
    if ([...needs.get(key)!].some((k) => branching.has(k))) dynamic.add(typeKey(v.entry))
  for (const sc of scopes)
    if (
      sc.c.kind === "complete" &&
      [...sc.where!.values()].some((e) =>
        refsOf(e).some((r) => branching.has(pairKey(r.entry, r.field))),
      )
    )
      dynamic.add(typeKey(sc.c))
  /**
   * Depth-first over the branching values, pruned by the relaxation in which
   * unfixed references are unconstrained (it only admits more solutions).
   * Returns the first branch with a solution, honouring `forbid`.
   */
  const search = (forbid?: { key: string; id: string }): Leaf | undefined => {
    const values = new Map(fixedValues)
    const walk = (i: number): Leaf | undefined => {
      if (order.length > 0 && (spent += cost) > budget) {
        exhausted = true
        return undefined
      }
      const { ok, decided } = evaluate(values, domains, noFields, forbid)
      if (!ok) return undefined
      if (i === order.length) return decided
      const p = order[i]!
      for (const value of p.values) {
        values.set(p.k, value)
        const found = walk(i + 1)
        values.delete(p.k)
        if (found || exhausted) return found
      }
      return undefined
    }
    return walk(0)
  }

  // The witness, then the backbone by counterexample (ADR 0011, procedure).
  const witness = search()
  let solutions = witness ? 1 : 0
  const forced = new Map<string, Bounded | null>() // the resource in every solution found, or null
  if (witness) {
    for (const { key, id, resource } of witness) forced.set(key, id ? resource! : null)
    const learn = (leaf: Leaf) => {
      solutions++
      for (const { key, id } of leaf) {
        const seen = forced.get(key)
        if (seen && seen.id !== id) forced.set(key, null)
      }
    }
    for (const key of [...vars.keys()].sort()) {
      if (exhausted) break
      const seen = forced.get(key)
      if (!seen || !dynamic.has(typeKey(vars.get(key)!.entry))) continue
      const other = search({ key, id: seen.id })
      if (other) learn(other)
    }
  }
  if (exhausted) {
    return Object.freeze({
      verdict: "inconclusive" as const,
      read: readList(),
      inconclusivePhase: solutions > 0 ? ("identity" as const) : ("witness" as const),
      bound: new Map(),
      ambiguous: new Set<string>(),
      failedEntries: new Map(),
      failures: [
        failure(
          manifest.name,
          "inconclusive",
          solutions > 0
            ? `a solution exists, but the search budget ran out before every identity was decided`
            : `the search budget ran out before a solution was found or ruled out`,
        ),
        ...removalFailures,
      ],
      missing: new Map(),
    })
  }
  if (solutions === 0) return violated(diagnose())

  const bound = new Map<string, Bound>()
  const ambiguous = new Set<string>()
  for (const key of vars.keys()) {
    const r = forced.get(key)
    if (r) bound.set(key, { record: r.record, located: r.located })
    else ambiguous.add(key)
  }
  return Object.freeze({
    verdict: "satisfied" as const,
    read: readList(),
    bound,
    ambiguous,
    failedEntries: new Map(),
    failures: [],
    missing: new Map(),
  })
}

/** Removals are transitions, checked where the before snapshot bound the resource. */
async function checkRemovals(
  env: DecideEnvironment,
  plan: Plan,
  reads: Map<string, { store: string; resource: string }>,
): Promise<Failure[]> {
  const failures: Failure[] = []
  for (const [key, removal] of plan.removals) {
    const prior = own(plan.precondition?.entries, key) as Extract<
      EntryObservation,
      { identity: "bound" }
    >
    const at = locate(
      removal.entry.store,
      removal.entry.resource,
      specOf(env, removal.entry),
      prior.location,
    )
    reads.set(typeKey(removal.entry), {
      store: removal.entry.store,
      resource: removal.entry.resource,
    })
    const found = await fetch(env, plan, removal.entry.store, removal.entry.resource, [at.location])
    if (found.has(at.id))
      failures.push(failure(key, "unexpected", `${key}: removed, but its resource still exists`))
  }
  return failures
}

const KEEP = Symbol("keep")

/** The fixed value of a reference, `null` included, or KEEP when unfixed. */
function fixedOr(values: ReadonlyMap<string, SeamValue>, ref: RefExpr): SeamValue | typeof KEEP {
  const k = pairKey(ref.entry, ref.field)
  return values.has(k) ? values.get(k)! : KEEP
}

/** Replaces references; `undefined` when a referenced value is missing. */
function substitute(
  expr: Expr,
  lookup: (ref: RefExpr) => SeamValue | undefined | typeof KEEP,
): Expr | undefined {
  if (expr instanceof ConcatExpr) {
    const parts: (string | RefExpr)[] = []
    for (const p of expr.parts) {
      if (typeof p === "string") {
        parts.push(p)
        continue
      }
      const v = lookup(p)
      if (v === undefined) return undefined
      parts.push(v === KEEP ? p : textOf(p, v))
    }
    return parts.every((p) => typeof p === "string")
      ? new Literal(parts.join(""))
      : new ConcatExpr(parts)
  }
  if (expr instanceof RefExpr) {
    const v = lookup(expr)
    return v === KEEP ? expr : v === undefined ? undefined : new Literal(v)
  }
  if (expr instanceof ObjectExpr) {
    // Built with fromEntries: an own `__proto__` key stays a field.
    const fields: [string, Expr][] = []
    for (const [k, item] of Object.entries(expr.fields)) {
      const s = substitute(item, lookup)
      if (!s) return undefined
      fields.push([k, s])
    }
    return new ObjectExpr(Object.fromEntries(fields))
  }
  if (expr instanceof ArrayExpr) {
    const items: Expr[] = []
    for (const item of expr.items) {
      const s = substitute(item, lookup)
      if (!s) return undefined
      items.push(s)
    }
    return new ArrayExpr(items)
  }
  return expr
}

/** Filters for one read: an empty filter already reads everything. */
function union(filters: readonly Filter[]): Filter[] {
  if (filters.some((f) => Object.keys(f).length === 0)) return [{}]
  const seen = new Map<string, Filter>()
  for (const f of filters) {
    const id = valueKey(f as SeamObject)
    if (!seen.has(id)) seen.set(id, f)
  }
  return [...seen.values()]
}

/**
 * A canonical key: equal values (Seam equality) always have the same key, for
 * every kind. Object keys are sorted. Only NaN shares a key with a value it
 * is not equal to (itself); every use of the key re-checks or is a pruning.
 */
export function valueKey(v: SeamValue): string {
  if (v === null) return "z"
  switch (typeof v) {
    case "string":
      return `s${JSON.stringify(v)}`
    case "number":
      return `n${v}`
    case "boolean":
      return `b${v}`
    case "bigint":
      return `i${v}`
  }
  if (v instanceof Bytes) return `y${v.toBase64()}`
  if (v instanceof Decimal) return `d${v.canonical}`
  if (v instanceof Instant) return `t${v.epochNanoseconds}`
  if (v instanceof LocalDateTime) return `T${v.iso}`
  if (v instanceof LocalDate) return `D${v.iso}`
  if (Array.isArray(v)) return `[${JSON.stringify(v.map(valueKey))}`
  const o = v as SeamObject
  return `{${JSON.stringify(
    Object.keys(o)
      .sort()
      .map((k) => [k, valueKey(o[k]!)]),
  )}`
}

/** Distinct values in canonical order, so discovery order never matters. */
function distinct(values: readonly SeamValue[]): SeamValue[] {
  const byKey = new Map<string, SeamValue>()
  for (const v of values) if (!byKey.has(valueKey(v))) byKey.set(valueKey(v), v)
  return [...byKey].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, v]) => v)
}

/**
 * The only discovery path. Records are copied, located canonically and
 * de-duplicated (two different records at one location are an error); for
 * events, only those that occurred in the window and that no setup created.
 */
export async function fetch(
  env: PlanEnvironment,
  plan: Plan,
  store: string,
  resource: string,
  filters: readonly Filter[],
): Promise<Map<string, Bound>> {
  const spec = specOf(env, { store, resource })
  requireDiscovery(env, { store, resource }, filters)
  const found = new Map<string, Bound>()
  for (const raw of await env.stores[store]!.discover(resource, filters)) {
    const record = toSeamValue(raw, `${store}.${resource}`) as StoreRecord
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
  // Every event record must carry an instant, in setup's check too: without
  // one, the window gate cannot place it, so it is refused, never dropped.
  if (spec.kind === "event") {
    for (const { record } of found.values()) {
      if (!(record[spec.occurredAt!] instanceof Instant)) {
        throw new Error(
          `[seam] ${store}.${resource} returned an event without an instant in "${spec.occurredAt}"`,
        )
      }
    }
  }
  if (!plan.isEvent({ store, resource })) return found
  const window = plan.window!
  const precision = spec.precision?.[spec.occurredAt!]
  const start = storedRange(window.start, precision)[0]
  const end = storedRange(window.end, precision)[1]
  for (const [id, { record }] of [...found]) {
    const at = record[spec.occurredAt!] as Instant
    const inWindow = at.compare(start) >= 0 && at.compare(end) <= 0
    // Store names are sandbox-wide, so location ids identify events for every instance.
    if (!inWindow || plan.excludedEvents.has(id)) found.delete(id)
  }
  return found
}
