# Verify a proposal across database and browser runtime state

This example runs the same Seam contract against a Vue application using
Pinia and a React application using Zustand. The proposal row belongs to a
separate store, and the editor keeps its selected room and proposal in app
memory. Setup writes the row and restores the editor using the row's
generated ID. The browser submits the proposal over HTTP, then Seam checks
the editor and the database together.

Install Chromium from `packages/playwright` with
`vp exec playwright install chromium`. From the repository root, run:

```sh
SEAM_TEST_PLAYWRIGHT=1 vp run test examples/runtime-bridge/src/__tests__/bridge.integration.test.ts
```

To use the bridge in another app, expose only the data the test can safely
observe. The Pinia test entry point projects three fields and applies
restoration using `$patch()`. The Zustand test entry point reads the same
fields and restores them with `setState()`.

- [Pinia test entry](./src/pinia-test.ts)
- [Zustand test entry](./src/zustand-test.ts)
- [Playwright test and shared Manifest](./src/__tests__/bridge.integration.test.ts)

The app imports `installRuntimeBridge` from
`@withseam/playwright/runtime-bridge` in its test entry only. Call it once after
the app initializes. Each named projection defines `read()` and can
provide `restore(fields)`. Restore applies the supplied fields and
resolves when they can be read back. Use a separate entry and build input
for production, as this example does. Keep passwords, session tokens and
other secrets out of the projection.

In the test, use `runtimeStore({ page, origin, resources })` from
`@withseam/playwright/runtime`. Declare every projected field and enable
`setup: true` only for a resource with an app restorer. Use
`runtimeResource<T>()` with `defineStore` to type a Manifest. The adapter
provides the generated `runtimeId` key. Begin at the configured HTTP(S)
origin after the test entry has run. The usual connection guard applies
to that origin and its hostname.

The verified range is one initialized client-side app per page in
Chromium. After a reload, create a fresh `runtimeStore` and sandbox for the
new document. Tabs have separate runtime state, and setup refuses
observe-only projections. Values must be plain JSON data, with no
classes, accessors, holes, cycles, non-finite numbers or negative zero.
The [Nuxt example](../runtime-nuxt) exercises an app using `useState`
after client hydration.

Run `vp run --filter seam-example-runtime-bridge build` to build the two
production pages. Their entry points share the app code and omit the
runtime hooks; the browser tests check that neither production bundle
contains the bridge.
