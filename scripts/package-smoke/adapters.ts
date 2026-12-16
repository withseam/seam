import { firebaseAuthStore, firestoreStore } from "@withseam/firebase"
import { gcsStore } from "@withseam/gcs"
import { mailpitStore } from "@withseam/mailpit"

export function main() {
  for (const create of [firebaseAuthStore, firestoreStore, gcsStore, mailpitStore]) {
    if (typeof create !== "function") throw new Error("A packed adapter export is unavailable")
  }
  const url = "http://localhost"
  const projectId = "demo-seam"
  for (const store of [
    firebaseAuthStore({ url, projectId }),
    firestoreStore({ url, projectId, collections: ["test"] }),
    mailpitStore({ url }),
  ]) {
    if ("clear" in store) throw new Error("A packed adapter exposes a destructive reset")
  }
}
