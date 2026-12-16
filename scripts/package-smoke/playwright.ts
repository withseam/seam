import { readFile } from "node:fs/promises"
import { chromium } from "playwright"
import { createSeam, defineManifest, defineStore } from "@withseam/core"
import { playwrightSchema, playwrightStore } from "@withseam/playwright"
import { runtimeResource, runtimeStore } from "@withseam/playwright/runtime"

export async function main() {
  if (process.env.SEAM_REQUIRE_INTEGRATION !== "1" && process.env.SEAM_TEST_PLAYWRIGHT !== "1")
    return
  const browser = await chromium.launch()
  try {
    const context = await browser.newContext()
    await context.route("**/*", (route) =>
      route.fulfill({ contentType: "text/html", body: "<!doctype html>" }),
    )
    const origin = "https://app.example.test"
    const page = await context.newPage()
    await page.goto(origin)
    const state = defineStore("browser", playwrightSchema)
    const seam = createSeam({
      stores: { browser: playwrightStore({ page, origin, prefix: "seam-" }) },
    })
    const contract = defineManifest("packed browser state", (m) =>
      m.entry("cart", state.sessionStorage, { name: "seam-status", value: "draft" }),
    )
    await seam.setup(contract)
    if (!(await seam.verify(contract)).passed) throw new Error("The fixture did not verify")
    await page.sessionStorage.setItem("seam-status", "paid")
    if ((await seam.verify(contract)).passed) throw new Error("The changed session value passed")

    const runtimePage = await context.newPage()
    const bridge = import.meta.resolve("@withseam/playwright/runtime-bridge")
    for (const name of ["runtime-bridge.js", "runtime-protocol.js"]) {
      const body = await readFile(new URL(name, bridge), "utf8")
      await runtimePage.route(`${origin}/${name}`, (route) =>
        route.fulfill({ contentType: "text/javascript", body }),
      )
    }
    await runtimePage.route(`${origin}/runtime`, (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><script type="module">
        import { installRuntimeBridge } from "/runtime-bridge.js"
        let status = "draft"
        installRuntimeBridge({ cart: {
          read: () => ({ status }), restore(values) { status = values.status ?? status },
        } })
        document.documentElement.dataset.ready = "yes"
      </script>`,
      }),
    )
    await runtimePage.goto(`${origin}/runtime`)
    await runtimePage.locator("html[data-ready=yes]").waitFor({ state: "attached" })
    const { cart } = defineStore("runtime", { cart: runtimeResource<{ status: string }>() })
    const runtime = createSeam({
      stores: {
        runtime: runtimeStore({
          page: runtimePage,
          origin,
          resources: {
            cart: { setup: true, fields: { status: { type: "string", nullable: false } } },
          },
        }),
      },
    })
    const paid = defineManifest("paid", (m) => m.entry("cart", cart, { status: "paid" }))
    if ((await runtime.verify(paid)).passed)
      throw new Error("Packed runtime matched the draft cart")
    await runtime.setup(paid)
    if (!(await runtime.verify(paid)).passed)
      throw new Error("Packed runtime did not restore the cart")
  } finally {
    await browser.close()
  }
}
