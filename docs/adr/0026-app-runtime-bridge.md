# ADR 0026 — Expose app-owned runtime state through a test entry point

Status: proposed (#90, #114, #115).

## Context

Browser storage and a live application store have different lifetimes.
A Pinia or Zustand editor may carry a selected proposal that never enters
Web Storage. Reconstructing its database rows does not restore that choice.

## Decision

A test application explicitly registers named state projections through
`seam-playwright/runtime-bridge` after its store is ready. Each projection
has a read function and can opt into restoration. The test entry point
installs the hook. Production entry points import the same application
without the hook, and browser tests inspect and load the production bundles
to check its absence.

`seam-playwright/runtime` adapts a Playwright Page to the existing store
protocol. A resource is the complete declared projection from that page's
main-world hook. The adapter checks the configured origin before evaluation
and inside the browser. An unavailable hook, missing declared field or
failed read rejects the operation. Setup requires permission in both the
adapter's declaration and the browser hook, applies the supplied fields
through the app's callback, and reads the projected state back. Completing
application-specific asynchronous work or controlling side effects is part
of that callback's contract.

Each installed hook supplies an opaque runtime identity for its document.
The adapter binds to that identity when it checks its target, and the hook
checks the identity before each read or restore. A reload, including one
during setup or verification, invalidates the connection. To use the new
document, create a fresh runtime store and sandbox. Use a `before` snapshot
from the new sandbox to verify continuity in that document.
Each tab has its own hook even if browser storage is shared.

Only explicitly projected JSON data crosses the hook. Unsupported values
are refused before serialization, and the adapter checks the returned
fields against its declaration. Secret values must stay outside projected
state.

## Consequences

- The same proposal manifest is exercised against Vue with Pinia and React
  with Zustand in Chromium, with database state represented by a separate
  store. The Nuxt example uses `useState` after hydration and a client
  plugin registered only in its test build. Frameworks stay in the examples.
- The bridge applies after client-side initialization. The examples keep
  one app instance per document. Restoring state during SSR, server sessions
  and in-document replacement of an exposed store are outside the tested
  range.
- Test and production build inputs remain separate. The hook's name is an
  implementation detail and does not provide access control for a deployed
  test build.
