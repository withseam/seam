# ADR 0025 — Scoped Playwright browser state

Status: accepted (#50).

## Context

Cookies and browser storage can be part of an E2E state contract. Playwright
can export browser-context state, including IndexedDB when requested.
Restoring that whole snapshot into an existing context clears its cookies
and can replace storage belonging to unrelated origins and tests. Session
storage is tab-scoped and is outside the context snapshot format.

## Decision

- A `seam-playwright` adapter binds a Chromium Page to one HTTP(S) origin
  and a nonempty key prefix. Its target is the confirmed origin and its
  hostname. This uses the sandbox connection guard (ADR 0017) even when
  the browser and application are both local.
- `localStorage` is scoped to the page's origin in its browser context.
  `sessionStorage` is scoped to the same origin in that tab. The adapter
  checks the origin inside the synchronous access operation, in an isolated
  Chromium world that supplies the native storage methods. Navigation does
  not redirect a write to another origin.
- `cookies` covers host-only, unpartitioned cookies at `/` with the prefix
  in the page's context. Cookies share their host scope across ports and
  schemes. Readback includes both secure and nonsecure cookies so an
  existing secure cookie cannot be overwritten through an HTTP page.
  The adapter reads the page context through the Chromium protocol to
  preserve opaque partition markers and omitted SameSite attributes. A
  parent-domain or partitioned cookie in the root namespace is refused.
  Cookies at other paths are outside this resource. An omitted SameSite
  attribute is observed as null and null in setup omits the attribute.
- Setup inserts one absent key and confirms its value through the backing
  browser. It refuses an existing key. Discovery reads the list of keys
  in the namespace so that completeness and absence are scoped to that
  namespace. A read failure or ambiguous cookie identity is an error.
- Cookie values are always secret. Web Storage values are secret by
  default. A caller can opt in to exposing the values of a prefix that
  contains only non-secret application data. Secret values are checked
  through the adapter without adding them to snapshots or diagnostics.

## Consequences

Use a fresh browser context for each test. The adapter makes no cross-tab
transactional guarantee about concurrent writes to the same Web Storage
key or the same cookie. It edits individual keys and preserves unrelated
browser state.

Cookie setup serializes writes through Seam in a context and reserves room
before each insert. It counts every cookie in the context and refuses at
180, Chromium's per-domain maximum. This conservative bound includes
unrelated domains so the adapter can avoid quota eviction without a public
suffix list. Finish application cookie writes before setup.

IndexedDB, OPFS, partitioned cookies and application runtime state are
outside this adapter. Capture APIs can be useful for creating a fresh
Playwright context. Restoring IndexedDB into a live context requires
database-level ownership and a format for safely restoring values within
that database.

The adapter runs integration and conformance tests against real Chromium
on both supported CI Node lines.
