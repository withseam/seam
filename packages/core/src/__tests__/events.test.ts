import { describe, expect, test } from "vitest"
import {
  Instant,
  createSandbox,
  createSeam,
  defineManifest,
  expr,
  fixedClock,
  memoryStore,
  seededRandom,
  resource,
  type Clock,
  type StoreAdapter,
} from "../index.js"

/**
 * Events (DESIGN.md §11): something that happened. An event satisfies a
 * verification only if it occurred inside the run's window and setup did
 * not create it.
 */

const t = (s: string) => Instant.parse(`2026-06-01T${s}Z`)

function world(name = "events") {
  let now = t("10:00:00")
  const clock: Clock = { now: () => now }
  const db = memoryStore({
    users: { key: ["id"], generated: ["id"] },
    mails: { key: ["id"], generated: ["id", "sentAt"], kind: "event", occurredAt: "sentAt" },
  })
  // Setup "sends" a mail at the current time, as an SMTP server would stamp it.
  const store: StoreAdapter = {
    target: async () => ({ kind: "memory" as const }),
    resources: db.resources,
    discover: (r, f) => db.discover(r, f),
    async materialize(resource, values) {
      return db.insert(resource, resource === "mails" ? { sentAt: now, ...values } : values)
    },
  }
  const seam = createSeam({
    sandbox: createSandbox({ name, stores: { db: store } }),
    clock,
    random: seededRandom(1),
  })
  return {
    db,
    seam,
    store,
    at: (time: string) => (now = t(time)),
    /** The application sends a mail now. */
    send: (to: string, subject: string) => db.insert("mails", { to, subject, sentAt: now }),
  }
}

const signedUp = defineManifest("signedUp", (s) => ({
  user: s.entry("user", resource("db", "users"), {
    id: expr.generated(),
    email: "a@example.test",
  }),
}))
const welcomed = signedUp.extend("welcomed", (s) => ({
  welcome: s.entry("welcome", resource("db", "mails"), {
    id: expr.generated(),
    sentAt: expr.generated(),
    to: expr.ref(signedUp.handles.user, "email"),
    subject: "Welcome",
  }),
}))

