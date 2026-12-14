import { describe, expect, test } from "vitest"
import {
  Instant,
  createSeam,
  defineState,
  expr,
  fixedClock,
  memoryStore,
  seededRandom,
  type Clock,
  type StoreAdapter,
} from "../index.js"

/**
 * Events (DESIGN.md §11): something that happened. An event satisfies a
 * verification only if it occurred inside the run's window and setup did
 * not create it.
 */

const t = (s: string) => Instant.parse(`2026-06-01T${s}Z`)

function world(sandbox = "events") {
  let now = t("10:00:00")
  const clock: Clock = { now: () => now }
  const db = memoryStore({
    users: { key: ["id"], generated: ["id"] },
    mails: { key: ["id"], generated: ["id", "sentAt"], kind: "event", occurredAt: "sentAt" },
  })
  // Setup "sends" a mail at the current time, as an SMTP server would stamp it.
  const store: StoreAdapter = {
    resources: db.resources,
    discover: (r, f) => db.discover(r, f),
    async materialize(resource, values) {
      return db.insert(resource, resource === "mails" ? { sentAt: now, ...values } : values)
    },
  }
  const seam = createSeam({ sandbox, stores: { db: store }, clock, random: seededRandom(1) })
  return {
    db,
    seam,
    store,
    at: (time: string) => (now = t(time)),
    /** The application sends a mail now. */
    send: (to: string, subject: string) => db.insert("mails", { to, subject, sentAt: now }),
  }
}

const signedUp = defineState("signedUp", (s) =>
  s.entry("user", "db", "users", { id: expr.generated(), email: "a@example.test" }),
)
const welcomed = signedUp.extend("welcomed", (s) =>
  s.entry("welcome", "db", "mails", {
    id: expr.generated(),
    sentAt: expr.generated(),
    to: expr.ref("user", "email"),
    subject: "Welcome",
  }),
)

describe("events are evidence only when the application produced them during the run", () => {
  test("a mail the application sent inside the window satisfies the event", async () => {
    const w = world()
    const fixture = await w.seam.setup(signedUp)
    w.at("10:00:05")
    w.send("a@example.test", "Welcome")
    const window = { start: t("10:00:01"), end: t("10:00:09") }
    const result = await w.seam.verify(welcomed, { precondition: fixture, window })
    expect(result.failures).toEqual([])
    expect(result.snapshot.entries.welcome!.outcome).toBe("verified")
  })

  test("a matching mail sent before the window is not evidence", async () => {
    const w = world()
    const fixture = await w.seam.setup(signedUp)
    w.at("09:59:00")
    w.send("a@example.test", "Welcome")
    const window = { start: t("10:00:01"), end: t("10:00:09") }
    const result = await w.seam.verify(welcomed, { precondition: fixture, window })
    expect(result.failures.map((f) => f.kind)).toEqual(["missing"])
  })

  test("verifying an event needs a window, before any I/O", async () => {
    const w = world()
    const fixture = await w.seam.setup(signedUp)
    await expect(w.seam.verify(welcomed, { precondition: fixture })).rejects.toThrow(
      /verifies events/,
    )
  })

  test("a mail setup created never satisfies an expectation that the application sends one", async () => {
    const w = world()
    // A fixture that already contains a welcome mail, created by setup.
    const fixture = await w.seam.setup(welcomed)
    const resent = welcomed.extend("resent", (s) =>
      s.entry("again", "db", "mails", {
        id: expr.generated(),
        sentAt: expr.generated(),
        to: expr.ref("user", "email"),
        subject: "Welcome",
      }),
    )
    // The window covers the setup's mail, and the application sends nothing.
    const window = { start: t("09:00:00"), end: t("11:00:00") }
    const result = await w.seam.verify(resent, { precondition: fixture, window })
    expect(result.passed).toBe(false)
    expect(result.failures.map((f) => [f.path, f.kind])).toEqual([["again", "missing"]])
  })

  test("without the fixture as precondition, the instance still knows what its setup created", async () => {
    const w = world()
    await w.seam.setup(welcomed)
    const window = { start: t("09:00:00"), end: t("11:00:00") }
    // Verifying the state that adds the mail, with no precondition: every
    // entry is new, so the welcome mail must come from the application.
    const result = await w.seam.verify(welcomed, { window })
    expect(result.passed).toBe(false)
    expect(result.failures.map((f) => f.path)).toContain("welcome")
  })

  test("an inherited event is carried, not verified again, under every depth", async () => {
    const w = world()
    const fixture = await w.seam.setup(signedUp)
    w.at("10:00:05")
    w.send("a@example.test", "Welcome")
    const step = await w.seam.verify(welcomed, {
      precondition: fixture,
      window: { start: t("10:00:01"), end: t("10:00:09") },
    })
    const later = welcomed.extend("later", (s) => s.update("user", { email: "a@example.test" }))
    // A later run's window does not contain the old mail; it is carried.
    const result = await w.seam.verify(later, {
      precondition: step.snapshot,
      depth: "full",
      window: { start: t("10:10:00"), end: t("10:11:00") },
    })
    expect(result.failures).toEqual([])
    expect(result.skipped).toContain("welcome")
    expect(result.snapshot.entries.welcome).toEqual(step.snapshot.entries.welcome)
  })

  test("an inherited event the precondition did not locate is refused", async () => {
    const w = world()
    const fixture = await w.seam.setup(signedUp)
    w.at("10:00:05")
    // Two identical mails: the welcome entry verifies but stays unbound.
    w.send("a@example.test", "Welcome")
    w.send("a@example.test", "Welcome")
    const window = { start: t("10:00:01"), end: t("10:00:09") }
    const step = await w.seam.verify(welcomed, { precondition: fixture, window })
    expect(step.snapshot.entries.welcome!.outcome).toBe("unbound")
    const later = welcomed.extend("later", () => {})
    await expect(
      w.seam.verify(later, {
        precondition: step.snapshot,
        window: { start: t("10:10:00"), end: t("10:11:00") },
      }),
    ).rejects.toThrow(/no precondition observed it/)
  })

  test("completeness and absence over events cover what happened in the window", async () => {
    const w = world()
    const fixture = await w.seam.setup(signedUp)
    const onlyWelcome = welcomed.extend("onlyWelcome", (s) => {
      s.complete("db", "mails", { to: "a@example.test" })
      s.absent("db", "mails", { subject: "Password reset" })
    })
    w.at("10:00:05")
    w.send("a@example.test", "Welcome")
    const window = { start: t("10:00:01"), end: t("10:00:09") }
    expect((await w.seam.verify(onlyWelcome, { precondition: fixture, window })).failures).toEqual(
      [],
    )
    w.send("a@example.test", "Password reset")
    const kinds = (await w.seam.verify(onlyWelcome, { precondition: fixture, window })).failures
      .map((f) => f.kind)
      .sort()
    expect(kinds).toEqual(["unexpected", "unexpected"])
  })

  test("an event cannot be removed", async () => {
    const w = world()
    const removed = welcomed.extend("removed", (s) => s.remove("welcome"))
    await expect(
      w.seam.verify(removed, { window: { start: t("10:00:00"), end: t("10:01:00") } }),
    ).rejects.toThrow(/cannot be removed/)
  })
})

void fixedClock
