import { createElement as h } from "react"
import { createRoot } from "react-dom/client"
import { useStore } from "zustand"
import { createStore } from "zustand/vanilla"
import { initialEditor, submitProposal } from "./editor.js"

export function mountZustandEditor() {
  const editor = createStore(initialEditor)
  const root = document.querySelector("#app")
  if (!root) throw new Error("The editor's root element is missing")
  function App() {
    const { proposalId, selectedRoomId, status } = useStore(editor)
    return h("main", null,
      h("h1", null, "Proposal editor"),
      h("output", { "aria-label": "Proposal status" }, status),
      h("output", { "aria-label": "Selected room" }, String(selectedRoomId ?? "None")),
      h("button", {
        disabled: proposalId === null || status === "submitted",
        async onClick() {
          if (proposalId === null) return
          await submitProposal(proposalId)
          editor.setState({ status: "submitted" })
        },
      }, "Submit proposal"),
    )
  }
  createRoot(root).render(h(App))
  return editor
}
