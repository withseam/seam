import { nextTick } from "vue"
import { installRuntimeBridge, type RuntimePort } from "@withseam/playwright/runtime-bridge"
import type { Editor } from "./editor.js"
import { mountPiniaEditor } from "./pinia.js"

const store = mountPiniaEditor()
const editor: RuntimePort<Editor> = {
  read() {
    const { selectedRoomId, proposalId, status } = store
    return { selectedRoomId, proposalId, status }
  },
  async restore(values) {
    store.$patch((state) => Object.assign(state, values))
    await nextTick()
  },
}
installRuntimeBridge({ editor, status: { read: () => ({ status: store.status }) } })
