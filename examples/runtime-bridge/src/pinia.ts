import { createPinia, defineStore } from "pinia"
import { createApp, h } from "vue"
import { initialEditor, submitProposal } from "./editor.js"

const useEditor = defineStore("editor", { state: initialEditor })

export function mountPiniaEditor() {
  const pinia = createPinia()
  const editor = useEditor(pinia)
  createApp({
    setup() {
      return () =>
        h("main", [
          h("h1", "Proposal editor"),
          h("output", { "aria-label": "Proposal status" }, editor.status),
          h("output", { "aria-label": "Selected room" }, String(editor.selectedRoomId ?? "None")),
          h("button", {
            disabled: editor.proposalId === null || editor.status === "submitted",
            async onClick() {
              const id = editor.proposalId
              if (id === null) return
              await submitProposal(id)
              editor.status = "submitted"
            },
          }, "Submit proposal"),
        ])
    },
  }).use(pinia).mount("#app")
  return editor
}
