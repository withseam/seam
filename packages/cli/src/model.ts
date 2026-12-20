/** The capture file format, version 1. Values are encoded (codec.ts). */

import type { CaptureStatus, CapturedField, ForeignKey, UniqueKey } from "@withseam/sql"
import type { Encoded } from "./codec.js"

export type Row = { readonly [field: string]: Encoded }

export interface CaptureFile {
  readonly format: "seam-capture/1"
  readonly name: string
  readonly createdAt: string
  /** Names the redaction key; digests made with different keys are not comparable. */
  readonly keyId: string
  readonly stores: { readonly [store: string]: StoreCapture }
}

export type StoreCapture =
  | {
      readonly status: "captured"
      readonly system: string
      readonly endpoint: string
      readonly names: readonly string[]
      /** The database or schema whose tables were read. */
      readonly namespace: string
      readonly consistency: "transaction"
      readonly startedAt: string
      readonly endedAt: string
      readonly tables: readonly TableCapture[]
    }
  | {
      /** `excluded` by settings, `unsupported` by the adapter, `failed` while reading. */
      readonly status: "excluded" | "unsupported" | "failed"
      readonly reason: string
    }

export interface TableCapture {
  readonly name: string
  readonly status: CaptureStatus
  readonly reasons: readonly string[]
  readonly fields: readonly CapturedField[]
  readonly primaryKey: readonly string[]
  /** Definitions are keyed digests: they can quote stored values. */
  readonly uniqueKeys: readonly UniqueKey[]
  readonly foreignKeys: readonly ForeignKey[]
  /** Fields stored as `{ $hmac }` digests. */
  readonly redacted: readonly string[]
  /** Rows hold only the key fields and `$row`, a digest of the whole row. */
  readonly digest: boolean
  /**
   * Every row of the table, possibly without some columns (see `status`).
   * Absent when the set of rows itself is not known.
   */
  readonly rows?: readonly Row[]
}
