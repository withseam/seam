import { firebaseAuthStore, firestoreStore } from "@withseam/firebase"
import { gcsStore } from "@withseam/gcs"
import { mailpitStore } from "@withseam/mailpit"

export function main() {
  for (const create of [firebaseAuthStore, firestoreStore, gcsStore, mailpitStore]) {
    if (typeof create !== "function") throw new Error("A packed adapter export is unavailable")
  }
}
