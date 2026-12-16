import { defineNuxtPlugin, onNuxtReady, useState } from "#imports"
import { nextTick } from "vue"
import { installRuntimeBridge, type RuntimePort } from "@withseam/playwright/runtime-bridge"
import { proposalStatusKey, type ProposalStatus } from "../app/editor"

export default defineNuxtPlugin(() => {
  const status = useState<ProposalStatus>(proposalStatusKey)
  const editor: RuntimePort<{ status: ProposalStatus }> = {
    read: () => ({ status: status.value }),
    async restore(values) {
      if (values.status !== undefined) status.value = values.status
      await nextTick()
    },
  }
  onNuxtReady(() => installRuntimeBridge({ editor }), { timeout: 1000 })
})
