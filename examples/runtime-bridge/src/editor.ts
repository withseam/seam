export type Editor = {
  selectedRoomId: number | null
  proposalId: number | null
  status: "draft" | "submitted"
}

export function initialEditor(): Editor {
  return { selectedRoomId: null, proposalId: null, status: "draft" }
}

export async function submitProposal(id: number): Promise<void> {
  const response = await fetch(`/api/proposals/${id}/submit`, { method: "POST" })
  if (!response.ok) throw new Error("The proposal could not be submitted")
}
