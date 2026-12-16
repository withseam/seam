// The public API of @withseam/core. Internals (the assignment solver, raw rule
// factories, expression helpers) are not exported.

export {
  Bytes,
  Decimal,
  Instant,
  LocalDate,
  LocalDateTime,
  type RoundingMode,
  type SeamObject,
  type SeamScalar,
  type SeamValue,
} from "./values.js"
export {
  cryptoRandom,
  fixedClock,
  seededRandom,
  systemClock,
  type Clock,
  type Random,
  type TimeWindow,
} from "./context.js"
export type { Rule, RuleContext, RuleVerdict, TimePrecision, ValueType } from "./rules.js"
export { expr, type Expr, type MemberValue } from "./expr.js"
export { VerificationError, type Failure, type FailureKind } from "./failure.js"
export type {
  EntryObservation,
  FieldObservation,
  Provenance,
  Snapshot,
  SnapshotRead,
  Verdict,
} from "./snapshot.js"
export { defineManifest, type Manifest, type ManifestBuilder } from "./manifest.js"
export {
  defineStore,
  resource,
  resourceType,
  type EntryFields,
  type EntryHandle,
  type FieldConditions,
  type FieldTypes,
  type FieldsOf,
  type GeneratedOf,
  type Input,
  type Resource,
  type ResourceType,
  type Store,
  type Untyped,
} from "./schema.js"
export type {
  FieldSpec,
  FieldType,
  Filter,
  OwnedCleanupOutcome,
  StoreRecord,
  ResourceCapabilities,
  ResourceSpec,
  StorageClaim,
  StoreAdapter,
  StoreTarget,
} from "./store.js"
export { memoryStore, type MemoryStore } from "./memory-store.js"
export {
  createSandbox,
  testTargets,
  type Sandbox,
  type SandboxOptions,
  type TargetPattern,
} from "./sandbox.js"
export { createSeam, type Seam, type SeamOptions } from "./seam.js"
export type { CleanupItem, CleanupResult } from "./cleanup.js"
export { SetupError, type VerifyOptions, type VerifyResult } from "./engine.js"
export type { Coverage, EntryCoverage, FieldCoverage, ScopeCoverage } from "./coverage.js"

import { RuleExpr } from "./expr.js"
import { rules } from "./rules.js"

/** Rule builders for manifests: each returns a rule expression. */
export const rule = {
  token: (options?: Parameters<typeof rules.token>[0]) => new RuleExpr(rules.token(options)),
  uuid: () => new RuleExpr(rules.uuid()),
  integer: (options: Parameters<typeof rules.integer>[0]) => new RuleExpr(rules.integer(options)),
  oneOf: <const T extends string>(values: readonly T[]) => new RuleExpr(rules.oneOf(values)),
  matches: (pattern: RegExp, options: { sample: string }) =>
    new RuleExpr(rules.matches(pattern, options)),
  instantInWindow: () => new RuleExpr(rules.instantInWindow()),
}
