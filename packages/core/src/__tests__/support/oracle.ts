/**
 * The reference oracle for ADR 0011: the definition, executed by brute force.
 *
 * It reads every resource of every type (a full scan, never the engine's
 * filters), enumerates every assignment of verified entries to resources,
 * keeps the assignments that satisfy every constraint (the solutions), and
 * derives the verdict and the backbone from that set by definition.
 *
 * It shares the plan (which entries are verified, their expected
 * expressions, pins, reservations, event exclusions) and the membership of a
 * single value with the engine. It shares nothing that decides: no
 * candidate filtering, no propagation, no assignment solver, no search and no
 * backbone algorithm. Removals (constraint 5) do not depend on σ, so the
 * oracle leaves them out; the removal tests cover them.
 *
 * Small inputs only: the enumeration is exponential.
 */

import { ConcatExpr, Literal, ObjectExpr, ArrayExpr, RefExpr, type Expr } from "../../expr.js"
import type { TimeWindow } from "../../context.js"
import { locate } from "../../location.js"
import type { Manifest } from "../../manifest.js"
import { satisfies } from "../../match.js"
import { makePlan, own, specOf, type Plan } from "../../plan.js"
import { storedRange } from "../../rules.js"
import { ledgerOf, type Sandbox } from "../../sandbox.js"
import type { Snapshot } from "../../snapshot.js"
import type { StoreRecord } from "../../store.js"
import { Instant, toSeamValue, type SeamValue } from "../../values.js"

export interface OracleResult {
  /** Number of solutions. */
  readonly solutions: number
  /** The contract holds iff a solution exists. */
  readonly holds: boolean
  /** The backbone: entry → location id, defined only when the contract holds. */
  readonly bound: ReadonlyMap<string, string>
  readonly ambiguous: ReadonlySet<string>
  /** Every location id of every resource the oracle read, by entry type, for reporting. */
  readonly locationOf: (entry: string, id: string) => StoreRecord | undefined
}

interface Resource {
  readonly id: string
  readonly location: StoreRecord
  readonly record: StoreRecord
}