describe("events are evidence only when the application produced them during the run", () => {
  test("a mail the application sent inside the window satisfies the event", async () => {
    const w = world()
    const fixture = await w.seam.setup(signedUp)
    w.at("10:00:05")
    w.send("a@example.test", "Welcome")
    const window = { start: t("10:00:01"), end: t("10:00:09") }
    const result = await w.seam.verify(welcomed, { before: fixture, window })
    expect(result.failures).toEqual([])
    expect(result.snapshot.entries.welcome!.identity).toBe("bound")
  })

  test("a matching mail sent before the window is not evidence", async () => {
    const w = world()
    const fixture = await w.seam.setup(signedUp)
    w.at("09:59:00")
    w.send("a@example.test", "Welcome")
    const window = { start: t("10:00:01"), end: t("10:00:09") }
    const result = await w.seam.verify(welcomed, { before: fixture, window })
    expect(result.failures.map((f) => f.kind)).toEqual(["missing"])
  })

  test("verifying an event needs a window, before any I/O", async () => {
    const w = world()
    const fixture = await w.seam.setup(signedUp)
    await expect(w.seam.verify(welcomed, { before: fixture })).rejects.toThrow(/verifies events/)
  })

  test("a mail setup created never satisfies an expectation that the application sends one", async () => {
    const w = world()
    // A fixture that already contains a welcome mail, created by setup.
    const fixture = await w.seam.setup(welcomed)
    const resent = welcomed.extend("resent", (s) =>
      s.entry("again", resource("db", "mails"), {
        id: expr.generated(),
        sentAt: expr.generated(),
        to: expr.ref(welcomed.handles.user, "email"),
        subject: "Welcome",
      }),
    )
    // The window covers the setup's mail, and the application sends nothing.
    const window = { start: t("09:00:00"), end: t("11:00:00") }
    const result = await w.seam.verify(resent, { before: fixture, window })
    expect(result.passed).toBe(false)
    expect(result.failures.map((f) => [f.path, f.kind])).toEqual([["again", "missing"]])
  })

  test("without the fixture as precondition, the instance still knows what its setup created", async () => {
    const w = world()
    await w.seam.setup(welcomed)
    const window = { start: t("09:00:00"), end: t("11:00:00") }
    // Verifying the manifest that adds the mail, with no precondition: every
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
      before: fixture,
      window: { start: t("10:00:01"), end: t("10:00:09") },
    })
    const later = welcomed.extend("later", (s) =>
      s.update(welcomed.handles.user, { email: "a@example.test" }),
    )
    // A later run's window does not contain the old mail; it is carried.
    const result = await w.seam.verify(later, {
      before: step.snapshot,
      window: { start: t("10:10:00"), end: t("10:11:00") },
    })
    expect(result.failures).toEqual([])
    expect(result.carried).toContain("welcome")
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
    const step = await w.seam.verify(welcomed, { before: fixture, window })
    expect(step.snapshot.entries.welcome!.identity).toBe("ambiguous")
    const later = welcomed.extend("later", () => {})
    await expect(
      w.seam.verify(later, {
        before: step.snapshot,
        window: { start: t("10:10:00"), end: t("10:11:00") },
      }),
    ).rejects.toThrow(/no before snapshot observed it/)
  })

  test("completeness and absence over events cover what happened in the window", async () => {
    const w = world()
    const fixture = await w.seam.setup(signedUp)
    const onlyWelcome = welcomed.extend("onlyWelcome", (s) => {
      s.complete(resource("db", "mails"), { to: "a@example.test" })
      s.absent(resource("db", "mails"), { subject: "Password reset" })
    })
    w.at("10:00:05")
    w.send("a@example.test", "Welcome")
    const window = { start: t("10:00:01"), end: t("10:00:09") }
    expect((await w.seam.verify(onlyWelcome, { before: fixture, window })).failures).toEqual([])
    w.send("a@example.test", "Password reset")
    const kinds = (await w.seam.verify(onlyWelcome, { before: fixture, window })).failures
      .map((f) => f.kind)
      .sort()
    expect(kinds).toEqual(["unexpected", "unexpected"])
  })

  test("an event cannot be removed", async () => {
    const w = world()
    const removed = welcomed.extend("removed", (s) => s.remove(welcomed.handles.welcome))
    await expect(
      w.seam.verify(removed, { window: { start: t("10:00:00"), end: t("10:01:00") } }),
    ).rejects.toThrow(/cannot be removed/)
  })

  test("an event type without occurredAt is refused, even when only a constraint uses it", async () => {
    const db = memoryStore({ mails: { key: ["id"], generated: ["id"], kind: "event" } })
    db.insert("mails", { subject: "x" })
    const seam = createSeam({ stores: { db } })
    const manifest = defineManifest("s", (s) => s.absent(resource("db", "mails"), {}))
    await expect(
      seam.verify(manifest, { window: { start: t("10:00:00"), end: t("10:01:00") } }),
    ).rejects.toThrow(/event type without an occurredAt field/)
  })

  test("the event window honours the store's rounding mode at its bounds", async () => {
    for (const [mode, inside] of [
      ["truncate", false],
      ["round", true],
      ["either", true],
    ] as const) {
      const db = memoryStore({
        mails: {
          key: ["id"],
          generated: ["id"],
          kind: "event",
          occurredAt: "sentAt",
          precision: { sentAt: { nanos: 1_000_000n, mode } },
        },
      })
      const seam = createSeam({ stores: { db } })
      // No instant in [.001100, .001800] truncates to .002, but one rounds to it.
      db.insert("mails", { subject: "x", sentAt: Instant.parse("2026-06-01T10:00:00.002Z") })
      const manifest = defineManifest("s", (s) =>
        s.entry("m", resource("db", "mails"), { id: expr.generated(), subject: "x" }),
      )
      const window = {
        start: Instant.parse("2026-06-01T10:00:00.0011Z"),
        end: Instant.parse("2026-06-01T10:00:00.0018Z"),
      }
      expect((await seam.verify(manifest, { window })).passed, mode).toBe(inside)
    }
  })

  test("setup and verification on one instance never interleave", async () => {
    const w = world()
    const order: string[] = []
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const slow: StoreAdapter = {
      ...w.store,
      async discover(resource, filters) {
        order.push("discover:start")
        await gate
        order.push("discover:end")
        return w.store.discover(resource, filters)
      },
      async materialize(resource, values) {
        order.push("materialize")
        return w.store.materialize(resource, values)
      },
    }
    const seam = createSeam({ stores: { db: slow }, random: seededRandom(2) })
    const verifying = seam.verify(signedUp)
    await new Promise((resolve) => setTimeout(resolve, 5))
    const settingUp = seam.setup(signedUp)
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(order).toEqual(["discover:start"])
    release()
    await verifying
    await settingUp.catch(() => undefined)
    expect(order.indexOf("materialize")).toBeGreaterThan(order.indexOf("discover:end"))
  })

  test("after a setup write that failed midway, events of that type are refused, not trusted", async () => {
    const w = world()
    const flaky: StoreAdapter = {
      ...w.store,
      async materialize(resource, values) {
        if (resource === "mails") {
          await w.store.materialize(resource, values) // the mail is sent...
          throw new Error("listing failed") // ...but its location is lost
        }
        return w.store.materialize(resource, values)
      },
    }
    const seam = createSeam({ stores: { db: flaky }, random: seededRandom(3) })
    await expect(seam.setup(welcomed)).rejects.toMatchObject({
      name: "SetupError",
      cause: { message: expect.stringMatching(/listing failed/) },
    })
    const window = { start: t("09:00:00"), end: t("11:00:00") }
    await expect(seam.verify(welcomed, { window })).rejects.toThrow(
      /could not record; their verification is refused/,
    )
  })

  test("a window that starts after it ends is refused", async () => {
    const w = world()
    const fixture = await w.seam.setup(signedUp)
    const window = { start: t("10:00:01.8"), end: t("10:00:01.1") }
    await expect(w.seam.verify(welcomed, { before: fixture, window })).rejects.toThrow(
      /starts after it ends/,
    )
  })
})

void fixedClock
