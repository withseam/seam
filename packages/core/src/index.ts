export * from "./values.js"
export * from "./context.js"
export {
  evaluateMembership,
  rules,
  type Rule,
  type RuleContext,
  type RuleVerdict,
  type TimePrecision,
  type ValueType,
} from "./rules.js"
export * from "./expr.js"

import { RuleExpr } from "./expr.js"
import { rules } from "./rules.js"

/** Rule builders for manifests: each returns a `RuleExpr`. */
export const rule = {
  token: (options?: Parameters<typeof rules.token>[0]) => new RuleExpr(rules.token(options)),
  uuid: () => new RuleExpr(rules.uuid()),
  integer: (options: Parameters<typeof rules.integer>[0]) => new RuleExpr(rules.integer(options)),
  oneOf: <const T extends string>(values: readonly T[]) => new RuleExpr(rules.oneOf(values)),
  matches: (pattern: RegExp) => new RuleExpr(rules.matches(pattern)),
  instantInWindow: () => new RuleExpr(rules.instantInWindow()),
}
export * from "./assignment.js"
export * from "./failure.js"
export * from "./snapshot.js"
export * from "./manifest.js"
export * from "./store.js"
export * from "./memory-store.js"
export { createSandbox, type Sandbox } from "./sandbox.js"
export * from "./seam.js"
export type { VerifyOptions, VerifyResult } from "./engine.js"
export { SetupError } from "./engine.js"
