# Verify browser state with Playwright

The example creates a cart fixture in Chromium session storage. The
application marks the cart confirmed and Seam checks the new value against
a child manifest. A fresh context and the `seam-` prefix contain the example's
state. The page is served by Playwright routing, so there is no network
service to provision.

Run the [example test](../../packages/playwright/src/__tests__/getting-started.integration.test.ts)
from the repository root:

```sh
vp install
node packages/playwright/node_modules/playwright/cli.js install --only-shell chromium
SEAM_TEST_PLAYWRIGHT=1 vp run test packages/playwright/src/__tests__/getting-started.integration.test.ts
```

See the [Playwright adapter guarantees](../../docs/adapters.md#playwright).
