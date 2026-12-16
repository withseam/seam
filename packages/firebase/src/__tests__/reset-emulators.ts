/** The integration harness owns these disposable Firebase emulator projects. */
export async function resetEmulators(
  firestore: string,
  auth: string,
  project: string,
): Promise<void> {
  const deleteFixture = async (base: string, path: string, service: string) => {
    const response = await fetch(`${base.replace(/\/$/, "")}${path}`, { method: "DELETE" })
    if (!response.ok) throw new Error(`[test] resetting ${service} failed: HTTP ${response.status}`)
  }
  await Promise.all([
    deleteFixture(
      firestore,
      `/emulator/v1/projects/${project}/databases/(default)/documents`,
      "Firestore",
    ),
    deleteFixture(auth, `/emulator/v1/projects/${project}/accounts`, "Firebase Auth"),
  ])
}
