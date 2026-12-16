import { beforeEach, describe, expect, test } from "vitest"
import {
  Instant,
  createSeam,
  defineManifest,
  defineStore,
  expr,
  memoryStore,
  resourceType,
  rule,
  testTargets,
  type Seam,
} from "@withseam/core"
import { resourceConformanceSuite } from "@withseam/core/testkit"
import { mailpitSchema, mailpitStore } from "../index.js"

import { resetInbox } from "./reset-inbox.js"

const url = process.env.SEAM_TEST_MAILPIT_URL
if (!url && process.env.SEAM_REQUIRE_INTEGRATION === "1") {
  throw new Error("[test] MailPit (SEAM_TEST_MAILPIT_URL) is required but not configured")
}

const app = defineStore("db", { users: resourceType<{ id: number; email: string }, "id">() })
const inbox = defineStore("mail", mailpitSchema)

const now = () => Instant.fromEpochMilliseconds(Date.now())
const pause = () => new Promise((resolve) => setTimeout(resolve, 5))

describe.skipIf(!url)("MailPit adapter", () => {
  // Built in a hook: a skipped suite's body still runs, and has no URL.
  let mail: ReturnType<typeof mailpitStore>
  let db: ReturnType<typeof memoryStore>
  let seam: Seam
  /** The application under test sends a mail. */
  const send = (to: string, subject: string, text = "Hello") =>
    fetch(`${url}/api/v1/send`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        From: { Email: "app@example.test" },
        To: [{ Email: to }],
        Subject: subject,
        Text: text,
      }),
    })

  // A mailbox has no name, so the connection guard needs this one named (ADR 0017).
  const targets = [testTargets, { system: "mailpit", endpoint: new URL(url ?? "http://-").host }]

  beforeEach(async () => {
    mail = mailpitStore({ url: url! })
    await resetInbox(url!)
    db = memoryStore({ users: { key: ["id"], generated: ["id"] } })
    seam = createSeam({ stores: { db, mail }, targets })
  })

  const recipient = "conformance@example.test"
  resourceConformanceSuite(
    "Mailpit messages",
    {
      store: () => mail,
      resource: "messages",
      targets,
      where: { to: [recipient] },
      fixture: {
        from: "app@example.test",
        to: [recipient],
        subject: "Expected",
        text: "Hello",
      },
      changed: { text: "Changed" },
      extra: { subject: "Extra" },
      async insert(values) {
        const result = await send(recipient, String(values.subject), String(values.text))
        expect(result.ok).toBe(true)
      },
    },
    { describe, test },
  )

  const signedUp = defineManifest("signedUp", (s) => {
    const user = s.entry("user", app.users, { id: expr.generated(), email: "new@example.test" })
    return { user }
  })
  const { user } = signedUp.handles
  const welcomed = signedUp.extend("welcomed", (s) => {
    s.entry("welcome", inbox.messages, {
      id: expr.generated(),
      from: "app@example.test",
      to: expr.array([expr.ref(user, "email")]),
      subject: "Welcome",
      text: rule.matches(/Hello/, { sample: "Hello" }),
    })
    s.complete(inbox.messages, { to: expr.array([expr.ref(user, "email")]) })
  })

  // The same contract with a literal body, which setup can send as a fixture.
  const seeded = signedUp.extend("seeded", (s) => {
    s.entry("welcome", inbox.messages, {
      id: expr.generated(),
      from: "app@example.test",
      to: expr.array([expr.ref(user, "email")]),
      subject: "Welcome",
      text: "Hello",
    })
  })

  test("a mail the application sends during the run verifies, across stores", async () => {
    const fixture = await seam.setup(signedUp)
    const start = now()
    await send("new@example.test", "Welcome", "Hello and welcome")
    await pause()
    const result = await seam.verify(welcomed, {
      before: fixture,
      window: { start, end: now() },
    })
    expect(result.failures).toEqual([])
    expect(typeof result.snapshot.entries.welcome!.fields.messageId!.value).toBe("string")
  })

  test("a mail setup sent never satisfies the application's mail", async () => {
    const start = now()
    const fixture = await seam.setup(seeded) // setup sends a real welcome mail
    const again = seeded.extend("again", (s) =>
      s.entry("second", inbox.messages, {
        id: expr.generated(),
        from: "app@example.test",
        to: expr.array([expr.ref(user, "email")]),
        subject: "Welcome",
      }),
    )
    await pause()
    const result = await seam.verify(again, {
      before: fixture,
      window: { start, end: now() },
    })
    expect(result.passed).toBe(false)
    expect(result.failures.map((f) => f.path)).toContain("second")
  })

  test("refuses two registrations of the same inbox before either can seed mail", async () => {
    const alias = defineStore("alias", mailpitSchema)
    const shared = createSeam({
      stores: { db, mail, alias: mailpitStore({ url: `${url}/` }) },
      targets,
    })
    const expectedFromApp = defineManifest("a mail the app must send", (m) =>
      m.entry("welcome", alias.messages, { subject: "Welcome" }),
    )
    const start = now()
    await expect(shared.setup(seeded)).rejects.toThrow(/stores "mail" and "alias" overlap/)
    await expect(shared.verify(expectedFromApp, { window: { start, end: now() } })).rejects.toThrow(
      /stores "mail" and "alias" overlap/,
    )
    expect(await mail.discover("messages", [{}])).toEqual([])
  })

  test("a mail sent before the window is not evidence", async () => {
    const fixture = await seam.setup(signedUp)
    await send("new@example.test", "Welcome")
    await pause()
    const start = now()
    await pause()
    const result = await seam.verify(welcomed, {
      before: fixture,
      window: { start, end: now() },
    })
    expect(result.failures.map((f) => [f.path, f.kind])).toEqual([["welcome", "missing"]])
  })

  test("an extra mail to the user breaks the complete scope", async () => {
    const fixture = await seam.setup(signedUp)
    const start = now()
    await send("new@example.test", "Welcome")
    await send("new@example.test", "Unexpected newsletter")
    await pause()
    const result = await seam.verify(welcomed, {
      before: fixture,
      window: { start, end: now() },
    })
    expect(result.failures.map((f) => f.kind)).toEqual(["unexpected"])
  })

  test("setup can seed mail as a fixture, and its own check passes", async () => {
    const fixture = await seam.setup(seeded)
    expect(fixture.entries.welcome).toMatchObject({ identity: "bound" })
    expect(fixture.entries.welcome!.fields.to!.provenance).toBe("materialized")
    expect(fixture.entries.welcome!.fields.to!.value).toEqual(["new@example.test"])
  })

  test("every page is read: an extra mail beyond the first page breaks the complete scope", async () => {
    const paged = mailpitStore({ url: url!, pageSize: 2 })
    const pagedSeam = createSeam({ stores: { db, mail: paged }, targets })
    const fixture = await pagedSeam.setup(signedUp)
    const start = now()
    await send("new@example.test", "Welcome")
    for (const subject of ["a", "b", "c", "d"]) await send("other@example.test", subject)
    await send("new@example.test", "Late extra")
    await pause()
    expect(await paged.discover("messages", [{}])).toHaveLength(6)
    const result = await pagedSeam.verify(welcomed, {
      before: fixture,
      window: { start, end: now() },
    })
    expect(result.failures.map((f) => f.kind)).toEqual(["unexpected"])
  })

  test("a sender MailPit's search language would rewrite is still found", async () => {
    const odd = '"a,b"@example.test'
    await fetch(`${url}/api/v1/send`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        From: { Email: odd },
        To: [{ Email: "x@example.test" }],
        Subject: "s",
        Text: "t",
      }),
    })
    await pause()
    const found = await mail.discover("messages", [{ from: odd }])
    expect(found.map((m) => m.subject)).toContain("s")
  })
})
