import { chromium, type Browser, type BrowserContext, type Page } from "playwright"
import {
  createSeam,
  defineManifest,
  defineStore,
  expr,
  memoryStore,
  resource,
  resourceType,
} from "@withseam/core"
import { resourceConformanceSuite } from "@withseam/core/testkit"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest"
import { playwrightSchema, playwrightStore } from "../index.js"

const run = process.env.SEAM_REQUIRE_INTEGRATION === "1" || process.env.SEAM_TEST_PLAYWRIGHT === "1"
const origin = "https://app.example.test"
const otherOrigin = "https://elsewhere.test"
const prefix = "seam-"
const state = defineStore("browser", playwrightSchema)

describe.skipIf(!run)("Chromium browser state", () => {
  let browser: Browser
  let context: BrowserContext
  let page: Page

  beforeAll(async () => {
    browser = await chromium.launch()
  })
  afterAll(async () => {
    await browser?.close()
  })
  beforeEach(async () => {
    context = await browser.newContext()
    await context.route("**/*", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: "<!doctype html><title>Browser state test</title>",
      }),
    )
    page = await context.newPage()
    await page.goto(origin)
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    await context?.close()
  })

  const browserStore = (exposeWebStorageValues = false) =>
    playwrightStore({ page, origin, prefix, exposeWebStorageValues })

  for (const resource of ["localStorage", "sessionStorage", "cookies"] as const) {
    resourceConformanceSuite(
      "Chromium " + resource,
      {
        store: browserStore,
        resource,
        where: {},
        fixture: { name: "seam-first", value: "expected" },
        changed: { value: "different" },
        extra: { name: "seam-extra" },
        async insert({ name, value }) {
          if (resource === "cookies") {
            await context.addCookies([{ name: String(name), value: String(value), url: origin }])
          } else {
            await page[resource].setItem(String(name), String(value))
          }
        },
      },
      { describe, test },
    )
  }

  test("refuses untyped configuration that would weaken the namespace or redaction", () => {
    expect(() =>
      // @ts-expect-error JavaScript callers can omit a required prefix.
      playwrightStore({ page, origin }),
    ).toThrow(/prefix must be a nonempty/)
    expect(() =>
      // @ts-expect-error JavaScript callers can pass a truthy non-boolean.
      playwrightStore({ page, origin, prefix, exposeWebStorageValues: "false" }),
    ).toThrow(/exposeWebStorageValues must be a boolean/)
  })

  test("one sandbox refuses overlapping storage prefixes but allows disjoint namespaces", async () => {
    const manifest = defineManifest("empty", (m) => m.absent(state.localStorage, {}))
    const sameContext = await context.newPage()
    await sameContext.goto(origin)
    const nested = createSeam({
      stores: {
        browser: browserStore(),
        alias: playwrightStore({ page: sameContext, origin, prefix: "seam-nested-" }),
      },
    })
    await expect(nested.verify(manifest)).rejects.toThrow(/stores "browser" and "alias" overlap/)

    const separateContext = await browser.newContext()
    try {
      await separateContext.route("**/*", (route) =>
        route.fulfill({ body: "<title>Another context</title>" }),
      )
      const separate = await separateContext.newPage()
      await separate.goto(origin)
      const disjoint = createSeam({
        stores: {
          browser: browserStore(),
          otherPrefix: playwrightStore({ page, origin, prefix: "unrelated-" }),
          otherContext: playwrightStore({ page: separate, origin, prefix }),
        },
      })
      expect((await disjoint.verify(manifest)).passed).toBe(true)
    } finally {
      await separateContext.close()
    }
  })

  test("sets up and verifies all three resources without publishing their values", async () => {
    const seam = createSeam({ stores: { browser: browserStore() } })
    const fixture = defineManifest("browser fixture", (m) => {
      m.entry("cookie", state.cookies, {
        name: "seam-login",
        value: "cookie-secret",
        httpOnly: true,
        secure: true,
        sameSite: "Strict",
        expires: -1,
      })
      m.entry("local", state.localStorage, { name: "seam-setting", value: "local-secret" })
      m.entry("session", state.sessionStorage, { name: "seam-draft", value: "session-secret" })
    })
    const before = await seam.setup(fixture)
    expect(await page.localStorage.getItem("seam-setting")).toBe("local-secret")
    expect(await page.sessionStorage.getItem("seam-draft")).toBe("session-secret")
    expect(await page.evaluate(() => document.cookie)).toBe("")
    expect(await context.cookies(origin)).toEqual([
      expect.objectContaining({
        name: "seam-login",
        value: "cookie-secret",
        httpOnly: true,
        domain: "app.example.test",
        path: "/",
      }),
    ])
    const result = await seam.verify(fixture)
    expect(result.passed).toBe(true)
    for (const snapshot of [before, result.snapshot]) {
      for (const key of ["cookie", "local", "session"]) {
        expect(snapshot.entries[key]?.identity).toBe("bound")
        expect(snapshot.entries[key]?.fields).not.toHaveProperty("value")
      }
    }

    await page.localStorage.setItem("seam-setting", "different-secret")
    const changed = await seam.verify(fixture)
    expect(changed.snapshot.verdict).toBe("violated")
    expect(changed.failures).toEqual([
      expect.objectContaining({ path: "local", kind: "cell_mismatch" }),
    ])
    expect(JSON.stringify(changed)).not.toMatch(/local-secret|different-secret/)
  })

  test("separates tabs and origins and leaves unrelated keys and IndexedDB intact", async () => {
    const sibling = await context.newPage()
    await sibling.goto(origin)
    const other = await context.newPage()
    await other.goto(otherOrigin)
    await other.localStorage.setItem("seam-mode", "other origin")
    await sibling.sessionStorage.setItem("seam-mode", "other tab")
    await page.localStorage.setItem("framework-cache", "unrelated")
    await context.addCookies([{ name: "unrelated", value: "keep", url: origin }])
    await page.evaluate(
      () =>
        new Promise<void>((resolve, reject) => {
          const db = indexedDB.open("unrelated", 1)
          db.onupgradeneeded = () => db.result.createObjectStore("settings")
          db.onerror = () => reject(db.error)
          db.onsuccess = () => {
            const tx = db.result.transaction("settings", "readwrite")
            tx.objectStore("settings").put("keep", "theme")
            tx.onerror = () => reject(tx.error)
            tx.oncomplete = () => {
              db.result.close()
              resolve()
            }
          }
        }),
    )

    const seam = createSeam({ stores: { browser: browserStore(true) } })
    const manifest = defineManifest("scope", (m) => {
      m.entry("local", state.localStorage, { name: "seam-mode", value: "shared" })
      m.entry("session", state.sessionStorage, { name: "seam-mode", value: "this tab" })
      m.complete(state.localStorage, {})
      m.complete(state.sessionStorage, {})
    })
    await seam.setup(manifest)
    expect(await sibling.localStorage.getItem("seam-mode")).toBe("shared")
    expect(await sibling.sessionStorage.getItem("seam-mode")).toBe("other tab")
    expect(await other.localStorage.getItem("seam-mode")).toBe("other origin")
    expect(await page.localStorage.getItem("framework-cache")).toBe("unrelated")
    expect(await context.cookies(origin)).toEqual([
      expect.objectContaining({ name: "unrelated", value: "keep" }),
    ])
    expect(
      await page.evaluate(
        () =>
          new Promise((resolve, reject) => {
            const db = indexedDB.open("unrelated")
            db.onerror = () => reject(db.error)
            db.onsuccess = () => {
              const tx = db.result.transaction("settings", "readonly")
              const read = tx.objectStore("settings").get("theme")
              read.onsuccess = () => resolve(read.result)
              read.onerror = () => reject(read.error)
              tx.oncomplete = () => db.result.close()
            }
          }),
      ),
    ).toBe("keep")

    await page.localStorage.setItem("seam-extra", "extra")
    expect((await seam.verify(manifest)).failures).toEqual([
      expect.objectContaining({ kind: "unexpected" }),
    ])
  })

  test("detects a missing resource and a forbidden key in the chosen scope", async () => {
    const seam = createSeam({ stores: { browser: browserStore() } })
    const absent = defineManifest("absence", (m) =>
      m.absent(state.sessionStorage, { name: "seam-bare" }),
    )
    expect((await seam.verify(absent)).passed).toBe(true)
    await page.sessionStorage.setItem("seam-bare", "some value")
    expect((await seam.verify(absent)).snapshot.verdict).toBe("violated")

    const expected = defineManifest("exists", (m) =>
      m.entry("sample", state.sessionStorage, { name: "seam-bare" }),
    )
    expect((await seam.verify(expected)).passed).toBe(true)
    await page.sessionStorage.removeItem("seam-bare")
    expect((await seam.verify(expected)).snapshot.verdict).toBe("violated")
    const outside = defineManifest("unsupported key", (m) =>
      m.absent(state.sessionStorage, { name: "other-prefix" }),
    )
    await expect(seam.verify(outside)).rejects.toThrow(/configured key namespace/)
  })

  test("does not replace pre-existing Web Storage or expose state in a second context", async () => {
    const otherContext = await browser.newContext()
    try {
      const otherPage = await otherContext.newPage()
      await otherContext.route("**/*", (route) =>
        route.fulfill({ contentType: "text/html", body: "<!doctype html>" }),
      )
      await otherPage.goto(origin)
      await otherPage.localStorage.setItem("seam-key", "other context")
      await page.localStorage.setItem("seam-key", "original")
      const seam = createSeam({ stores: { browser: browserStore() } })
      const manifest = defineManifest("duplicate key", (m) =>
        m.entry("record", state.localStorage, {
          name: "seam-key",
          value: "replacement",
        }),
      )
      await expect(seam.setup(manifest)).rejects.toMatchObject({
        name: "SetupError",
        cause: { message: expect.stringMatching(/key already exists/) },
      })
      expect(await page.localStorage.getItem("seam-key")).toBe("original")
      expect(await otherPage.localStorage.getItem("seam-key")).toBe("other context")
    } finally {
      await otherContext.close()
    }
  })

  test("uses deliberate non-secret Web Storage values in references across stores", async () => {
    const db = memoryStore({
      customers: { key: ["id"] },
      receipts: { key: ["id"] },
    })
    const seam = createSeam({ stores: { browser: browserStore(true), db } })
    const models = defineStore("db", {
      customers: resourceType<{ id: string }>(),
      receipts: resourceType<{ id: string; customer: string }>(),
    })
    const manifest = defineManifest("references", (m) => {
      const customer = m.entry("customer", models.customers, { id: "user-42" })
      const stored = m.entry("stored", state.localStorage, {
        name: "seam-customer",
        value: expr.ref(customer, "id"),
      })
      m.entry("receipt", models.receipts, { id: "receipt", customer: expr.ref(stored, "value") })
    })
    await seam.setup(manifest)
    const result = await seam.verify(manifest)
    expect(result.snapshot.entries.stored?.fields.value?.value).toBe("user-42")
    expect(db.all("receipts")).toEqual([{ id: "receipt", customer: "user-42" }])
    expect(result.passed).toBe(true)
  })

  test("reads native browser storage when the application's main world wraps Storage", async () => {
    await page.localStorage.setItem("seam-key", "actual")
    await page.evaluate(() => {
      Storage.prototype.getItem = () => "mocked"
      Storage.prototype.key = () => null
    })
    const seam = createSeam({ stores: { browser: browserStore(true) } })
    const manifest = defineManifest("honest read", (m) =>
      m.entry("key", state.localStorage, {
        name: "seam-key",
        value: "actual",
      }),
    )
    expect((await seam.verify(manifest)).passed).toBe(true)
  })

  test("rejects a navigation during setup before writing the foreign origin", async () => {
    const seam = createSeam({ stores: { browser: browserStore() } })
    const manifest = defineManifest("navigating", (m) =>
      m.entry("key", state.localStorage, {
        name: "seam-key",
        value: "test",
      }),
    )
    const openSession = context.newCDPSession.bind(context)
    vi.spyOn(context, "newCDPSession").mockImplementationOnce(async (target) => {
      await page.goto(otherOrigin)
      return openSession(target)
    })
    await expect(seam.setup(manifest)).rejects.toMatchObject({
      name: "SetupError",
      cause: { message: expect.stringMatching(/write did not complete/) },
    })
    expect(await page.localStorage.getItem("seam-key")).toBeNull()
    await page.goto(origin)
    expect(await page.localStorage.getItem("seam-key")).toBeNull()
    await page.goto(otherOrigin)
    await expect(seam.verify(manifest)).rejects.toThrow(/page must be open at/)
  })

  test("keeps an existing secure cookie when the supplied page uses HTTP", async () => {
    await context.addCookies([{ name: "seam-token", value: "existing", url: origin }])
    const httpOrigin = origin.replace("https:", "http:")
    await page.goto(httpOrigin)
    const store = playwrightStore({ page, origin: httpOrigin, prefix })
    const seam = createSeam({ stores: { browser: store } })
    const manifest = defineManifest("duplicate cookie", (m) =>
      m.entry("sample", state.cookies, {
        name: "seam-token",
        value: "different",
      }),
    )
    await expect(seam.setup(manifest)).rejects.toMatchObject({
      name: "SetupError",
      cause: { message: expect.stringMatching(/cookie key already exists/) },
    })
    expect(await context.cookies(origin)).toEqual([
      expect.objectContaining({ value: "existing", secure: true }),
    ])
  })

  test("refuses a cookie fixture at capacity without evicting unrelated cookies", async () => {
    await context.addCookies(
      Array.from({ length: 180 }, (_, index) => ({
        name: "existing-" + index,
        value: "keep-" + index,
        url: origin,
      })),
    )
    const jar = async () => (await context.cookies()).sort((a, b) => a.name.localeCompare(b.name))
    const before = await jar()
    expect(before).toHaveLength(180)

    const seam = createSeam({ stores: { browser: browserStore() } })
    const manifest = defineManifest("at capacity", (m) =>
      m.entry("cookie", state.cookies, {
        name: "seam-new",
        value: "fixture",
      }),
    )
    await expect(seam.setup(manifest)).rejects.toMatchObject({
      name: "SetupError",
      cause: { message: expect.stringMatching(/cookie capacity/) },
    })
    expect(await jar()).toEqual(before)
  })

  test("serializes cookie fixtures at the capacity boundary across Seam instances", async () => {
    await context.addCookies(
      Array.from({ length: 179 }, (_, index) => ({
        name: "existing-" + index,
        value: "keep-" + index,
        url: origin,
      })),
    )
    const jar = async () => (await context.cookies()).sort((a, b) => a.name.localeCompare(b.name))
    const before = await jar()
    expect(before).toHaveLength(179)

    const attempt = (name: string) => {
      const seam = createSeam({ stores: { browser: browserStore() } })
      const manifest = defineManifest(name, (m) =>
        m.entry("cookie", state.cookies, { name, value: "fixture" }),
      )
      return seam.setup(manifest)
    }
    const results = await Promise.allSettled([attempt("seam-one"), attempt("seam-two")])
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1)
    const failures = results.filter((result) => result.status === "rejected")
    expect(failures).toHaveLength(1)
    expect(failures[0]?.reason).toMatchObject({
      name: "SetupError",
      cause: { message: expect.stringMatching(/cookie capacity/) },
    })

    const after = await jar()
    expect(after.filter((cookie) => cookie.name.startsWith("existing-"))).toEqual(before)
    expect(after.filter((cookie) => cookie.name.startsWith(prefix))).toHaveLength(1)
  })

  test("refuses ambiguous cookie namespaces rather than passing an absence", async () => {
    await context.addCookies([
      { name: "seam-token", value: "domain-cookie", domain: ".example.test", path: "/" },
    ])
    const seam = createSeam({ stores: { browser: browserStore() } })
    const absent = defineManifest("absence", (m) => m.absent(state.cookies, {}))
    await expect(seam.verify(absent)).rejects.toThrow(
      /namespace includes a domain or partitioned cookie/,
    )
  })

  test("refuses a partitioned cookie in the selected root namespace", async () => {
    await context.addCookies([
      {
        name: "seam-token",
        value: "partitioned",
        url: origin,
        partitionKey: "https://example.test",
      },
    ])
    expect(await context.cookies(origin)).toEqual([
      expect.objectContaining({ partitionKey: "https://example.test" }),
    ])
    const seam = createSeam({ stores: { browser: browserStore() } })
    const absent = defineManifest("absence", (m) => m.absent(state.cookies, {}))
    await expect(seam.verify(absent)).rejects.toThrow(
      /namespace includes a domain or partitioned cookie/,
    )
  })

  test("refuses a credentialless cookie whose opaque partition Playwright omits", async () => {
    await page.evaluate(() => {
      const frame = document.createElement("iframe")
      frame.setAttribute("credentialless", "")
      frame.src = "/credentialless"
      document.body.append(frame)
    })
    await page.frameLocator("iframe").locator("title").waitFor({ state: "attached" })
    const child = page.frame({ url: origin + "/credentialless" })
    expect(child).toBeDefined()
    expect(
      await child!.evaluate(() => {
        document.cookie = "seam-opaque=secret-example; Secure; SameSite=None; Partitioned; Path=/"
        return document.cookie
      }),
    ).toContain("seam-opaque=")
    expect(await page.evaluate(() => document.cookie)).not.toContain("seam-opaque=")

    const seam = createSeam({ stores: { browser: browserStore() } })
    const manifest = defineManifest("opaque cookie", (m) =>
      m.entry("cookie", state.cookies, {
        name: "seam-opaque",
        value: "secret-example",
      }),
    )
    await expect(seam.verify(manifest)).rejects.toThrow(
      /namespace includes a domain or partitioned cookie/,
    )
    const setup = defineManifest("fixture", (m) =>
      m.entry("cookie", state.cookies, {
        name: "seam-fresh",
        value: "fixture",
      }),
    )
    await expect(seam.setup(setup)).rejects.toMatchObject({
      name: "SetupError",
      cause: {
        message: expect.stringMatching(/namespace includes a domain or partitioned cookie/),
      },
    })
    expect(await context.cookies(origin)).not.toContainEqual(
      expect.objectContaining({ name: "seam-fresh" }),
    )
  })

  test("preserves omitted SameSite and confines cookie evidence to the root path and context", async () => {
    const second = await browser.newContext()
    try {
      await second.route("**/*", (route) =>
        route.fulfill({ contentType: "text/html", body: "<!doctype html>" }),
      )
      const other = await second.newPage()
      await other.goto(origin)
      await context.addCookies([
        { name: "seam-cookie", value: "first", url: origin },
        {
          name: "seam-cookie",
          value: "alternate-path",
          url: origin + "/other/page",
          sameSite: "Lax",
        },
      ])
      await second.addCookies([
        { name: "seam-cookie", value: "second", url: origin, sameSite: "Lax" },
      ])

      const seam = createSeam({ stores: { browser: browserStore() } })
      const omitted = defineManifest("omitted SameSite", (m) =>
        m.entry("root", state.cookies, {
          name: "seam-cookie",
          value: "first",
          sameSite: null,
        }),
      )
      const explicit = defineManifest("Lax SameSite", (m) =>
        m.entry("root", state.cookies, {
          name: "seam-cookie",
          value: "first",
          sameSite: "Lax",
        }),
      )
      expect((await seam.verify(explicit)).snapshot.verdict).toBe("violated")
      const result = await seam.verify(omitted)
      expect(result.passed).toBe(true)
      expect(result.snapshot.entries.root?.fields.sameSite?.value).toBeNull()

      const otherSeam = createSeam({
        stores: { browser: playwrightStore({ page: other, origin, prefix }) },
      })
      const explicitOther = defineManifest("other context", (m) =>
        m.entry("root", state.cookies, {
          name: "seam-cookie",
          value: "second",
          sameSite: "Lax",
        }),
      )
      expect((await otherSeam.verify(explicitOther)).passed).toBe(true)
    } finally {
      await second.close()
    }
  })

  test("checks explicitly omitted SameSite after adding a fixture cookie", async () => {
    const seam = createSeam({ stores: { browser: browserStore() } })
    const manifest = defineManifest("session cookie", (m) =>
      m.entry("root", state.cookies, {
        name: "seam-cookie",
        value: "fixture",
        sameSite: null,
      }),
    )
    const fixture = await seam.setup(manifest)
    expect(fixture.entries.root?.fields.sameSite?.value).toBeNull()
    expect((await seam.verify(manifest)).passed).toBe(true)
  })

  test("a cookie read failure is redacted and cannot establish absence", async () => {
    const seam = createSeam({ stores: { browser: browserStore() } })
    const manifest = defineManifest("absence", (m) => m.absent(state.cookies, {}))
    vi.spyOn(context, "newCDPSession").mockRejectedValueOnce(
      new Error("cookie-value-from-protocol"),
    )
    const error: unknown = await seam.verify(manifest).catch((error: unknown) => error)
    expect(error).toBeInstanceOf(Error)
    expect(String(error)).toMatch(/could not read cookies/)
    expect(error).not.toHaveProperty("cause")
    expect(String(error)).not.toContain("cookie-value-from-protocol")
  })

  test("does not pass on a closed browser page or an unsupported IndexedDB resource", async () => {
    const seam = createSeam({ stores: { browser: browserStore() } })
    const inferredDb = resource("browser", "indexedDB")
    const missing = defineManifest("unsupported", (m) => m.absent(inferredDb, {}))
    await expect(seam.verify(missing)).rejects.toThrow(/no resource type "indexedDB"/)
    await page.close()
    const manifest = defineManifest("closed", (m) => m.absent(state.localStorage, {}))
    await expect(seam.verify(manifest)).rejects.toThrow(/page must be open at/)
  })

  test("requires the sandbox to allow a browser target without a test name", async () => {
    const endpoint = "https://browser.example.org"
    await page.goto(endpoint)
    const store = playwrightStore({ page, origin: endpoint, prefix })
    const manifest = defineManifest("target guard", (m) =>
      m.entry("key", state.localStorage, {
        name: "seam-key",
        value: "fixture",
      }),
    )
    const refused = createSeam({ stores: { browser: store } })
    await expect(refused.setup(manifest)).rejects.toThrow(/targets do not allow/)
    expect(await page.localStorage.getItem("seam-key")).toBeNull()
    const allowed = createSeam({
      stores: { browser: store },
      targets: [{ system: "playwright", endpoint }],
    })
    expect((await allowed.setup(manifest)).verdict).toBe("satisfied")
  })
})
