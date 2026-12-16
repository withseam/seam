/** The integration harness owns the disposable Mailpit inbox. */
export async function resetInbox(url: string): Promise<void> {
  const response = await fetch(`${url.replace(/\/$/, "")}/api/v1/messages`, { method: "DELETE" })
  if (!response.ok) throw new Error(`[test] resetting Mailpit failed: HTTP ${response.status}`)
}
