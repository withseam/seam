import type { BrowserContext, Page } from "playwright"
import {
  resourceType,
  type Filter,
  type ResourceSpec,
  type SeamValue,
  type StoreAdapter,
  type StoreRecord,
} from "seam-core"
import { chromiumCookies, chromiumStorage, type StorageKind } from "./storage.js"

export interface PlaywrightStoreOptions {
  /** A Chromium page already open at the configured origin. Its context owns the cookies. */
  readonly page: Page
  /** An exact HTTP(S) origin, for example http://127.0.0.1:3000. */
  readonly origin: string
  /** Every cookie name and Web Storage key within the contract starts with this prefix. */
  readonly prefix: string
  /** Expose Web Storage values in observations and references for this non-secret namespace. */
  readonly exposeWebStorageValues?: boolean
}

interface StorageEntry {
  readonly name: string
  readonly value: string
}

interface CookieEntry extends StorageEntry {
  readonly httpOnly: boolean
  readonly secure: boolean
  /** The explicit attribute, or null when omitted. */
  readonly sameSite: "Strict" | "Lax" | "None" | null
  /** Unix seconds, or -1 for a session cookie. */
  readonly expires: number
}

export const playwrightSchema = {
  cookies: resourceType<CookieEntry>(),
  localStorage: resourceType<StorageEntry>(),
  sessionStorage: resourceType<StorageEntry>(),
}

const storageFields = {
  name: { type: "string", nullable: false },
  value: { type: "string", nullable: false },
} as const

type Resource = StorageKind | "cookies"
type Cookie = Awaited<ReturnType<typeof chromiumCookies>>[number]

function resourceName(resource: string): Resource {
  if (resource === "cookies" || resource === "localStorage" || resource === "sessionStorage")
    return resource
  throw new Error(`[seam-playwright] unsupported resource type "${resource}"`)
}

const cookieName = /^[!#$%&'*+.^_\x60|~0-9A-Za-z-]+$/
const cookieValue = /^[\x21\x23-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]*$/
// Chromium's per-domain limit. Count the whole context so parent domains and
// other paths always count toward the reservation, regardless of the PSL.
const cookieCapacity = 180
const cookieWrites = new WeakMap<BrowserContext, Promise<void>>()

function serializeCookieWrite(context: BrowserContext, write: () => Promise<StoreRecord>) {
  const pending = cookieWrites.get(context) ?? Promise.resolve()
  const result = pending.then(write)
  cookieWrites.set(
    context,
    result.then(
      () => {},
      () => {},
    ),
  )
  return result
}

function storageOrigin(input: string): URL {
  if (typeof input !== "string") throw new Error("[seam-playwright] supply an HTTP(S) origin")
  let parsed: URL
  try {
    parsed = new URL(input)
  } catch {
    throw new Error("[seam-playwright] supply an HTTP(S) origin")
  }
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    parsed.username ||
    parsed.password ||
    parsed.pathname !== "/" ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error("[seam-playwright] supply an HTTP(S) origin without a path or credentials")
  }
  return parsed
}

function cookieFlag(value: SeamValue | undefined, field: string): boolean | undefined {
  if (value !== undefined && typeof value !== "boolean") {
    throw new Error(`[seam-playwright] cookies.${field} must be a boolean`)
  }
  return value
}

const cookieRecord = ({ name, httpOnly, secure, sameSite, expires }: Cookie): StoreRecord => ({
  name,
  httpOnly,
  secure,
  sameSite: sameSite ?? null,
  expires,
})

