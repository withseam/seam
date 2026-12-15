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
      readonly ambiguous: readonly string[]
    }
  | {
      readonly valid: false
      /** Entries no matching can cover, when that is the obstacle. */
      readonly uncoveredEntries: readonly string[]
      /** Required resources no valid assignment can cover. */
      readonly uncoveredRequired: readonly string[]
    }

/** A matching covering every entry and every required resource, or why none exists. */
function solve(
  problem: AssignmentProblem,
):
  | { ok: true; matching: Map<string, string> }
  | { ok: false; uncoveredEntries: string[]; uncoveredRequired: string[] } {
  const entries = [...problem.edges.keys()].sort()
  const neighbors = new Map<string, string[]>()
  for (const entry of entries) {
    neighbors.set(entry, [...problem.edges.get(entry)!].sort())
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
  // A greedy start, then augmenting paths for the rest.
  for (const entry of entries) {
    const resource = neighbors.get(entry)!.find((r) => !entryOf.has(r))
    if (resource !== undefined) {
      entryOf.set(resource, entry)
      resourceOf.set(entry, resource)
    }
  }
  const uncoveredEntries = entries.filter((entry) =>
    resourceOf.has(entry) || augment(entry, new Set()) ? false : true,
  )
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
  const movable = movableEntries(problem, witness.matching)
  const bound = new Map<string, string>()
  const ambiguous: string[] = []
  for (const [entry, resource] of [...witness.matching].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (movable.has(entry)) ambiguous.push(entry)
    else bound.set(entry, resource)
  }
  return { valid: true, bound, ambiguous }
}

/**
 * Entries some other valid assignment moves, from one valid matching M, in
 * linear time. In the alternating digraph D (entry → each other candidate,
 * matched resource → its entry), entry x moves iff
 *
 * - x lies on a cycle of D: x and M(x) share a strongly connected
 *   component (rotate the cycle), or
 * - x lies on a path of D from an entry whose resource is not required to a
 *   free resource (shift along it; the released resource may stay empty).
 *
 * Conversely, if a valid M' moves x, the component of M ⊕ M' through x is a
 * cycle, or a path whose two end resources are each covered by only one of
 * M and M', hence not required; walked in D, that is one of the two cases.
 */
function movableEntries(
  problem: AssignmentProblem,
  matching: ReadonlyMap<string, string>,
): Set<string> {
  // Nodes are integers: entries first, then resources.
  const entries = [...problem.edges.keys()].sort()
  const entryIndex = new Map(entries.map((e, i) => [e, i]))
  const resourceIndex = new Map<string, number>()
  for (const e of entries)
    for (const r of problem.edges.get(e)!)
      if (!resourceIndex.has(r)) resourceIndex.set(r, entries.length + resourceIndex.size)
  const size = entries.length + resourceIndex.size
  const next: number[][] = Array.from({ length: size }, () => [])
  const prev: number[][] = Array.from({ length: size }, () => [])
  const arc = (a: number, b: number) => {
    next[a]!.push(b)
    prev[b]!.push(a)
  }
  const matchedResource = new Map<number, number>() // resource node → entry node
  for (const [e, r] of matching) matchedResource.set(resourceIndex.get(r)!, entryIndex.get(e)!)
  for (const [i, e] of entries.entries()) {
    const own = matching.get(e)
    for (const r of problem.edges.get(e)!) if (r !== own) arc(i, resourceIndex.get(r)!)
  }
  for (const [r, e] of matchedResource) arc(r, e)

  const reach = (from: number[], step: number[][]) => {
    const seen = new Uint8Array(size)
    for (const n of from) seen[n] = 1
    const queue = [...from]
    for (let i = 0; i < queue.length; i++)
      for (const n of step[queue[i]!]!)
        if (!seen[n]) {
          seen[n] = 1
          queue.push(n)
        }
    return seen
  }
  const free = [...resourceIndex.values()].filter((r) => !matchedResource.has(r))
  const toFree = reach(free, prev)
  const releasable = [...matching]
    .filter(([, r]) => !problem.required.has(r))
    .map(([e]) => entryIndex.get(e)!)
  const fromReleasable = reach(releasable, next)
  const component = stronglyConnected(size, next)

  const movable = new Set<string>()
  for (const [e, r] of matching) {
    const x = entryIndex.get(e)!
    if (component[x] === component[resourceIndex.get(r)!] || (toFree[x] && fromReleasable[x]))
      movable.add(e)
  }
  return movable
}

/** Tarjan's algorithm, iterative: node → component index. */
function stronglyConnected(size: number, next: readonly (readonly number[])[]): Int32Array {
  const index = new Int32Array(size).fill(-1)
  const low = new Int32Array(size)
  const onStack = new Uint8Array(size)
  const component = new Int32Array(size)
  const stack: number[] = []
  let counter = 0
  let components = 0
  for (let root = 0; root < size; root++) {
    if (index[root] !== -1) continue
    const frames: { node: number; i: number }[] = [{ node: root, i: 0 }]
    index[root] = low[root] = counter++
    stack.push(root)
    onStack[root] = 1
    while (frames.length > 0) {
      const frame = frames[frames.length - 1]!
      const out = next[frame.node]!
      if (frame.i < out.length) {
        const n = out[frame.i++]!
        if (index[n] === -1) {
          index[n] = low[n] = counter++
          stack.push(n)
          onStack[n] = 1
          frames.push({ node: n, i: 0 })
        } else if (onStack[n]) {
          low[frame.node] = Math.min(low[frame.node]!, index[n]!)
        }
        continue
      }
      frames.pop()
      if (frames.length > 0) {
        const parent = frames[frames.length - 1]!.node
        low[parent] = Math.min(low[parent]!, low[frame.node]!)
      }
      if (low[frame.node] === index[frame.node]) {
        for (;;) {
          const n = stack.pop()!
          onStack[n] = 0
          component[n] = components
          if (n === frame.node) break
        }
        components++
      }
    }
  }
  return component
}
