/** Structured failures (DESIGN.md §14). */

export type FailureKind =
  | "cell_mismatch"
  | "missing"
  | "unexpected"
  | "identity_conflict"
  | "ambiguous_identity"
  | "unresolved"

export interface Failure {
  /** `entry.field`, `entry`, or a constraint description. */
  readonly path: string
  readonly kind: FailureKind
  readonly message: string
}

export function failure(path: string, kind: FailureKind, message: string): Failure {
  return Object.freeze({ path, kind, message })
}
