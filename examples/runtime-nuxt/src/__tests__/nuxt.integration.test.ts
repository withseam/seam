import { execFile } from "node:child_process"
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { chromium, type Browser, type BrowserContext } from "playwright"
import { createSeam, defineManifest, defineStore } from "@withseam/core"
import { runtimeResource, runtimeStore } from "@withseam/playwright/runtime"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import type { ProposalStatus } from "../../app/editor.js"

const origin = "http://nuxt-runtime-test.example"
const root = fileURLToPath(new URL("../../", import.meta.url))
const enabled =
  process.env.SEAM_TEST_PLAYWRIGHT === "1" || process.env.SEAM_REQUIRE_INTEGRATION === "1"
const { editor } = defineStore("runtime", { editor: runtimeResource<{ status: ProposalStatus }>() })
const ready = defineManifest("ready", (m) => ({
  editor: m.entry("editor", editor, { status: "ready" }),
}))
const submitted = ready.extend("submitted", (m) =>
  m.update(ready.handles.editor, { status: "submitted" }),
)

async function generate(artifacts: string, environment: "test" | "production") {
  await promisify(execFile)(
    process.execPath,
    [join(root, "node_modules/nuxt/bin/nuxt.mjs"), "build", "--envName", environment],
    {
      cwd: root,
      env: { ...process.env, SEAM_NUXT_ARTIFACTS: artifacts },
      timeout: 60_000,
    },
  )
  const publicPath = join(artifacts, ".output/public")
  const files = await readdir(publicPath, { recursive: true, withFileTypes: true })
  return new Map(
    await Promise.all(
      files
        .filter((file) => file.isFile())
        .map(async (file) => {
          const absolute = join(file.parentPath, file.name)
          return [absolute.slice(publicPath.length), await readFile(absolute)] as const
        }),
    ),
  )
}

async function serve(context: BrowserContext, assets: ReadonlyMap<string, Buffer>) {
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) {
      await route.abort()
      return
    }
    const name = url.pathname === "/" ? "/index.html" : url.pathname
    const body = assets.get(name)
    if (!body) {
      await route.fulfill({ status: 404 })
      return
    }
    const type = name.endsWith(".js")
      ? "application/javascript"
      : name.endsWith(".json")
        ? "application/json"
        : name.endsWith(".css")
          ? "text/css"
          : "text/html"
    await route.fulfill({ contentType: type, body })
  })
}

describe.skipIf(!enabled)("Nuxt useState after hydration", () => {
  let workspace: string | undefined
  let browser: Browser
  let tests: Awaited<ReturnType<typeof generate>>
  let production: Awaited<ReturnType<typeof generate>>

  beforeAll(async () => {
    workspace = await mkdtemp(join(tmpdir(), "seam-nuxt-browser-"))
    tests = await generate(join(workspace, "test"), "test")
    production = await generate(join(workspace, "production"), "production")
    browser = await chromium.launch()
  }, 120_000)
  afterAll(async () => {
    try {
      await browser?.close()
    } finally {
      if (workspace) await rm(workspace, { recursive: true, force: true })
    }
  })

  test("the server renders initial state and the hydrated app can restore and verify it", async () => {
    const serverOnly = await browser.newContext({
      javaScriptEnabled: false,
      serviceWorkers: "block",
    })
    try {
      await serve(serverOnly, tests)
      const page = await serverOnly.newPage()
      await page.goto(origin)
      expect(await page.getByLabel("Proposal status").textContent()).toBe("draft")
      expect(await page.getByRole("button", { name: "Submit proposal" }).isEnabled()).toBe(false)
    } finally {
      await serverOnly.close()
    }

    const context = await browser.newContext({ serviceWorkers: "block" })
    try {
      await serve(context, tests)
      const page = await context.newPage()
      await page.goto(origin)
      await page.waitForFunction(() => Object.hasOwn(window, "__seamRuntimeBridge"))
      const seam = createSeam({
        stores: {
          runtime: runtimeStore({
            page,
            origin,
            resources: {
              editor: { fields: { status: { type: "string", nullable: false } }, setup: true },
            },
          }),
        },
      })
      const before = await seam.setup(ready)
      await expect.poll(() => page.getByLabel("Proposal status").textContent()).toBe("ready")
      await page.getByRole("button", { name: "Submit proposal" }).click()
      expect((await seam.verify(submitted, { before })).passed).toBe(true)
    } finally {
      await context.close()
    }
  })

  test("Nuxt's production build hydrates without shipping the test plugin", async () => {
    expect(
      [...production].some(
        ([name, body]) => name.endsWith(".js") && body.includes("__seamRuntimeBridge"),
      ),
    ).toBe(false)
    const context = await browser.newContext({ serviceWorkers: "block" })
    try {
      await serve(context, production)
      const page = await context.newPage()
      await page.goto(origin)
      await page.getByRole("button", { name: "Submit proposal" }).click()
      expect(await page.getByLabel("Proposal status").textContent()).toBe("submitted")
      expect(await page.evaluate(() => Object.hasOwn(window, "__seamRuntimeBridge"))).toBe(false)
    } finally {
      await context.close()
    }
  })
})
