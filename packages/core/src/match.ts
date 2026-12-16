/**
 * The decision kernel (ADR 0004, ADR 0010 §7): pure functions from expected
 * expressions and gathered evidence to bindings. No I/O, no diagnosis: a
 * component without a valid assignment binds nothing.
 */

import { solveAssignment, type AssignmentProblem } from "./assignment.js"
import { ArrayExpr, Expr, GeneratedExpr, Literal, ObjectExpr, RuleExpr } from "./expr.js"
import { evaluateMembership, type RuleContext } from "./rules.js"
import type { Filter, StoreRecord, ResourceSpec } from "./store.js"
import { formatValue, valueEquals, valueKind, type SeamObject, type SeamValue } from "./values.js"

interface Mismatch {
  readonly path: string
  readonly message: string
}

/** Why `actual` does not satisfy `expr`; empty when it does. */
function mismatches(
  expr: Expr,
  actual: SeamValue | undefined,
  path: string,
  ctx: RuleContext,
): Mismatch[] {
  const problem = (reason: string): Mismatch[] => [{ path, message: `${path}: ${reason}` }]
  if (actual === undefined) return problem("missing")
  if (expr instanceof GeneratedExpr) return []
  if (expr instanceof Literal) {
    return valueEquals(expr.value, actual)
      ? []
      : problem(`expected ${formatValue(expr.value)}, got ${formatValue(actual)}`)
  }
  if (expr instanceof RuleExpr) {
    const verdict = evaluateMembership(expr.rule, actual, ctx)
    return verdict.ok ? [] : problem(verdict.reason)
  }
  if (expr instanceof ObjectExpr) {
    if (valueKind(actual) !== "object")
      return problem(`expected an object, got ${formatValue(actual)}`)
    const object = actual as SeamObject
    const keys = new Set([...Object.keys(expr.fields), ...Object.keys(object)])
    return [...keys].flatMap((key) =>
      Object.hasOwn(expr.fields, key)
        ? mismatches(
            expr.fields[key]!,
            Object.hasOwn(object, key) ? object[key] : undefined,
            `${path}.${key}`,
            ctx,
          )
        : [{ path, message: `${path}.${key}: unexpected` }],
    )
  }
  if (expr instanceof ArrayExpr) {
    if (!Array.isArray(actual)) return problem(`expected an array, got ${formatValue(actual)}`)
    const list = actual as readonly SeamValue[]
    if (list.length !== expr.items.length)
      return problem(`expected ${expr.items.length} items, got ${list.length}`)
    return expr.items.flatMap((item, i) => mismatches(item, list[i], `${path}[${i}]`, ctx))
  }
  return problem("unresolved expression")
}

/** Mismatches of a record against resolved fields. Secret fields are checked by the store, not here. */
export function satisfies(
  spec: ResourceSpec,
  fields: ReadonlyMap<string, Expr>,
  record: StoreRecord,
  path: string,
  context: (field: string) => RuleContext,
): Mismatch[] {
  return [...fields]
    .filter(([field]) => !spec.secrets?.includes(field))
    .flatMap(([field, expr]) =>
      mismatches(
        expr,
        Object.hasOwn(record, field) ? record[field] : undefined,
        `${path}.${field}`,
        context(field),
      ),
    )
}

/** The pushable equalities of resolved fields: literals, never secrets. */
export function filterOf(fields: ReadonlyMap<string, Expr>, spec?: ResourceSpec): Filter {
  return Object.fromEntries(
    [...fields]
      .filter(([field, expr]) => expr instanceof Literal && !spec?.secrets?.includes(field))
      .map(([f, expr]) => [f, (expr as Literal).value]),
  )
}

export interface TypeProblem {
  /** Entry key → candidate location ids that satisfy it (pins and secrets applied). */
  readonly edges: ReadonlyMap<string, ReadonlySet<string>>
  /** Location ids a complete scope requires that no reservation already covers. */
  readonly required: ReadonlySet<string>
}

export interface TypeDecision {
  readonly bound: ReadonlyMap<string, string>
  readonly ambiguous: readonly string[]
  /** Entries no candidate satisfies. */
  readonly missing: readonly string[]
  /** Entries in components that have no valid assignment because of entries. */
  readonly conflicting: readonly (readonly string[])[]
  /** Components without a valid assignment because required resources stay uncovered. */
  readonly incomplete: readonly {
    readonly entries: readonly string[]
    readonly required: readonly string[]
  }[]
}

/**
 * Decides one resource type. Independent components are solved separately.
 * An entry is bound only through an edge every valid assignment uses; a
 * component with no valid assignment binds nothing.
 */
export function decideType(problem: TypeProblem): TypeDecision {
  const missing = [...problem.edges]
    .filter(([, rs]) => rs.size === 0)
    .map(([e]) => e)
    .sort()
  const edges = new Map([...problem.edges].filter(([, rs]) => rs.size > 0))

  // Components over entries and resources (union-find).
  const parent = new Map<string, string>()
  const find = (x: string): string => {
    let root = x
    while (parent.get(root) !== root) root = parent.get(root)!
    while (parent.get(x) !== root) {
      const up = parent.get(x)!
      parent.set(x, root)
      x = up
    }
    return root
  }
  const add = (x: string) => parent.has(x) || parent.set(x, x)
  for (const [entry, rs] of edges) {
    add(`e:${entry}`)
    for (const r of rs) {
      add(`r:${r}`)
      parent.set(find(`r:${r}`), find(`e:${entry}`))
    }
  }
  for (const r of problem.required) add(`r:${r}`)
  const components = new Map<
    string,
    { edges: Map<string, ReadonlySet<string>>; required: Set<string> }
  >()
  const component = (root: string) => {
    let c = components.get(root)
    if (!c) components.set(root, (c = { edges: new Map(), required: new Set() }))
    return c
  }
  for (const [entry, rs] of edges) component(find(`e:${entry}`)).edges.set(entry, rs)
  for (const r of problem.required) component(find(`r:${r}`)).required.add(r)

  const bound = new Map<string, string>()
  const ambiguous: string[] = []
  const conflicting: string[][] = []
  const incomplete: { entries: string[]; required: string[] }[] = []
  for (const c of [...components.values()]) {
    const result = solveAssignment(c as AssignmentProblem)
    const entries = [...c.edges.keys()].sort()
    if (!result.valid) {
      if (result.uncoveredEntries.length > 0) conflicting.push(entries)
      else incomplete.push({ entries, required: [...c.required].sort() })
      continue
    }
    for (const [entry, r] of result.bound) bound.set(entry, r)
    ambiguous.push(...result.ambiguous)
  }
  return { bound, ambiguous: ambiguous.sort(), missing, conflicting, incomplete }
}
