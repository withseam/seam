/**
 * A full MailPit mailbox may have pruned old messages, so a read is refused
 * instead of trusted: otherwise an absence could pass on a pruned message.
 */

import { beforeEach, describe, expect, test } from "vitest"
import { mailpitStore } from "../index.js"

import { resetInbox } from "./reset-inbox.js"

const url = process.env.SEAM_TEST_MAILPIT_URL
if (!url && process.env.SEAM_REQUIRE_INTEGRATION === "1") {
  throw new Error("[@withseam/mailpit] SEAM_TEST_MAILPIT_URL is required")
}

describe.skipIf(!url)("MailPit capacity", () => {
  const send = (subject: string) =>
    fetch(`${url}/api/v1/send`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        From: { Email: "a@example.test" },
        To: [{ Email: "b@example.test" }],
        Subject: subject,
        Text: "x",
      }),
    })
  beforeEach(async () => {
    await resetInbox(url!)
  })

  test("a mailbox at its capacity is refused; below it, it is read", async () => {
    const mail = mailpitStore({ url: url!, maxMessages: 3 })
    await send("one")
    await send("two")
    expect(await mail.discover("messages", [{}])).toHaveLength(2)
    await send("three")
    await expect(mail.discover("messages", [{}])).rejects.toThrow(/may have been pruned/)
  })

  test("maxMessages 0 means unlimited, as MailPit's --max 0", async () => {
    await send("one")
    expect(
      await mailpitStore({ url: url!, maxMessages: 0 }).discover("messages", [{}]),
    ).toHaveLength(1)
  })

  test("an invalid capacity is refused", () => {
    expect(() => mailpitStore({ url: url!, maxMessages: -1 })).toThrow(/maxMessages must be/)
    expect(() => mailpitStore({ url: url!, maxMessages: 1.5 })).toThrow(/maxMessages must be/)
  })
})
