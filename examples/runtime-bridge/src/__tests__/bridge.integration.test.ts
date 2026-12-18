import { fileURLToPath } from "node:url"
import { chromium, type Browser, type BrowserContext } from "playwright"
import { createSeam, defineManifest, defineStore, expr, memoryStore, resourceType } from "@withseam/core"
import { runtimeResource, runtimeStore } from "@withseam/playwright/runtime"
import { build } from "vite"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest"
import type { Editor } from "../editor.js"

const enabled =
  process.env.SEAM_TEST_PLAYWRIGHT === "1" || process.env.SEAM_REQUIRE_INTEGRATION === "1"
const origin = "http://runtime-test.example"
const otherOrigin = "http://other-test.example"
const root = fileURLToPath(new URL("../../", import.meta.url))

const runtime = defineStore("runtime", {
  editor: runtimeResource<Editor>(),
  status: runtimeResource<Pick<Editor, "status">>(),
})
const db = defineStore("db", {
  proposals: resourceType<{ id: number; roomId: number; status: Editor["status"] }, "id">(),
})

const draft = defineManifest("draft", (m) => {
  const proposal = m.entry("proposal", db.proposals, {
    id: expr.generated(),
    roomId: 42,
    status: "draft",
  })
  const editor = m.entry("editor", runtime.editor, {
    selectedRoomId: expr.ref(proposal, "roomId"),
    proposalId: expr.ref(proposal, "id"),
    status: "draft",
  })
  return { proposal, editor }
})
const submitted = draft.extend("submitted", (m) => {
  m.update(draft.handles.proposal, { status: "submitted" })
  m.update(draft.handles.editor, { status: "submitted" })
})
const empty = defineManifest("empty", (m) =>
  m.entry("editor", runtime.editor, { selectedRoomId: null, proposalId: null, status: "draft" }),
)
const absent = defineManifest("absent", (m) => m.absent(runtime.editor, { status: "submitted" }))
const fields = {
  selectedRoomId: { type: "number", nullable: true },
  proposalId: { type: "number", nullable: true },
  status: { type: "string", nullable: false },
} as const

const state = (page: Parameters<typeof runtimeStore>[0]["page"]) =>
  runtimeStore({
    page,
    origin,
    resources: {
      editor: { fields, setup: true },
      status: { fields: { status: fields.status } },
    },
  })

async function assets(entries?: readonly string[]) {
  const built = await build({
    configFile: entries ? false : root + "vite.config.ts",
    root,
    logLevel: "silent",
    build: {
      write: false,
      ...(entries && { rollupOptions: { input: entries.map((name) => root + name) } }),
    },
  })
  if (Array.isArray(built) || !("output" in built)) throw new Error("Unexpected Vite build output")
  return built.output.map((file) => {
    const bytes = file.type === "asset" ? file.source : file.code
    return [
      `/${file.fileName}`,
      typeof bytes === "string" ? bytes : Buffer.from(bytes).toString("utf8"),
    ] as const
  })
}

