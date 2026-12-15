/**
 * Optional instrumentation for the harness: where a run spends its time, and
 * how much it reads. Used by the performance measurement (src/perf), never by
 * the tests' assertions.
 */

/** settle: the fixed wait for MailPit to deliver after the app sent mail. */
export type Phase = "reset" | "app" | "manifest" | "setup" | "http" | "settle" | "verify"

export class Meter {
  readonly time = new Map<Phase, number>()
  queries = 0
  discovered = 0
  operations = 0
  verifications = 0

  async measure<T>(phase: Phase, run: () => Promise<T> | T): Promise<T> {
    const start = performance.now()
    try {
      return await run()
    } finally {
      this.time.set(phase, (this.time.get(phase) ?? 0) + performance.now() - start)
    }
  }

  snapshot() {
    return {
      ms: Object.fromEntries([...this.time].map(([k, v]) => [k, Math.round(v)])),
      queries: this.queries,
      discovered: this.discovered,
      operations: this.operations,
      verifications: this.verifications,
    }
  }
}