export function playwrightStore({
  page,
  origin: input,
  prefix,
  exposeWebStorageValues = false,
}: PlaywrightStoreOptions): StoreAdapter {
  const scope = storageOrigin(input)
  const origin = scope.origin
  if (typeof prefix !== "string" || !cookieName.test(prefix)) {
    throw new Error("[seam-playwright] prefix must be a nonempty cookie-name prefix")
  }
  if (typeof exposeWebStorageValues !== "boolean") {
    throw new Error("[seam-playwright] exposeWebStorageValues must be a boolean")
  }
  const context = page.context()
  const storageSpec: ResourceSpec = {
    key: ["name"],
    capabilities: { setup: true, discover: "all" },
    fields: storageFields,
    ...(exposeWebStorageValues ? {} : { secrets: ["value"] }),
  }
  const resources: StoreAdapter["resources"] = {
    cookies: {
      ...storageSpec,
      secrets: ["value"],
      fields: {
        ...storageFields,
        httpOnly: { type: "boolean", nullable: false },
        secure: { type: "boolean", nullable: false },
        sameSite: { type: "string", nullable: true },
        expires: { type: "number", nullable: false },
      },
    },
    localStorage: storageSpec,
    sessionStorage: storageSpec,
  }

  const assertPage = () => {
    if (page.isClosed() || new URL(page.url()).origin !== origin) {
      throw new Error(`[seam-playwright] the Chromium page must be open at ${origin}`)
    }
    if (context.browser()?.browserType().name() !== "chromium") {
      throw new Error("[seam-playwright] a Chromium browser context is required")
    }
  }
  const nameInScope = (name: SeamValue | undefined, resource: Resource) => {
    if (
      typeof name !== "string" ||
      !name.startsWith(prefix) ||
      (resource === "cookies" && !cookieName.test(name))
    ) {
      throw new Error(`[seam-playwright] ${resource}.name must be in the configured key namespace`)
    }
    return name
  }

  const allCookies = async () => {
    const jar = await chromiumCookies(page, origin)
    assertPage()
    return jar
  }
  const scopedCookies = (jar: readonly Cookie[]) => {
    // Root cookies apply to an exact host or a parent domain. Secure cookies
    // still occupy that identity when the page itself is using HTTP.
    const host = scope.hostname
    const matches = jar.filter(
      ({ name, path, domain }) =>
        path === "/" &&
        name.startsWith(prefix) &&
        (domain === host || (domain.startsWith(".") && ("." + host).endsWith(domain))),
    )
    const names = new Set<string>()
    for (const cookie of matches) {
      if (
        cookie.domain !== scope.hostname ||
        cookie.partitionKey !== undefined ||
        Object.hasOwn(cookie, "partitionKeyOpaque")
      ) {
        throw new Error(
          "[seam-playwright] the cookie namespace includes a domain or partitioned cookie",
        )
      }
      if (names.has(cookie.name))
        throw new Error("[seam-playwright] duplicate cookie identity in the configured namespace")
      names.add(cookie.name)
    }
    return matches
  }
  const cookies = async () => scopedCookies(await allCookies())

  const createCookie = async (name: string, value: string, fields: StoreRecord) => {
    if (!cookieValue.test(value))
      throw new Error("[seam-playwright] cookies.value must be an RFC 6265 cookie value")
    const httpOnly = cookieFlag(fields.httpOnly, "httpOnly")
    const secure = cookieFlag(fields.secure, "secure") ?? scope.protocol === "https:"
    const { sameSite, expires } = fields
    if (
      sameSite !== undefined &&
      sameSite !== null &&
      sameSite !== "Strict" &&
      sameSite !== "Lax" &&
      sameSite !== "None"
    ) {
      throw new Error("[seam-playwright] cookies.sameSite must be Strict, Lax, None or null")
    }
    if (sameSite === "None" && !secure)
      throw new Error("[seam-playwright] SameSite=None requires a secure cookie")
    if (
      expires !== undefined &&
      expires !== -1 &&
      (typeof expires !== "number" ||
        !Number.isSafeInteger(expires) ||
        expires <= Date.now() / 1000 ||
        expires > Date.now() / 1000 + 400 * 24 * 60 * 60)
    ) {
      throw new Error(
        "[seam-playwright] cookies.expires must be -1 or a future Unix timestamp within 400 days",
      )
    }
    const jar = await allCookies()
    if (scopedCookies(jar).some((cookie) => cookie.name === name)) {
      throw new Error("[seam-playwright] the cookie key already exists")
    }
    if (jar.length >= cookieCapacity) {
      throw new Error(
        `[seam-playwright] the context is at the safe cookie capacity (${cookieCapacity}); use a fresh context`,
      )
    }
    try {
      await context.addCookies([
        {
          name,
          value,
          domain: scope.hostname,
          path: "/",
          secure,
          httpOnly,
          sameSite: sameSite ?? undefined,
          expires,
        },
      ])
    } catch {
      // Do not propagate a browser error that may include cookie values.
      throw new Error("[seam-playwright] Chromium refused the cookie write")
    }
    const stored = (await cookies()).find((cookie) => cookie.name === name)
    if (!stored || stored.value !== value)
      throw new Error("[seam-playwright] the cookie value did not round-trip")
    return cookieRecord(stored)
  }

  return {
    resources,
    async target() {
      assertPage()
      return { kind: "external", system: "playwright", endpoint: origin, names: [scope.hostname] }
    },
    async materialize(type, fields) {
      assertPage()
      const resource = resourceName(type)
      const name = nameInScope(fields.name, resource)
      const value = fields.value
      if (typeof value !== "string")
        throw new Error(`[seam-playwright] ${resource}.value must be a string`)
      if (resource === "cookies")
        return serializeCookieWrite(context, async () => {
          assertPage()
          return createCookie(name, value, fields)
        })
      const result = await chromiumStorage(page, {
        origin,
        prefix,
        storage: resource,
        action: { kind: "create", name, value },
      })
      if (result.kind === "occupied")
        throw new Error(`[seam-playwright] the ${resource} key already exists`)
      if (result.kind !== "created")
        throw new Error(`[seam-playwright] ${resource} write did not complete at ${origin}`)
      return exposeWebStorageValues ? { name, value } : { name }
    },
    async discover(type, filters: readonly Filter[]) {
      assertPage()
      const resource = resourceName(type)
      for (const filter of filters)
        if (Object.hasOwn(filter, "name")) nameInScope(filter.name, resource)
      if (resource === "cookies") return (await cookies()).map(cookieRecord)
      const result = await chromiumStorage(page, {
        origin,
        prefix,
        storage: resource,
        action: { kind: "list", exposeValue: exposeWebStorageValues },
      })
      if (result.kind !== "rows")
        throw new Error(`[seam-playwright] ${resource} could not be observed at ${origin}`)
      return result.rows.map(({ name, value }): StoreRecord => {
        if (!exposeWebStorageValues) return { name }
        if (value === undefined)
          throw new Error(`[seam-playwright] ${resource} did not return a key's value`)
        return { name, value }
      })
    },
    async checkSecret(type, location, field, value) {
      assertPage()
      const resource = resourceName(type)
      if (
        field !== "value" ||
        typeof value !== "string" ||
        (resource !== "cookies" && exposeWebStorageValues)
      ) {
        throw new Error("[seam-playwright] unsupported browser secret check")
      }
      const name = nameInScope(location.name, resource)
      if (resource === "cookies")
        return (await cookies()).find((cookie) => cookie.name === name)?.value === value
      const result = await chromiumStorage(page, {
        origin,
        prefix,
        storage: resource,
        action: { kind: "check", name, value },
      })
      if (result.kind !== "checked")
        throw new Error(`[seam-playwright] ${resource} secret could not be checked at ${origin}`)
      return result.matches
    },
  }
}
