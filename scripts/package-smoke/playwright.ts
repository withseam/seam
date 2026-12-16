import { chromium } from "playwright"
import { createSeam, defineManifest, defineStore } from "seam-core"
import { playwrightSchema, playwrightStore } from "seam-playwright"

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
  } finally {
    await browser.close()
  }
}
