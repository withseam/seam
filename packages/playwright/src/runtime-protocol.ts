export type RuntimeValue =
  | string
  | number
  | boolean
  | null
  | readonly RuntimeValue[]
  | RuntimeRecord

export type RuntimeRecord = { readonly [key: string]: RuntimeValue }

export const RUNTIME_BRIDGE = "__seamRuntimeBridge"
export const RUNTIME_DOCUMENT_CHANGED =
  "[seam-runtime] the runtime document changed; create a fresh runtime store and sandbox"

export type RuntimeOperation =
  | { readonly kind: "read"; readonly name: string }
  | { readonly kind: "restore"; readonly name: string; readonly payload: string }

export type RuntimeRequest =
  | { readonly kind: "connect"; readonly resources: readonly { name: string; setup: boolean }[] }
  | (RuntimeOperation & { readonly runtimeId: string })

export interface RuntimeReply {
  readonly runtimeId: string
  readonly payload?: string
}

export interface RuntimeBridge {
  exchange(request: RuntimeRequest): Promise<RuntimeReply>
}

function copyValue(value: unknown, seen: Set<object>): RuntimeValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value
  if (typeof value === "number" && Number.isFinite(value) && !Object.is(value, -0)) return value
  if (typeof value !== "object" || value === null || seen.has(value)) {
    throw new Error("[seam-runtime] expected finite JSON data without cycles")
  }
  seen.add(value)
  try {
    if (Array.isArray(value)) {
      if (
        Object.getPrototypeOf(value) !== Array.prototype ||
        Reflect.ownKeys(value).length !== value.length + 1
      ) {
        throw new Error("[seam-runtime] expected a dense plain JSON array")
      }
      return Array.from({ length: value.length }, (_, i) =>
        copyValue(plainField(value, String(i)), seen),
      )
    }
    const proto = Object.getPrototypeOf(value)
    if (proto !== Object.prototype && proto !== null) {
      throw new Error("[seam-runtime] expected a plain JSON object")
    }
    return Object.fromEntries(
      Reflect.ownKeys(value).map((key) => {
        if (typeof key !== "string") throw new Error("[seam-runtime] JSON objects need string keys")
        return [key, copyValue(plainField(value, key), seen)]
      }),
    )
  } finally {
    seen.delete(value)
  }
}

function plainField(value: object, key: string): unknown {
  const own = Object.getOwnPropertyDescriptor(value, key)
  if (!own?.enumerable || !("value" in own)) {
    throw new Error("[seam-runtime] JSON fields must be own enumerable data properties")
  }
  return own.value
}

/** Validate before handing data to Playwright or JSON, which can otherwise coerce it. */
export function copyRuntimeRecord(value: unknown): RuntimeRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("[seam-runtime] expected a JSON object for runtime state")
  }
  return copyValue(value, new Set()) as RuntimeRecord
}

function removeWirePrototypes(value: RuntimeValue): void {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) removeWirePrototypes(child)
    Object.setPrototypeOf(value, null)
  }
}

export function encodeRuntimeRecord(value: unknown): string {
  const state = copyRuntimeRecord(value)
  // JSON.stringify consults inherited toJSON methods, even on plain arrays and objects.
  removeWirePrototypes(state)
  return JSON.stringify(state)
}
