# seam-playwright

Set up and verify browser state in a Playwright 1.66 Chromium test. Pass the
active Page, its exact HTTP(S) origin and a nonempty key prefix to
`playwrightStore`. Define manifests with the exported `playwrightSchema`.

- `cookies` covers host-only, unpartitioned cookies at `/` in the Page's
  browser context. An omitted SameSite attribute is observed as `null`.
- `localStorage` is scoped to the Page's origin in its browser context.
- `sessionStorage` is scoped to the Page's origin and tab.

All three resources support fixtures, verification, absence and completeness
within their scope. Cookie values and, by default, Web Storage values are
secret. Use `exposeWebStorageValues: true` only for a non-secret prefix.

Use a fresh browser context per test. Setup preserves existing keys and
refuses cookie writes at 180 cookies across the context to prevent Chromium
eviction. IndexedDB and application runtime state are outside this adapter.

[Runnable cart example](https://github.com/yoshinoriishii/seam/tree/main/examples/playwright-browser-state)
· [Adapter guarantees and limits](https://github.com/yoshinoriishii/seam/blob/main/docs/adapters.md#playwright)
