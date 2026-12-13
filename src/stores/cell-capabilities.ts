/**
 * Shared guard for store adapters: a store declares which markers its fields
 * cannot honour, and they are rejected explicitly (at definition time via
 * `validate`, and again at verification) instead of being skipped, compared as
 * text or replaced by a default. Nested cells (JSON, segment arrays,
 * `objectFromEntries`) are walked too.
 */

import { visitManifestCell } from "../cell-walk.js"
import { isManifestMarker, type ManifestCell, type ManifestMarker } from "../types.js"

export function rejectUnsupportedMarkers(
  store: string,
  entryKey: string,
  columns: Record<string, unknown>,
  isUnsupported: (marker: ManifestMarker) => boolean,
  reason: string,
): void {
  for (const [column, cell] of Object.entries(columns)) {
    visitManifestCell(cell as ManifestCell, (candidate, path) => {
      if (isManifestMarker(candidate) && isUnsupported(candidate)) {
        const where = [column, ...path].join(".")
        throw new Error(
          `[seam] ${store} entry "${entryKey}": ${candidate.kind} at "${where}" ${reason}`,
        )
      }
    })
  }
}

/** Markers whose value the store must assign; stores that assign nothing reject them. */
export function isStoreAssignedMarker(marker: ManifestMarker): boolean {
  return marker.kind === "auto_increment" || marker.kind === "deferred_ref"
}