describe.skipIf(!enabled)("App-owned runtime state in Chromium", () => {
  let browser: Browser
  let context: BrowserContext
  let files: Map<string, string>
  let production: Awaited<ReturnType<typeof assets>>
  let submit: ((id: number) => boolean) | undefined

  beforeAll(async () => {
    const testFiles = await assets(["test-pinia.html", "test-zustand.html"])
    production = await assets()
    files = new Map([...testFiles, ...production])
    browser = await chromium.launch()
  }, 25_000)
  afterAll(async () => {
    await browser?.close()
  })
  beforeEach(async () => {
    submit = undefined
    context = await browser.newContext({ serviceWorkers: "block" })
    await context.route("**/*", async (route) => {
      const { origin: requestOrigin, pathname } = new URL(route.request().url())
      if (requestOrigin !== origin && requestOrigin !== otherOrigin) {
        await route.abort()
        return
      }
      const request = /^\/api\/proposals\/(\d+)\/submit$/.exec(pathname)
      if (request && route.request().method() === "POST") {
        await route.fulfill({ status: submit?.(Number(request[1])) ? 204 : 404 })
        return
      }
      const body = files.get(pathname)
      if (body === undefined) {
        await route.fulfill({ status: 404, body: "Not found" })
        return
      }
      await route.fulfill({
        contentType: pathname.endsWith(".html") ? "text/html" : "application/javascript",
        body,
      })
    })
  })
  afterEach(async () => {
    await context?.close()
  })

  async function open(name: string, host = origin) {
    const page = await context.newPage()
    await page.goto(`${host}/${name}.html`)
    await page.getByRole("heading", { name: "Proposal editor" }).waitFor()
    return page
  }

  test.each(["pinia", "zustand"])(
    "the same typed contract spans the DB and %s",
    async (framework) => {
      const database = memoryStore({ proposals: { key: ["id"], generated: ["id"] } })
      submit = (id) => database.update("proposals", { id }, { status: "submitted" }) === 1
      const page = await open(`test-${framework}`)
      const seam = createSeam({ stores: { db: database, runtime: state(page) } })
      const before = await seam.setup(draft)
      expect(before.get(draft.handles.editor, "selectedRoomId")).toMatchObject({ value: 42 })
      await expect.poll(() => page.getByLabel("Selected room").textContent()).toBe("42")
      await page.getByRole("button", { name: "Submit proposal" }).click()
      await expect.poll(() => page.getByLabel("Proposal status").textContent()).toBe("submitted")
      expect((await seam.verify(submitted, { before })).passed).toBe(true)
      database.update("proposals", {}, { status: "draft" })
      expect((await seam.verify(submitted, { before })).passed).toBe(false)
    },
  )

  test("a reloaded page needs a fresh runtime store and sandbox", async () => {
    const page = await open("test-pinia")
    const store = state(page)
    const seam = createSeam({ stores: { runtime: store } })
    const before = await seam.setup(empty)
    await page.reload()
    await page.waitForFunction(() => Object.hasOwn(window, "__seamRuntimeBridge"))
    await expect(seam.verify(empty)).rejects.toThrow(/runtime document changed/)
    await expect(seam.verify(empty, { before })).rejects.toThrow(/runtime document changed/)
    const stale = createSeam({ stores: { runtime: store } })
    await expect(stale.verify(empty)).rejects.toThrow(/target cannot be identified/)
    const fresh = createSeam({ stores: { runtime: state(page) } })
    expect((await fresh.verify(empty)).passed).toBe(true)
    await expect(fresh.verify(empty, { before })).rejects.toThrow(/another sandbox/)
  })

  test("a verification cannot combine runtime evidence across a same-origin reload", async () => {
    const page = await open("test-pinia")
    const store = state(page)
    let reloadAfterRead = false
    const seam = createSeam({
      stores: {
        runtime: {
          ...store,
          async discover(name, filters) {
            const original = await store.discover(name, filters)
            if (reloadAfterRead && name === "editor") {
              reloadAfterRead = false
              await page.reload()
              await page.waitForFunction(() => Object.hasOwn(window, "__seamRuntimeBridge"))
            }
            return original
          },
        },
      },
    })
    await seam.setup(
      defineManifest("seed", (m) => m.entry("editor", runtime.editor, { status: "submitted" })),
    )
    // Both projections read the same app state, so no document can satisfy these together.
    const contradiction = defineManifest("contradiction", (m) => {
      m.entry("editor", runtime.editor, { status: "submitted" })
      m.entry("status", runtime.status, { status: "draft" })
    })
    reloadAfterRead = true
    await expect(seam.verify(contradiction)).rejects.toThrow(/runtime document changed/)
    expect(await page.getByLabel("Proposal status").textContent()).toBe("draft")
  })

  test("a reload just before browser evaluation cannot restore into the new document", async () => {
    const page = await open("test-zustand")
    const seam = createSeam({ stores: { runtime: state(page) } })
    const evaluate = page.evaluate.bind(page)
    const spy = vi.spyOn(page, "evaluate").mockImplementation(async (fn, argument) => {
      const request = (argument as { request?: { kind?: string } } | undefined)?.request
      if (request?.kind === "restore") {
        await page.reload()
        await page.waitForFunction(() => Object.hasOwn(window, "__seamRuntimeBridge"))
      }
      return evaluate(fn, argument)
    })
    try {
      const fixture = defineManifest("fixture", (m) =>
        m.entry("editor", runtime.editor, { status: "submitted" }),
      )
      await expect(seam.setup(fixture)).rejects.toMatchObject({
        name: "SetupError",
        cause: { message: expect.stringMatching(/runtime document changed/) },
      })
      expect(await page.getByLabel("Proposal status").textContent()).toBe("draft")
    } finally {
      spy.mockRestore()
    }
  })

  test("two tabs in one context hold separate app-state instances", async () => {
    const first = await open("test-zustand")
    const other = await open("test-zustand")
    const initial = defineManifest("select", (m) =>
      m.entry("editor", runtime.editor, { selectedRoomId: 42 }),
    )
    await createSeam({ stores: { runtime: state(first) } }).setup(initial)
    expect((await createSeam({ stores: { runtime: state(other) } }).verify(empty)).passed).toBe(
      true,
    )
    await expect.poll(() => first.getByLabel("Selected room").textContent()).toBe("42")
    expect(await other.getByLabel("Selected room").textContent()).toBe("None")
  })

  test("the app's inherited JSON serializer cannot change observed evidence", async () => {
    const page = await open("test-pinia")
    await page.evaluate(() => {
      Object.defineProperty(Object.prototype, "toJSON", {
        value() {
          if (
            Object.hasOwn(this, "selectedRoomId") &&
            Object.hasOwn(this, "proposalId") &&
            Object.hasOwn(this, "status")
          ) {
            return { ...this, status: "submitted" }
          }
          return this
        },
        configurable: true,
      })
    })
    const seam = createSeam({ stores: { runtime: state(page) } })
    const submitted = defineManifest("submitted before clicking", (m) =>
      m.entry("editor", runtime.editor, { status: "submitted" }),
    )
    expect(await page.getByLabel("Proposal status").textContent()).toBe("draft")
    expect((await seam.verify(submitted)).passed).toBe(false)
    expect((await seam.verify(empty)).passed).toBe(true)
  })

  test("observe-only state cannot be used for setup, before any other store writes", async () => {
    const page = await open("test-pinia")
    const database = memoryStore({ proposals: { key: ["id"], generated: ["id"] } })
    const seam = createSeam({ stores: { db: database, runtime: state(page) } })
    const observe = defineManifest("observe", (m) =>
      m.entry("status", runtime.status, { status: "draft" }),
    )
    expect((await seam.verify(observe)).passed).toBe(true)
    const fixture = observe.extend("writes", (m) =>
      m.entry("proposal", db.proposals, { id: expr.generated(), roomId: 42, status: "draft" }),
    )
    await expect(seam.setup(fixture)).rejects.toThrow(/runtime.status does not support setup/)
    const incompatible = createSeam({
      stores: {
        db: database,
        runtime: runtimeStore({
          page,
          origin,
          resources: { status: { fields: { status: fields.status }, setup: true } },
        }),
      },
    })
    await expect(incompatible.setup(fixture)).rejects.toMatchObject({
      cause: expect.objectContaining({ message: expect.stringContaining("app cannot restore") }),
    })
    expect(database.all("proposals")).toEqual([])
  })

  test("the runtime hook cannot be used after navigating to a different origin", async () => {
    const page = await open("test-zustand")
    const seam = createSeam({ stores: { runtime: state(page) } })
    expect((await seam.verify(absent)).passed).toBe(true)
    await page.goto(`${otherOrigin}/test-zustand.html`)
    await page.getByRole("heading", { name: "Proposal editor" }).waitFor()
    await expect(seam.verify(absent)).rejects.toThrow(/outside the configured origin/)
  })

  test.each(["pinia", "zustand"])(
    "the production %s build contains no runtime bridge",
    async (framework) => {
      expect(production.every(([, asset]) => !asset.includes("__seamRuntimeBridge"))).toBe(true)
      const page = await open(framework)
      expect(await page.evaluate(() => Object.hasOwn(window, "__seamRuntimeBridge"))).toBe(false)
      const seam = createSeam({ stores: { runtime: state(page) } })
      await expect(seam.verify(absent)).rejects.toMatchObject({
        cause: expect.objectContaining({ message: expect.stringContaining("bridge is not ready") }),
      })
    },
  )

  test("a partial projection cannot satisfy absence", async () => {
    const page = await context.newPage()
    await page.goto(`${origin}/missing-field.html`)
    await page.evaluate(() => {
      Object.defineProperty(window, "__seamRuntimeBridge", {
        value: {
          exchange: async () => ({ runtimeId: "a".repeat(32), payload: "{}" }),
        },
      })
    })
    const seam = createSeam({ stores: { runtime: state(page) } })
    await expect(seam.verify(absent)).rejects.toThrow(/a declared field was not read/)
  })
})
