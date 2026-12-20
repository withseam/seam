/**
 * Verification coverage (ADR 0015): what one verification checked and what
 * it did not, derived from the plan and the frozen decision. It makes no
 * store query and no search, so it cannot change the verdict, and it holds no
 * values: field and entry names, kinds and counts only.
 *
 * It never reports one solution as a fact: an identity is `bound` only when
 * every solution agrees (ADR 0011), and a run that is not satisfied claims no
 * identity at all. Which constraints held is stated by the verdict alone:
 * `satisfied` means every constraint listed here was evaluated and held; a
 * violated or inconclusive run may have stopped before evaluating them all.
 */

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
import type { Decision } from "./decide.js"
import { own, specOf, type Plan, type PlanEnvironment } from "./plan.js"
import type { Verdict } from "./snapshot.js"

export interface Coverage {
  readonly verdict: Verdict
  /** Where the search budget ran out, when the verdict is inconclusive. */
  readonly inconclusive?: { readonly phase: "witness" | "identity" }
  readonly entries: Readonly<Record<string, EntryCoverage>>
  /** Entries removed since `before`, each checked at the location `before` bound. */
  readonly removals: readonly string[]
  readonly scopes: readonly ScopeCoverage[]
  /**
   * Every resource type the run read. Resources of these types outside the
   * entries and the scopes were not checked (the open world), and resource
   * types the manifest does not mention were not read at all.
   */
  readonly resourceTypes: readonly { readonly store: string; readonly resource: string }[]
}

export interface EntryCoverage {
  readonly store: string
  readonly resource: string
  /** `checked`: part of this run's constraints. `carried`: an inherited event, not checked again (ADR 0012). */
  readonly role: "checked" | "carried"
  /** `undecided` when the verdict is not satisfied: no identity is claimed. */
  readonly identity: "bound" | "ambiguous" | "undecided"
  /** Fixed to the resource `before` bound (ADR 0010 §2). */
  readonly pinned: boolean
  /** The entry's declared fields; empty for a carried event. */
  readonly fields: Readonly<Record<string, FieldCoverage>>
  /**
   * Fields the store declares that this entry does not constrain, or
   * `"unknown"` when the store declares no fields: then nothing can be said.
   */
  readonly unconstrained: readonly string[] | "unknown"
}

export interface FieldCoverage {
  /** The kind of expression declared for the field. */
  readonly expression: "literal" | "rule" | "reference" | "generated" | "structure"
  /**
   * What the field was checked against: its declared expression, or the value
   * `before` observed (the frame condition, ADR 0013). References are always
   * checked live, also inside a structure held at an observed value.
   */
  readonly against: "expression" | "observed"
  /**
   * Declared again by a layer after `before`: an intended change. The value
   * may or may not differ from before.
   */
  readonly redeclared: boolean
  /** The entries this field references. */
  readonly references: readonly string[]
  /** Checked by the store, never observed. */
  readonly secret: boolean
}

export interface ScopeCoverage {
  readonly kind: "complete" | "absent"
  readonly store: string
  readonly resource: string
  /** The predicate's field names. No values. */
  readonly fields: readonly string[]
  /** The entries the predicate references. */
  readonly references: readonly string[]
}

const kindOf = (e: Expr): FieldCoverage["expression"] =>
  e instanceof Literal
    ? "literal"
    : e instanceof RuleExpr
      ? "rule"
      : e instanceof RefExpr || e instanceof ConcatExpr
        ? "reference"
        : e instanceof GeneratedExpr
          ? "generated"
          : e instanceof ObjectExpr || e instanceof ArrayExpr
            ? "structure"
            : "literal"

const referencedEntries = (e: Expr) => [...new Set(refsOf(e).map((r) => r.entry))].sort()

export function coverageOf(env: PlanEnvironment, plan: Plan, decision: Decision): Coverage {
  const { manifest } = plan
  const satisfied = decision.verdict === "satisfied"
  const carried = new Set(plan.carried)
  const before = plan.precondition
  // Built with fromEntries: an entry or field named `__proto__` stays a key.
  const entries: [string, EntryCoverage][] = []
  for (const entry of [...manifest.entries.values()].sort((a, b) => (a.key < b.key ? -1 : 1))) {
    const spec = specOf(env, entry)
    const declared = spec.fields ? Object.keys(spec.fields) : undefined
    const unconstrained = declared
      ? declared.filter((f) => !entry.fields.has(f)).sort()
      : ("unknown" as const)
    if (carried.has(entry.key)) {
      entries.push([
        entry.key,
        Object.freeze({
          store: entry.store,
          resource: entry.resource,
          role: "carried",
          // Its identity comes from `before`; a run that is not satisfied claims none.
          identity: satisfied ? "bound" : "undecided",
          pinned: false,
          fields: Object.freeze({}),
          unconstrained,
        }) as EntryCoverage,
      ])
      continue
    }
    const observed = own(before?.entries, entry.key)
    const facts = observed?.identity === "bound" ? observed.fields : undefined
    const inherited = before !== undefined && entry.touched.some((l) => l <= plan.preconditionLayer)
    const fields: [string, FieldCoverage][] = []
    for (const [field, def] of [...entry.fields].sort(([a], [b]) => (a < b ? -1 : 1))) {
      const framed =
        def.layer <= plan.preconditionLayer &&
        own(facts, field) !== undefined &&
        !(def.expr instanceof RefExpr || def.expr instanceof ConcatExpr)
      fields.push([
        field,
        Object.freeze({
          expression: kindOf(def.expr),
          against: framed ? "observed" : "expression",
          redeclared: inherited && def.layer > plan.preconditionLayer,
          references: Object.freeze(referencedEntries(def.expr)),
          secret: spec.secrets?.includes(field) ?? false,
        }) as FieldCoverage,
      ])
    }
    entries.push([
      entry.key,
      Object.freeze({
        store: entry.store,
        resource: entry.resource,
        role: "checked",
        identity: !satisfied ? "undecided" : decision.bound.has(entry.key) ? "bound" : "ambiguous",
        pinned: plan.pins.has(entry.key),
        fields: Object.freeze(Object.fromEntries(fields)),
        unconstrained: Array.isArray(unconstrained) ? Object.freeze(unconstrained) : unconstrained,
      }) as EntryCoverage,
    ])
  }
  const scopes = manifest.constraints.map((c) =>
    Object.freeze({
      kind: c.kind,
      store: c.store,
      resource: c.resource,
      fields: Object.freeze([...c.where.keys()].sort()),
      references: Object.freeze(
        [...new Set([...c.where.values()].flatMap(referencedEntries))].sort(),
      ),
    }),
  )
  return Object.freeze({
    verdict: decision.verdict,
    ...(decision.inconclusivePhase
      ? { inconclusive: Object.freeze({ phase: decision.inconclusivePhase }) }
      : {}),
    entries: Object.freeze(Object.fromEntries(entries)),
    removals: Object.freeze(plan.removals.map(([key]) => key).sort()),
    scopes: Object.freeze(scopes),
    resourceTypes: decision.read,
  })
}
