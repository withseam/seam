/**
 * The project's store configuration, shared with tests (ADR 0033). The
 * module's default export is what tests pass to `createSandbox`: the
 * options object, or a function that returns it. An optional `capture`
 * export narrows what the CLI reads; it never adds connections.
 */

import { existsSync } from "node:fs"
import { isAbsolute, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import type { SandboxOptions } from "@withseam/core"

export type Pattern = string | RegExp

export interface CaptureSettings {
  /** Store names to capture. Default: every store. */
  readonly stores?: readonly string[]
  /** Tables to capture: `"table"` or `"store.table"`, or a RegExp tested on `"store.table"`. */
  readonly include?: readonly Pattern[]
  /** Tables to leave out, in the same form. Excluded tables are listed, never hidden. */
  readonly exclude?: readonly Pattern[]
  /**
   * Columns stored only as a keyed digest: `"table.column"` or
   * `"store.table.column"`, or a RegExp tested on `"store.table.column"`.
   * Columns named like passwords, secrets, tokens or keys are always redacted.
   */
  readonly redact?: readonly Pattern[]
  /** Tables stored as keys and a keyed digest per row: changes are detected, values are not kept. */
  readonly digest?: readonly Pattern[]
  /** Rows per table (default 100,000). A larger table is partial and keeps no rows. */
  readonly maxRows?: number
  /** Encoded bytes per table (default 64 MiB). A larger table is partial and keeps no rows. */
  readonly maxBytes?: number
}

export interface LoadedConfig {
  readonly file: string
  readonly sandbox: SandboxOptions
  readonly capture: CaptureSettings
}

export const CONFIG_FILES = ["seam.config.ts", "seam.config.mts", "seam.config.js", "seam.config.mjs"]

const SETTINGS = new Set(["stores", "include", "exclude", "redact", "digest", "maxRows", "maxBytes"])

export async function loadConfig(cwd: string, path?: string): Promise<LoadedConfig> {
  const file = path
    ? isAbsolute(path)
      ? path
      : resolve(cwd, path)
    : CONFIG_FILES.map((name) => join(cwd, name)).find((candidate) => existsSync(candidate))
  if (!file) {
    throw new Error(
      `[seam] no configuration found in ${cwd}: create ${CONFIG_FILES[0]} whose default export is the createSandbox options your tests use, or pass --config`,
    )
  }
  const module = (await import(pathToFileURL(file).href)) as {
    default?: unknown
    capture?: unknown
  }
  const exported = module.default
  const options = (typeof exported === "function" ? await exported() : exported) as
    | SandboxOptions
    | undefined
  if (!options || typeof options !== "object" || !options.stores || typeof options.stores !== "object") {
    throw new Error(
      `[seam] ${file}: the default export must be the createSandbox options ({ stores, targets }) or a function that returns them`,
    )
  }
  return { file, sandbox: options, capture: settings(file, module.capture) }
}

function settings(file: string, value: unknown): CaptureSettings {
  if (value === undefined) return {}
  if (!value || typeof value !== "object") throw new Error(`[seam] ${file}: "capture" must be an object`)
  for (const key of Object.keys(value)) {
    if (!SETTINGS.has(key)) throw new Error(`[seam] ${file}: unknown capture setting "${key}"`)
  }
  const s = value as CaptureSettings
  for (const name of ["include", "exclude", "redact", "digest"] as const) {
    const list = s[name]
    if (
      list !== undefined &&
      (!Array.isArray(list) || !list.every((p) => typeof p === "string" || p instanceof RegExp))
    ) {
      throw new Error(`[seam] ${file}: capture.${name} must be a list of strings or regular expressions`)
    }
  }
  if (s.stores !== undefined && (!Array.isArray(s.stores) || !s.stores.every((n) => typeof n === "string"))) {
    throw new Error(`[seam] ${file}: capture.stores must be a list of store names`)
  }
  for (const name of ["maxRows", "maxBytes"] as const) {
    const n = s[name]
    if (n !== undefined && (!Number.isSafeInteger(n) || n < 0)) {
      throw new Error(`[seam] ${file}: capture.${name} must be a non-negative integer`)
    }
  }
  return s
}

/** Whether `pattern` names `path` (`store.table` or `store.table.column`). */
export function matches(pattern: Pattern, path: readonly string[]): boolean {
  const full = path.join(".")
  if (pattern instanceof RegExp) {
    return new RegExp(pattern.source, pattern.flags.replace("g", "")).test(full)
  }
  return pattern === full || pattern === path.slice(1).join(".")
}
