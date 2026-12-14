/**
 * Identity as an assignment problem (DESIGN.md §8, ADR 0004).
 *
 * Entries sit on one side and resources on the other; an edge means the
 * resource satisfies every constraint of the entry. Some resources are
 * required (they lie in a complete scope). An assignment is valid when it is
 * a matching that covers every entry and every required resource. An entry
 * is bound only when every valid assignment gives it the same resource.
 *
 * The result depends only on the graph, never on the order of entries,
 * resources or edges.
 */

export interface AssignmentProblem {
  /** For each entry, the resources that satisfy it. */
  readonly edges: ReadonlyMap<string, ReadonlySet<string>>
  /** Resources that some entry must take (completeness). */
  readonly required: ReadonlySet<string>
}

export type AssignmentResult =
  | {
      readonly valid: true
      /** Entries every valid assignment maps to the same resource. */
      readonly bound: ReadonlyMap<string, string>
      /** Entries with more than one possible resource. */
      readonly unbound: readonly string[]
    }
  | {
      readonly valid: false
      /** Entries no matching can cover, when that is the obstacle. */
      readonly uncoveredEntries: readonly string[]
      /** Required resources no valid assignment can cover. */
      readonly uncoveredRequired: readonly string[]
    }

type Edge = readonly [entry: string, resource: string]

/** A matching covering every entry and every required resource, or why none exists. */
function solve(
  problem: AssignmentProblem,
  forbidden?: Edge,
):
  | { ok: true; matching: Map<string, string> }
  | { ok: false; uncoveredEntries: string[]; uncoveredRequired: string[] } {
  const entries = [...problem.edges.keys()].sort()
  const neighbors = new Map<string, string[]>()
  for (const entry of entries) {
    const list = [...problem.edges.get(entry)!].sort()
    neighbors.set(
      entry,
      forbidden && forbidden[0] === entry ? list.filter((r) => r !== forbidden[1]) : list,
    )
  }
  const entryOf = new Map<string, string>() // resource -> entry
  const resourceOf = new Map<string, string>() // entry -> resource

  // 1. A matching that covers every entry (augmenting paths).
  const augment = (entry: string, seen: Set<string>): boolean => {
    for (const resource of neighbors.get(entry)!) {
      if (seen.has(resource)) continue
      seen.add(resource)
      const holder = entryOf.get(resource)
      if (holder === undefined || augment(holder, seen)) {
        entryOf.set(resource, entry)
        resourceOf.set(entry, resource)
        return true
      }
    }
    return false
  }
  const uncoveredEntries = entries.filter((entry) => !augment(entry, new Set()))
  if (uncoveredEntries.length > 0) {
    return { ok: false, uncoveredEntries, uncoveredRequired: [] }
  }

  // 2. Cover each uncovered required resource along an alternating path that
  // ends at a resource that is not required: every entry stays covered, every
  // covered required resource stays covered. If a valid assignment exists,
  // such a path exists (its symmetric difference with the current matching
  // contains one), so this never fails spuriously.
  const resourcesToEntries = new Map<string, string[]>()
  for (const entry of entries) {
    for (const resource of neighbors.get(entry)!) {
      const list = resourcesToEntries.get(resource) ?? []
      list.push(entry)
      resourcesToEntries.set(resource, list)
    }
  }
  // Moves some entry onto `resource`. The resource that entry releases must
  // either be optional or be taken over, recursively, by another entry.
  const pull = (resource: string, seen: Set<string>): boolean => {
    for (const entry of resourcesToEntries.get(resource) ?? []) {
      if (seen.has(entry)) continue
      seen.add(entry)
      const released = resourceOf.get(entry)!
      if (problem.required.has(released)) {
        if (!pull(released, seen)) continue
      } else {
        entryOf.delete(released)
      }
      entryOf.set(resource, entry)
      resourceOf.set(entry, resource)
      return true
    }
    return false
  }
  const uncoveredRequired = [...problem.required]
    .sort()
    .filter((resource) => !entryOf.has(resource) && !pull(resource, new Set()))
  if (uncoveredRequired.length > 0) return { ok: false, uncoveredEntries: [], uncoveredRequired }
  return { ok: true, matching: resourceOf }
}

export function solveAssignment(problem: AssignmentProblem): AssignmentResult {
  const witness = solve(problem)
  if (!witness.ok) {
    return {
      valid: false,
      uncoveredEntries: witness.uncoveredEntries,
      uncoveredRequired: witness.uncoveredRequired,
    }
  }
  // An edge of the witness is forced exactly when no valid assignment avoids it.
  const bound = new Map<string, string>()
  const unbound: string[] = []
  for (const [entry, resource] of [...witness.matching].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (solve(problem, [entry, resource]).ok) unbound.push(entry)
    else bound.set(entry, resource)
  }
  return { valid: true, bound, unbound }
}
