# Verify Nuxt state after hydration

This Nuxt 4 app stores the editor status using `useState`. The browser test
first checks the prerendered page with JavaScript disabled. It then loads
that page normally, waits for hydration and the test hook, restores a
fixture, clicks Submit and verifies the updated state.

The client-only test plugin registers the bridge in `onNuxtReady`. It reads
the same `useState` value as the editor and updates it through the normal
reactivity API. Nuxt registers the plugin only for the explicitly selected
`test` build environment. The tests also build and load the production app,
verify that it hydrates and handles a click, and confirm that its client
assets omit the runtime hook.
[Nuxt useState](https://nuxt.com/docs/4.x/api/composables/use-state) ·
[Nuxt onNuxtReady](https://nuxt.com/docs/4.x/api/utils/on-nuxt-ready)

From the repository root, with Chromium installed for Playwright:

```sh
SEAM_TEST_PLAYWRIGHT=1 vp run test examples/runtime-nuxt/src/__tests__/nuxt.integration.test.ts
```

The example uses Nuxt 4.7.1. It exercises one client app per page, after
hydration. Server-side mutation, SSR-time restore and server sessions are
outside this example.
