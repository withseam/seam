import {
  RUNTIME_BRIDGE,
  RUNTIME_DOCUMENT_CHANGED,
  copyRuntimeRecord,
  type RuntimeBridge,
  type RuntimeRecord,
} from "./runtime-protocol.js"

export type { RuntimeRecord, RuntimeValue } from "./runtime-protocol.js"

export interface RuntimePort<State extends RuntimeRecord = RuntimeRecord> {
  read(): State | Promise<State>
  /** Applies just the supplied fields and resolves when they can be read back. */
  restore?(values: Partial<State>): void | Promise<void>
}

/** Call from a browser test entry point after the app is ready. */
export function installRuntimeBridge(ports: Readonly<Record<string, RuntimePort>>): void {
  if (Object.hasOwn(window, RUNTIME_BRIDGE)) {
    throw new Error("[seam-runtime] this document already has a runtime bridge")
  }
  const byName = new Map(Object.entries(ports))
  const runtimeId = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("")
  const port = (name: string) => {
    const found = byName.get(name)
    if (!found || typeof found.read !== "function") {
      throw new Error(`[seam-runtime] app has no ready runtime resource "${name}"`)
    }
    return found
  }
  const bridge: RuntimeBridge = {
    async exchange(request) {
      if (request.kind === "connect") {
        for (const { name, setup } of request.resources) {
          const current = port(name)
          if (setup && typeof current.restore !== "function")
            throw new Error(`[seam-runtime] app cannot restore runtime resource "${name}"`)
        }
        return { runtimeId }
      }
      if (request.runtimeId !== runtimeId) throw new Error(RUNTIME_DOCUMENT_CHANGED)
      const current = port(request.name)
      if (request.kind === "restore") {
        if (typeof current.restore !== "function") {
          throw new Error(`[seam-runtime] app cannot restore runtime resource "${request.name}"`)
        }
        const state = copyRuntimeRecord(JSON.parse(request.payload))
        try {
          await current.restore(state)
        } catch {
          throw new Error(`[seam-runtime] app could not restore runtime resource "${request.name}"`)
        }
      }
      let observed: unknown
      try {
        observed = await current.read()
      } catch {
        throw new Error(`[seam-runtime] app could not read runtime resource "${request.name}"`)
      }
      const state = copyRuntimeRecord(observed)
      return { runtimeId, payload: JSON.stringify(state) }
    },
  }
  Object.defineProperty(window, RUNTIME_BRIDGE, { value: Object.freeze(bridge) })
}
