import type { Page } from "playwright"
import { resourceType, type FieldSpec, type ResourceSpec, type StoreAdapter } from "@withseam/core"
import { browserOrigin } from "./browser-origin.js"
import {
  RUNTIME_BRIDGE,
  RUNTIME_DOCUMENT_CHANGED,
  copyRuntimeRecord,
  encodeRuntimeRecord,
  type RuntimeBridge,
  type RuntimeOperation,
  type RuntimeRecord,
  type RuntimeRequest,
  type RuntimeValue,
} from "./runtime-protocol.js"

type RuntimeField = FieldSpec & { readonly type: "string" | "number" | "boolean" | "json" }

export interface RuntimeStoreOptions {
  readonly page: Page
  readonly origin: string
  readonly resources: Readonly<
    Record<
      string,
      {
        readonly fields: Readonly<Record<string, RuntimeField>>
        /** Opt in only when the app exposes a working restore function. */
        readonly setup?: true
      }
    >
  >
}

export function runtimeResource<S extends { readonly [K in keyof S]: RuntimeValue }>(
  name?: string,
) {
  return resourceType<S & { readonly runtimeId: string }, "runtimeId">(name)
}

export function runtimeStore({
  page,
  origin: input,
  resources: declared,
}: RuntimeStoreOptions): StoreAdapter {
  const scope = browserOrigin(input)
  const origin = scope.origin
  const declarations = Object.entries(declared).map(([name, { fields, setup }]) => {
    if (!name || Object.hasOwn(fields, "runtimeId")) {
      throw new Error("[seam-runtime] resource names must be nonempty and runtimeId is reserved")
    }
    const description: ResourceSpec = {
      key: ["runtimeId"],
      generated: ["runtimeId"],
      capabilities: { setup: setup === true, discover: "all" },
      fields: Object.freeze({
        ...Object.fromEntries(
          Object.entries(fields).map(([key, field]) => [key, Object.freeze({ ...field })]),
        ),
        runtimeId: Object.freeze({ type: "string", nullable: false }),
      }),
    }
    return [name, description] as const
  })
  const resources = Object.freeze(Object.fromEntries(declarations))
  const connect = declarations.map(([name, spec]) => ({ name, setup: spec.capabilities.setup }))
  if (!connect.length) throw new Error("[seam-runtime] declare at least one runtime resource")
  let connectedRuntimeId: string | undefined

  const exchange = async (request: RuntimeRequest) => {
    if (page.isClosed() || new URL(page.url()).origin !== origin) {
      throw new Error("[seam-runtime] page is closed or outside the configured origin")
    }
    const result = await page.evaluate(
      async ({ origin, slot, request }) => {
        if (window.location.origin !== origin) {
          throw new Error("[seam-runtime] page is outside the configured origin")
        }
        const bridge = Object.hasOwn(window, slot)
          ? (window as unknown as Record<string, RuntimeBridge | undefined>)[slot]
          : undefined
        if (!bridge || typeof bridge.exchange !== "function") {
          throw new Error("[seam-runtime] the app's test runtime bridge is not ready")
        }
        return bridge.exchange(request)
      },
      { origin, slot: RUNTIME_BRIDGE, request },
    )
    if (typeof result?.runtimeId !== "string" || !/^[a-f0-9]{32}$/.test(result.runtimeId)) {
      throw new Error("[seam-runtime] invalid runtime bridge identity")
    }
    return result
  }
  const spec = (name: string): ResourceSpec => {
    if (!Object.hasOwn(resources, name)) {
      throw new Error(`[seam-runtime] unknown runtime resource "${name}"`)
    }
    return resources[name]!
  }
  const validateFields = (name: string, state: RuntimeRecord, partial: boolean) => {
    const fields = spec(name).fields!
    for (const [field, value] of Object.entries(state)) {
      const declared = Object.hasOwn(fields, field) ? fields[field] : undefined
      if (
        !declared ||
        field === "runtimeId" ||
        (value === null
          ? !declared.nullable
          : declared.type !== "json" && typeof value !== declared.type)
      )
        throw new Error(`[seam-runtime] ${name}.${field}: unexpected field or value type`)
    }
    if (!partial) {
      for (const field of Object.keys(fields)) {
        if (field !== "runtimeId" && !Object.hasOwn(state, field)) {
          throw new Error(`[seam-runtime] ${name}.${field}: a declared field was not read`)
        }
      }
    }
  }
  const record = async (request: RuntimeOperation) => {
    const expectedId = connectedRuntimeId
    if (expectedId === undefined)
      throw new Error("[seam-runtime] connect to the runtime before use")
    const { runtimeId, payload } = await exchange({ ...request, runtimeId: expectedId })
    if (runtimeId !== expectedId) throw new Error(RUNTIME_DOCUMENT_CHANGED)
    if (typeof payload !== "string") throw new Error("[seam-runtime] runtime state was not read")
    const state = copyRuntimeRecord(JSON.parse(payload))
    validateFields(request.name, state, false)
    return { runtimeId, ...state }
  }
  return {
    resources,
    async target() {
      const { runtimeId } = await exchange({ kind: "connect", resources: connect })
      if (connectedRuntimeId !== undefined && runtimeId !== connectedRuntimeId) {
        throw new Error(RUNTIME_DOCUMENT_CHANGED)
      }
      connectedRuntimeId = runtimeId
      return {
        kind: "external",
        system: "playwright-runtime",
        endpoint: origin,
        names: [scope.hostname],
        storage: connect.map(({ name }) => ({
          domain: `playwright-runtime:${runtimeId}`,
          partition: name,
        })),
      }
    },
    async materialize(name, values) {
      if (!spec(name).capabilities.setup)
        throw new Error(`[seam-runtime] ${name} cannot be restored`)
      const state = copyRuntimeRecord(values)
      validateFields(name, state, true)
      return record({ name, kind: "restore", payload: encodeRuntimeRecord(state) })
    },
    async discover(name) {
      spec(name)
      return [await record({ name, kind: "read" })]
    },
  }
}
