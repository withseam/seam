import { installRuntimeBridge, type RuntimePort } from "@withseam/playwright/runtime-bridge"
import type { Editor } from "./editor.js"
import { mountZustandEditor } from "./zustand.js"

const store = mountZustandEditor()
const editor: RuntimePort<Editor> = {
  read() {
    const { selectedRoomId, proposalId, status } = store.getState()
    return { selectedRoomId, proposalId, status }
  },
  restore(values) {
    store.setState(values)
  },
}
installRuntimeBridge({ editor, status: { read: () => ({ status: store.getState().status }) } })
