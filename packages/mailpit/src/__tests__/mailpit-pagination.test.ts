import { afterEach, describe, expect, test, vi } from "vitest"
import { Instant, createSeam, defineManifest, defineStore } from "@withseam/core"
import { mailpitSchema, mailpitStore } from "../index.js"

const url = "http://127.0.0.1:8025"
const inbox = defineStore("mail", mailpitSchema)
const noForbiddenMail = defineManifest("noForbiddenMail", (m) =>
  m.absent(inbox.messages, { subject: "Forbidden" }),
)
const window = {
  start: Instant.parse("2026-01-01T00:00:00Z"),
  end: Instant.parse("2026-01-01T00:00:02Z"),
}
const summary = (id: string) => ({ ID: id, Created: "2026-01-01T00:00:01Z" })
const page = (start: number, total: number, ...ids: string[]) => ({
  start,
  total,
  messages_count: total,
  messages: ids.map(summary),
})

function mailbox(
  list: (start: number) => unknown,
  pageSize = 3,
  detail: Record<string, unknown> = {},
) {
  const mail = mailpitStore({ url, pageSize })
  const target = new URL(url).host
  const seam = createSeam({ stores: { mail }, targets: [{ system: "mailpit", endpoint: target }] })
  vi.stubGlobal("fetch", async (input: string) => {
    const query = new URL(input)
    if (query.pathname === "/api/v1/messages") {
      return Response.json(list(Number(query.searchParams.get("start"))))
    }
    const id = query.pathname.split("/").at(-1)!
    return Response.json({
      ID: id,
      MessageID: `${id}@example.test`,
      From: { Address: "app@example.test" },
      To: [],
      Cc: [],
      Subject: id === "forbidden" ? "Forbidden" : "Welcome",
      Text: "Hello",
      HTML: "",
      ...detail,
    })
  })
  return seam
}

afterEach(() => vi.unstubAllGlobals())

describe("Mailpit pagination evidence", () => {
  test("a short page advances by the records returned, preserving a later forbidden mail", async () => {
    const requested: number[] = []
    const ids = ["welcome", "forbidden", "other"]
    const seam = mailbox((start) => {
      requested.push(start)
      return page(start, ids.length, ...ids.slice(start, start + 1))
    })
    const result = await seam.verify(noForbiddenMail, { window })
    expect(result.passed).toBe(false)
    expect(result.failures.map((failure) => failure.kind)).toEqual(["unexpected"])
    expect(requested).toEqual([0, 1, 2])
  })

  test("an empty page is evidence only when the count is zero", async () => {
    const empty = mailbox((start) => page(start, 0))
    expect((await empty.verify(noForbiddenMail, { window })).passed).toBe(true)
    const truncated = mailbox((start) => (start === 0 ? page(start, 2, "welcome") : page(start, 2)))
    await expect(truncated.verify(noForbiddenMail, { window })).rejects.toThrow(/empty page/)
  })

  test("duplicate IDs cannot stand in for unseen messages", async () => {
    const seam = mailbox((start) => page(start, 2, "welcome"), 1)
    await expect(seam.verify(noForbiddenMail, { window })).rejects.toThrow(/duplicate message ID/)
  })

  test("a changing count between pages is refused", async () => {
    const seam = mailbox((start) => (start === 0 ? page(start, 2, "welcome") : page(start, 1)), 1)
    await expect(seam.verify(noForbiddenMail, { window })).rejects.toThrow(/message count changed/)
  })

  test.each([
    { Subject: undefined },
    { Subject: 17 },
    { ID: "different-message", Subject: "Welcome" },
    { To: [{ Address: undefined }], Subject: "Welcome" },
  ])("malformed message detail is not evidence for absence", async (detail) => {
    const seam = mailbox(() => page(0, 1, "forbidden"), 1, detail)
    await expect(seam.verify(noForbiddenMail, { window })).rejects.toThrow(
      /incomplete message detail/,
    )
  })

  test.each([
    ["an incorrect offset", { ...page(0, 0), start: 1 }],
    ["an invalid count", { ...page(0, 0), messages_count: -1 }],
    ["an inconsistent mailbox total", { ...page(0, 0), total: 1 }],
    ["too many items for the count", page(0, 0, "welcome")],
    ["a missing message ID", { ...page(0, 1), messages: [{ Created: summary("unused").Created }] }],
  ])("%s cannot be used as evidence", async (_name, listing) => {
    const seam = mailbox(() => listing)
    await expect(seam.verify(noForbiddenMail, { window })).rejects.toThrow(/Mail[Pp]it.*list/i)
  })

  test.each([0, -1, 1.5, Infinity])("refuses an invalid page size (%s)", (pageSize) => {
    expect(() => mailpitStore({ url, pageSize })).toThrow(/pageSize must be/)
  })
})