export async function oracle(
  sandbox: Sandbox,
  manifest: Manifest,
  options: { before?: Snapshot; window?: TimeWindow; now: Instant },
): Promise<OracleResult> {
  const env = {
    sandbox: sandbox.name,
    sandboxId: sandbox.id,
    stores: sandbox.stores,
    ledger: ledgerOf(sandbox),
  }
  const plan = makePlan(env, manifest, {
    kind: "application",
    precondition: options.before,
    window: options.window,
  })
  const typeOf = (e: { store: string; resource: string }) => JSON.stringify([e.store, e.resource])

  // Every resource of every type the manifest mentions: a full scan.
  const all = new Map<string, Resource[]>()
  const read = async (store: string, resource: string) => {
    const type = typeOf({ store, resource })
    if (all.has(type)) return
    const spec = specOf(env, { store, resource })
    const rows = await sandbox.stores[store]!.discover(resource, [{}])
    const byId = new Map<string, Resource>()
    for (const raw of rows) {
      const record = toSeamValue(raw) as StoreRecord
      const { id, location } = locate(store, resource, spec, record)
      byId.set(id, { id, location, record })
    }
    let list = [...byId.values()]
    if (plan.isEvent({ store, resource })) list = list.filter((r) => eventCounts(plan, spec, r))
    all.set(type, list)
  }
  for (const entry of plan.toVerify) await read(entry.store, entry.resource)
  for (const c of manifest.constraints) await read(c.store, c.resource)

  // Secret evidence, per (entry, field, resource): the only I/O besides reads.
  const secretOk = new Map<string, boolean>()
  for (const entry of plan.toVerify) {
    const spec = specOf(env, entry)
    for (const [field, expr] of plan.expected.get(entry.key)!) {
      if (!spec.secrets?.includes(field)) continue
      for (const r of all.get(typeOf(entry))!) {
        const ok = await sandbox.stores[entry.store]!.checkSecret!(
          entry.resource,
          r.location,
          field,
          (expr as Literal).value,
        )
        secretOk.set(JSON.stringify([entry.key, field, r.id]), ok)
      }
    }
  }

  const carriedValue = (entry: string, field: string): SeamValue | undefined =>
    own(own(plan.precondition?.entries, entry)?.fields, field)?.value
  const carriedEvents = new Set(plan.carried)

  /** Substitutes every reference under σ; undefined when a referenced value is missing. */
  const substitute = (expr: Expr, sigma: ReadonlyMap<string, Resource>): Expr | undefined => {
    if (expr instanceof RefExpr) {
      const value = carriedEvents.has(expr.entry)
        ? carriedValue(expr.entry, expr.field)
        : own(sigma.get(expr.entry)?.record, expr.field)
      return value === undefined ? undefined : new Literal(value)
    }
    if (expr instanceof ConcatExpr) {
      let result = ""
      for (const part of expr.parts) {
        if (typeof part === "string") result += part
        else {
          const s = substitute(part, sigma)
          if (!(s instanceof Literal)) return undefined
          result += String(s.value)
        }
      }
      return new Literal(result)
    }
    if (expr instanceof ObjectExpr) {
      // Built with fromEntries: an own `__proto__` key stays a field.
      const fields: [string, Expr][] = []
      for (const [k, v] of Object.entries(expr.fields)) {
        const s = substitute(v, sigma)
        if (!s) return undefined
        fields.push([k, s])
      }
      return new ObjectExpr(Object.fromEntries(fields))
    }
    if (expr instanceof ArrayExpr) {
      const items: Expr[] = []
      for (const item of expr.items) {
        const s = substitute(item, sigma)
        if (!s) return undefined
        items.push(s)
      }
      return new ArrayExpr(items)
    }
    return expr
  }
  const substituteAll = (
    fields: ReadonlyMap<string, Expr>,
    sigma: ReadonlyMap<string, Resource>,
  ) => {
    const out = new Map<string, Expr>()
    for (const [f, e] of fields) {
      const s = substitute(e, sigma)
      if (!s) return undefined
      out.set(f, s)
    }
    return out
  }
  const context = (spec: ReturnType<typeof specOf>) => (field: string) => ({
    now: options.now,
    random: { next: () => 0 },
    window: plan.window,
    precision: spec.precision?.[field],
  })

  /** Constraints 1–4 of ADR 0011 (and the domains), checked literally. */
  const isSolution = (sigma: ReadonlyMap<string, Resource>): boolean => {
    // 1. All-different within a type.
    const used = new Set<string>()
    for (const entry of plan.toVerify) {
      const r = sigma.get(entry.key)!
      if (used.has(r.id)) return false
      used.add(r.id)
    }
    // Domains and expressions (references are equalities under σ).
    for (const entry of plan.toVerify) {
      const r = sigma.get(entry.key)!
      const spec = specOf(env, entry)
      if (plan.reserved.has(r.id)) return false
      const pin = plan.pins.get(entry.key)
      if (pin && pin.id !== r.id) return false
      const fields = substituteAll(plan.expected.get(entry.key)!, sigma)
      if (!fields) return false
      if (satisfies(spec, fields, r.record, entry.key, context(spec)).length > 0) return false
      for (const [field] of fields) {
        if (
          spec.secrets?.includes(field) &&
          !secretOk.get(JSON.stringify([entry.key, field, r.id]))
        )
          return false
      }
    }
    // 3. Completeness and 4. absence, with references under σ.
    for (const c of manifest.constraints) {
      const spec = specOf(env, c)
      const where = substituteAll(c.where, sigma)
      if (!where) return false
      for (const r of all.get(typeOf(c))!) {
        if (satisfies(spec, where, r.record, "", context(spec)).length > 0) continue
        if (c.kind === "absent") return false
        if (!used.has(r.id) && !plan.reserved.has(r.id)) return false
      }
    }
    return true
  }

  // Enumerate every assignment: each entry, any resource of its type.
  const entries = plan.toVerify
  const solutions: Map<string, Resource>[] = []
  const sigma = new Map<string, Resource>()
  const walk = (i: number) => {
    if (i === entries.length) {
      if (isSolution(sigma)) solutions.push(new Map(sigma))
      return
    }
    for (const r of all.get(typeOf(entries[i]!))!) {
      sigma.set(entries[i]!.key, r)
      walk(i + 1)
    }
    sigma.delete(entries[i]!.key)
  }
  walk(0)

  // The backbone, by definition.
  const bound = new Map<string, string>()
  const ambiguous = new Set<string>()
  if (solutions.length > 0) {
    for (const entry of entries) {
      const ids = new Set(solutions.map((s) => s.get(entry.key)!.id))
      if (ids.size === 1) bound.set(entry.key, [...ids][0]!)
      else ambiguous.add(entry.key)
    }
  }
  return {
    solutions: solutions.length,
    holds: solutions.length > 0,
    bound,
    ambiguous,
    locationOf: (entry, id) => {
      const e = manifest.entries.get(entry)
      return e ? all.get(typeOf(e))?.find((r) => r.id === id)?.location : undefined
    },
  }
}

/** The event gate (ADR 0010 §4), restated: in the window, and not created by setup. */
function eventCounts(plan: Plan, spec: ReturnType<typeof specOf>, r: Resource): boolean {
  const window = plan.window!
  const precision = spec.precision?.[spec.occurredAt!]
  const at = r.record[spec.occurredAt!]
  if (!(at instanceof Instant)) throw new Error("[oracle] an event without an occurredAt instant")
  return (
    at.compare(storedRange(window.start, precision)[0]) >= 0 &&
    at.compare(storedRange(window.end, precision)[1]) <= 0 &&
    !plan.excludedEvents.has(r.id)
  )
}
