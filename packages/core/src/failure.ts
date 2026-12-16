/** Structured failures (DESIGN.md §14). */

import type { VerifyResult } from "./engine.js"
import type { Verdict } from "./snapshot.js"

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

const assertionMessages: Record<FailureKind, string> = {
  cell_mismatch: "the observed field does not satisfy the manifest",
  missing: "no matching resource was found",
  unexpected: "a resource that should not be present was found",
  identity_conflict: "the entries cannot each be assigned a distinct resource",
  unresolved: "a reference could not be resolved",
  inconclusive: "the search budget ran out before a solution was found or ruled out",
}

/** A violated or inconclusive assertion, with diagnostics that omit stored values. */
export class VerificationError extends Error {
  readonly verdict: Verdict
  readonly failures: readonly Failure[]

  constructor(
    readonly manifest: string,
    result: VerifyResult,
  ) {
    const failures = result.failures.map(({ path, kind }) => {
      const message =
        kind === "inconclusive" && result.coverage.inconclusive?.phase === "identity"
          ? "a solution exists, but the search budget ran out before every identity was decided"
          : assertionMessages[kind]
      return failure(path, kind, message)
    })
    const shown = failures.slice(0, 10).map(({ path, message }) => `  ${path}: ${message}`)
    if (failures.length > shown.length) shown.push(`  … ${failures.length - shown.length} more`)
    super(
      [
        `[seam] verification of ${JSON.stringify(manifest)}: ${result.snapshot.verdict}`,
        ...shown,
      ].join("\n"),
    )
    this.name = "VerificationError"
    this.verdict = result.snapshot.verdict
    this.failures = Object.freeze(failures)
  }
}
