import { expect, test, vi } from "vitest"
import {
  VerificationError,
  createSeam,
  defineManifest,
  expr,
  memoryStore,
  resource,
} from "../index.js"

const drafts = resource("db", "drafts")

test("assert checks the manifest once and returns a snapshot usable in a later assertion", async () => {
  const store = memoryStore({ drafts: { key: ["id"] } })
  const discover = vi.fn(store.discover)
  const seam = createSeam({ stores: { db: { ...store, discover } } })
  const draft = defineManifest("draft", (m) => ({
    order: m.entry("order", drafts, { id: 1, status: "draft" }),
  }))
  const submitted = draft.extend("submitted", (m) =>
    m.update(draft.handles.order, { status: "submitted" }),
  )
  const approved = submitted.extend("approved", (m) =>
    m.update(draft.handles.order, { status: "approved" }),
  )
  const fixture = await seam.setup(draft)
  discover.mockClear()

  store.update("drafts", { id: 1 }, { status: "submitted" })
  const before = await seam.assert(submitted, { before: fixture })
  expect(before.verdict).toBe("satisfied")
  expect(before.entries.order?.fields.status?.value).toBe("submitted")
  expect(discover).toHaveBeenCalledTimes(1)

  store.update("drafts", { id: 1 }, { status: "approved" })
  expect((await seam.assert(approved, { before })).manifest).toBe("approved")
})

test("assert throws structured diagnostics without printing stored or expected values", async () => {
  const store = memoryStore({ drafts: { key: ["id"] } })
  const seam = createSeam({ stores: { db: store } })
  store.insert("drafts", {
    id: 1,
    code: "actual-token",
    domain: "custom-secret",
    payload: { "unexpected-token-as-key": 1 },
  })
  const draft = defineManifest("submitted draft", (m) =>
    m.entry("user: form", drafts, {
      id: 1,
      code: "expected-token",
      domain: expr.rule({
        id: "public rule name",
        valueType: "string",
        sample: () => "public",
        member: (value) =>
          value === "public" ? { ok: true } : { ok: false, reason: String(value) },
      }),
      payload: expr.object({}),
    }),
  )
  const error = await seam.assert(draft).catch((e: unknown) => e)
  expect(error).toBeInstanceOf(VerificationError)
  expect(error).toMatchObject({
    name: "VerificationError",
    manifest: "submitted draft",
    verdict: "violated",
    failures: [
      { path: "user: form.code", kind: "cell_mismatch" },
      { path: "user: form.domain", kind: "cell_mismatch" },
      { path: "user: form.payload", kind: "cell_mismatch" },
    ],
  })
  expect(String(error)).toContain("user: form.code")
  expect(String(error)).toContain("submitted draft")
  expect(String(error) + JSON.stringify(error)).not.toMatch(
    /actual-token|expected-token|custom-secret|unexpected-token-as-key/,
  )

  const diagnostic = await seam.verify(draft)
  expect(diagnostic.passed).toBe(false)
  expect(diagnostic.failures[0]?.message).toContain("actual-token")
})

test("assert does not turn adapter and configuration errors into verification failures", async () => {
  const store = memoryStore({ drafts: { key: ["id"] } })
  const adapterFailure = new Error("test store is unavailable")
  const seam = createSeam({
    stores: {
      db: {
        ...store,
        discover: async () => {
          throw adapterFailure
        },
      },
    },
  })
  const manifest = defineManifest("draft", (m) => m.entry("order", drafts, { id: 1 }))
  await expect(seam.assert(manifest)).rejects.toBe(adapterFailure)

  const invalid = defineManifest("bad store", (m) =>
    m.entry("order", resource("missing", "drafts"), { id: 1 }),
  )
  const configurationError = await seam.assert(invalid).catch((e: unknown) => e)
  expect(configurationError).toBeInstanceOf(Error)
  expect(configurationError).not.toBeInstanceOf(VerificationError)
  expect(String(configurationError)).toContain('unknown store "missing"')
})
