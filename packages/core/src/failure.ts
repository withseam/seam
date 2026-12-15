/** Structured failures (DESIGN.md §14). */

export type FailureKind =
  | "cell_mismatch"
  | "missing"
  | "unexpected"
  | "identity_conflict"
  | "unresolved"
  /** The search budget ran out before the verdict or every identity was decided. */
  | "inconclusive"

export interface Failure {
  /** `entry.field`, `entry`, or a constraint description. */
  readonly path: string
  readonly kind: FailureKind
  readonly message: string
}

export function failure(path: string, kind: FailureKind, message: string): Failure {
  return Object.freeze({ path, kind, message })
}
