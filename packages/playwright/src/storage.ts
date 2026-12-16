import type { CDPSession, Page } from "playwright"

export type StorageKind = "localStorage" | "sessionStorage"

type StorageAction =
  | { readonly kind: "list"; readonly exposeValue: boolean }
  | { readonly kind: "create"; readonly name: string; readonly value: string }
  | { readonly kind: "check"; readonly name: string; readonly value: string }

type StorageResult =
  | { readonly kind: "rows"; readonly rows: readonly { name: string; value?: string }[] }
  | { readonly kind: "checked"; readonly matches: boolean }
  | { readonly kind: "created" | "wrong-origin" | "occupied" | "changed" }

interface StorageRequest {
  readonly origin: string
  readonly prefix: string
  readonly storage: StorageKind
  readonly action: StorageAction
}

// This function runs in an isolated browser world. Checking the origin and
// touching storage happen in one synchronous evaluation in the same document.
function storageAction({ origin, prefix, storage, action }: StorageRequest): StorageResult {
  if (window.location.origin !== origin) return { kind: "wrong-origin" }
  const area = window[storage]
  if (action.kind === "check") {
    return { kind: "checked", matches: area.getItem(action.name) === action.value }
  }
  if (action.kind === "create") {
    if (area.getItem(action.name) !== null) return { kind: "occupied" }
    area.setItem(action.name, action.value)
    return { kind: area.getItem(action.name) === action.value ? "created" : "changed" }
  }

  const rows: { name: string; value?: string }[] = []
  const names = new Set<string>()
  const count = area.length
  for (let index = 0; index < count; index++) {
    const name = area.key(index)
    if (name === null || names.has(name)) return { kind: "changed" }
    names.add(name)
    if (!name.startsWith(prefix)) continue
    if (action.exposeValue) {
      const value = area.getItem(name)
      if (value === null) return { kind: "changed" }
      rows.push({ name, value })
    } else {
      rows.push({ name })
    }
  }
  return area.length === count ? { kind: "rows", rows } : { kind: "changed" }
}

async function inChromiumSession<T>(
  page: Page,
  failure: string,
  run: (session: CDPSession) => Promise<T>,
): Promise<T> {
  let session: CDPSession | undefined
  try {
    session = await page.context().newCDPSession(page)
    return await run(session)
  } catch {
    // Browser errors can contain secret protocol parameters or response data.
    throw new Error(failure)
  } finally {
    await session?.detach().catch(() => {})
  }
}

interface ChromiumCookie {
  readonly name: string
  readonly value: string
  readonly domain: string
  readonly path: string
  readonly expires: number
  readonly httpOnly: boolean
  readonly secure: boolean
  readonly sameSite?: "Strict" | "Lax" | "None"
  readonly partitionKey?: unknown
  readonly partitionKeyOpaque?: boolean
}

export function chromiumCookies(page: Page, origin: string): Promise<readonly ChromiumCookie[]> {
  return inChromiumSession(
    page,
    `[@withseam/playwright] could not read cookies for ${origin}`,
    async (session) => {
      // Playwright's cookie projection drops opaque partitions and turns an
      // omitted SameSite into Lax. Use the underlying page context's evidence.
      return (await session.send("Storage.getCookies")).cookies
    },
  )
}

export function chromiumStorage(page: Page, request: StorageRequest): Promise<StorageResult> {
  return inChromiumSession(
    page,
    `[@withseam/playwright] could not access ${request.storage} for ${request.origin}`,
    async (session) => {
      const { frameTree } = await session.send("Page.getFrameTree")
      const { executionContextId } = await session.send("Page.createIsolatedWorld", {
        frameId: frameTree.frame.id,
        worldName: "seam-web-storage",
      })
      const { result, exceptionDetails } = await session.send("Runtime.callFunctionOn", {
        executionContextId,
        functionDeclaration: storageAction.toString(),
        arguments: [{ value: request }],
        returnByValue: true,
      })
      if (exceptionDetails || !result.value) throw new Error("Chromium did not return Web Storage")
      return result.value as StorageResult
    },
  )
}
