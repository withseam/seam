import { chromium } from "playwright"
import { createSeam, defineManifest, defineStore } from "@withseam/core"
import { playwrightSchema, playwrightStore } from "@withseam/playwright"
import { expect, test } from "vitest"

const run = process.env.SEAM_REQUIRE_INTEGRATION === "1" || process.env.SEAM_TEST_PLAYWRIGHT === "1"

test.skipIf(!run)("verify a cart confirmation in Chromium", async () => {
  const browser = await chromium.launch()
  try {
    const origin = "https://shop.example.test"
    const context = await browser.newContext()
    await context.route("**/*", (route) =>
      route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Shop</title>" }),
    )
    const page = await context.newPage()
    await page.goto(origin)

    const browserState = defineStore("browser", playwrightSchema)
    const seam = createSeam({
      stores: { browser: playwrightStore({ page, origin, prefix: "seam-" }) },
    })
    const draft = defineManifest("draft cart", (m) => ({
      cart: m.entry("cart", browserState.sessionStorage, {
        name: "seam-cart-status",
        value: "draft",
      }),
    }))
    const confirmed = draft.extend("confirmed cart", (m) =>
      m.update(draft.handles.cart, { value: "confirmed" }),
    )

    const before = await seam.setup(draft)
    await page.sessionStorage.setItem("seam-cart-status", "confirmed")
    expect((await seam.verify(confirmed, { before })).passed).toBe(true)
  } finally {
    await browser.close()
  }
})
