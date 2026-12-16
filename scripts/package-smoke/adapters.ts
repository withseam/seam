import { firebaseAuthStore, firestoreStore } from "seam-firebase"
import { gcsStore } from "seam-gcs"
import { mailpitStore } from "seam-mailpit"

export function main() {
  for (const create of [firebaseAuthStore, firestoreStore, gcsStore, mailpitStore]) {
    if (typeof create !== "function") throw new Error("A packed adapter export is unavailable")
  }
}
