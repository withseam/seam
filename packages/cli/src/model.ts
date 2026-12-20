/** The capture file format, version 1. Values are encoded (codec.ts). */

import type { CaptureStatus, CapturedField, ForeignKey } from "@withseam/sql"
import type { Encoded } from "./codec.js"

export type Row = { readonly [field: string]: Encoded }

export interface CaptureFile {
  readonly format: "seam-capture/1"
  readonly name: string
  readonly createdAt: string
  readonly stores: { readonly [store: string]: StoreCapture }
}

export type StoreCapture =
  | {
      readonly status: "captured"
      readonly system: string
      readonly endpoint: string
      readonly names: readonly string[]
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
  readonly uniqueKeys: readonly (readonly string[])[]
  readonly foreignKeys: readonly ForeignKey[]
  /** Fields stored as `{ $hmac }` digests. */
  readonly redacted: readonly string[]
  /** Rows hold only the key fields and `$row`, a digest of the whole row. */
  readonly digest: boolean
  readonly rows?: readonly Row[]
}
