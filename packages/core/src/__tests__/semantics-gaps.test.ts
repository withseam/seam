/**
 * Guarantees that mutation testing (StrykerJS) showed were unprotected:
 * mutants that weakened them survived the suite. Each test checks the
 * guarantee through the public API.
 */

import { describe, expect, test } from "vitest"
import {
  Decimal,
  Instant,
  LocalDate,
  LocalDateTime,
  createSeam,
  defineManifest,
  expr,
  fixedClock,
  memoryStore,
  rule,
  seededRandom,
  resource,
  type ManifestBuilder,
} from "../index.js"
import { toSeamValue, valueEquals } from "../adapter.js"

const clock = fixedClock(Instant.parse("2026-06-01T10:00:00Z"))

describe("decimals compare by value, never by a loose rendering", () => {
  const d = (s: string) => new Decimal(s)
  test.each([
    ["100", "10"],
    ["1.05", "1.5"],
    ["-1", "1"],
    ["10.01", "10.1"],
  ])("%s is not %s", (a, b) => {
    expect(valueEquals(d(a), d(b))).toBe(false)
  })
  test.each([
    ["0.10", "0.1"],
    ["007", "7"],
    ["-0", "0"],
    ["1.000", "1"],
  ])("%s is %s", (a, b) => {
    expect(valueEquals(d(a), d(b))).toBe(true)
  })
})

describe("time values keep their exact value", () => {
  test("a Date becomes the same instant", () => {
    const at = toSeamValue(new Date("2026-06-01T10:00:00.123Z")) as Instant
    expect(valueEquals(at, Instant.parse("2026-06-01T10:00:00.123Z"))).toBe(true)
    expect(at.epochNanoseconds).toBe(1780308000123000000n)
    expect(Instant.fromEpochMilliseconds(1).epochNanoseconds).toBe(1_000_000n)
  })
  test("local date-times and dates are equal exactly when they denote the same value", () => {
    expect(
      valueEquals(
        new LocalDateTime("2026-06-01T10:00:00.50"),
        new LocalDateTime("2026-06-01T10:00:00.5"),
      ),
    ).toBe(true)
    expect(
      valueEquals(
        new LocalDateTime("2026-06-01T10:00:00"),
        new LocalDateTime("2026-06-01T10:00:01"),
      ),
    ).toBe(false)
    expect(valueEquals(new LocalDate("2026-06-01"), new LocalDate("2026-06-01"))).toBe(true)
    expect(valueEquals(new LocalDate("2026-06-01"), new LocalDate("2026-06-02"))).toBe(false)
  })
})

/** Verifies one row holding `stored` against a field declared as `declared`. */
async function verdict(declared: unknown, stored: unknown) {
  const db = memoryStore({ rows: { key: ["id"] } })
  db.insert("rows", { id: 1, v: stored as never })
  const m = defineManifest("m", (s) =>
    s.entry("r", resource("db", "rows"), { id: 1, v: declared as never }),
  )
  return (await createSeam({ stores: { db }, clock, random: seededRandom(1) }).verify(m)).passed
}

describe("rules constrain the whole value", () => {
  const id = "123e4567-e89b-42d3-a456-426614174000"
  test("a uuid with extra characters around it is not a uuid", async () => {
    expect(await verdict(rule.uuid(), id)).toBe(true)
    expect(await verdict(rule.uuid(), `x${id}`)).toBe(false)
    expect(await verdict(rule.uuid(), `${id}x`)).toBe(false)
  })
  test("a token of the right length with other characters is not a token", async () => {
    expect(await verdict(rule.token({ length: 4 }), "ab12")).toBe(true)
    expect(await verdict(rule.token({ length: 4 }), "ab-2")).toBe(false)
  })
})

describe("a manifest's meaning is fixed by its declarations", () => {
  test("a child keeps its parent's complete scopes and absences", async () => {
    const db = memoryStore({ rows: { key: ["id"] } })
    db.insert("rows", { id: 1, tag: "x" })
    db.insert("rows", { id: 2, tag: "x" }) // breaks the parent's complete scope
    db.insert("rows", { id: 3, tag: "gone" }) // breaks the parent's absence
    const parent = defineManifest("parent", (m) => {
      m.entry("a", resource("db", "rows"), { id: 1, tag: "x" })
      m.complete(resource("db", "rows"), { tag: "x" })
    })
    const withAbsence = defineManifest("p2", (m) =>
      m.absent(resource("db", "rows"), { tag: "gone" }),
    )
    const seam = createSeam({ stores: { db }, clock, random: seededRandom(1) })
    expect((await seam.verify(parent.extend("child", () => {}))).passed).toBe(false)
    expect((await seam.verify(withAbsence.extend("child", () => {}))).passed).toBe(false)
  })
  test("an entry key declared twice is refused", () => {
    expect(() =>
      defineManifest("m", (m) => {
        m.entry("a", resource("db", "rows"), { id: 1 })
        m.entry("a", resource("db", "rows"), { id: 2 })
      }),
    ).toThrow(/already declared/)
  })
  test("a builder kept after definition can no longer change anything", () => {
    let kept!: ManifestBuilder
    const root = defineManifest("root", (m) => {
      const a = m.entry("a", resource("db", "rows"), { id: 1 })
      return { a }
    })
    const child = root.extend("child", (m) => {
      kept = m
    })
    expect(() => kept.entry("b", resource("db", "rows"), { id: 2 })).toThrow(/already defined/)
    expect(() => kept.update(root.handles.a, { id: 3 })).toThrow(/already defined/)
    expect(() => kept.remove(root.handles.a)).toThrow(/already defined/)
    expect(() => kept.complete(resource("db", "rows"), {})).toThrow(/already defined/)
    expect(() => kept.absent(resource("db", "rows"), {})).toThrow(/already defined/)
    expect([...child.entries.keys()]).toEqual(["a"])
  })
})

describe("a carried event is reserved", () => {
  test("a new event in the same window never claims a carried event's resource", async () => {
    const db = memoryStore({
      mails: { key: ["id"], generated: ["id"], kind: "event", occurredAt: "at" },
    })
    const seam = createSeam({ stores: { db }, clock, random: seededRandom(1) })
    const window = {
      start: Instant.parse("2026-06-01T10:00:00Z"),
      end: Instant.parse("2026-06-01T10:00:10Z"),
    }
    db.insert("mails", { to: "a", at: Instant.parse("2026-06-01T10:00:01Z") })
    const sent = defineManifest("sent", (m) =>
      m.entry("m1", resource("db", "mails"), {
        id: expr.generated(),
        at: rule.instantInWindow(),
        to: "a",
      }),
    )
    const first = await seam.verify(sent, { window })
    expect(first.passed).toBe(true)
    // A second mail is declared; only the carried one exists, inside the same window.
    const again = sent.extend("again", (m) =>
      m.entry("m2", resource("db", "mails"), {
        id: expr.generated(),
        at: rule.instantInWindow(),
        to: "a",
      }),
    )
    expect((await seam.verify(again, { before: first.snapshot, window })).passed).toBe(false)
    db.insert("mails", { to: "a", at: Instant.parse("2026-06-01T10:00:02Z") })
    expect((await seam.verify(again, { before: first.snapshot, window })).failures).toEqual([])
  })
})

describe("the search budget is charged only to branching (ADR 0011, principle 5)", () => {
  test("a decision without branching is never inconclusive, whatever its size", async () => {
    const { createSandbox } = await import("../index.js")
    const { decide } = await import("../decide.js")
    const { makePlan } = await import("../plan.js")
    const { ledgerOf } = await import("../sandbox.js")
    const db = memoryStore({
      p: { key: ["id"], generated: ["id"] },
      c: { key: ["id"], generated: ["id"] },
    })
    const sandbox = createSandbox({ stores: { db } })
    const env = {
      sandbox: sandbox.name,
      sandboxId: sandbox.id,
      stores: sandbox.stores,
      ledger: ledgerOf(sandbox),
      random: seededRandom(1),
    }
    const twins = defineManifest("twins", (m) => {
      for (let i = 0; i < 20; i++)
        m.entry(`t${i}`, resource("db", "p"), { id: expr.generated(), kind: "x" })
    })
    for (let i = 0; i < 20; i++) db.insert("p", { kind: "x" })
    // A budget of 1 is spent at once; 20 identical entries need no branching.
    const plain = await decide(env, makePlan(env, twins, { kind: "application" }), clock.now(), 1)
    expect(plain.verdict).toBe("satisfied")
    // With references that branch, the same budget runs out.
    const linked = defineManifest("linked", (m) => {
      for (let i = 0; i < 3; i++) {
        const p = m.entry(`p${i}`, resource("db", "p"), { id: expr.generated(), kind: "x" })
        m.entry(`c${i}`, resource("db", "c"), {
          id: expr.generated(),
          parent: expr.ref(p, "id"),
        })
      }
    })
    for (const p of db.all("p").slice(0, 3)) db.insert("c", { parent: p.id! })
    const branching = await decide(
      env,
      makePlan(env, linked, { kind: "application" }),
      clock.now(),
      1,
    )
    expect(branching.verdict).toBe("inconclusive")
  })
})

describe("local dates and times are real dates and times", () => {
  test.each(["2026-13-01", "2026-00-10", "2026-01-00", "2026-02-30", "2025-02-29", "26-01-01"])(
    "%s is not a local date",
    (text) => {
      expect(() => new LocalDate(text)).toThrow()
    },
  )
  test("a leap day in a leap year is", () => {
    expect(new LocalDate("2024-02-29").iso).toBe("2024-02-29")
  })
  test.each([
    "2026-01-01T24:00:00",
    "2026-01-01T10:60:00",
    "2026-01-01T10:00:60",
    "2026-02-30T10:00:00",
  ])("%s is not a local date-time", (text) => {
    expect(() => new LocalDateTime(text)).toThrow()
  })
})

describe("time without implicit zones (ADR 0016)", () => {
  const f = (type: "instant" | "localDateTime") => ({ type, nullable: false }) as const
  const db = () =>
    memoryStore({
      t: {
        key: ["id"],
        fields: { id: { type: "number", nullable: false }, at: f("localDateTime") },
      },
    })

  test("a local date-time never equals an instant, even with the same digits as a UTC instant", () => {
    expect(
      valueEquals(new LocalDateTime("2026-06-01T10:00:00"), Instant.parse("2026-06-01T10:00:00Z")),
    ).toBe(false)
  })

  test("instantInWindow is refused on a local date-time field", async () => {
    const m = defineManifest("m", (s) =>
      s.entry("x", resource("db", "t"), { id: 1, at: rule.instantInWindow() }),
    )
    await expect(createSeam({ stores: { db: db() }, clock }).verify(m)).rejects.toThrow(
      /instantInWindow produces instant/,
    )
  })

  test("on a store without field types, a local date-time never satisfies instantInWindow", async () => {
    const store = memoryStore({ t: { key: ["id"] } })
    store.insert("t", { id: 1, at: new LocalDateTime("2026-06-01T10:00:05") })
    const m = defineManifest("m", (s) =>
      s.entry("x", resource("db", "t"), { id: 1, at: rule.instantInWindow() }),
    )
    const window = {
      start: Instant.parse("2026-06-01T10:00:00Z"),
      end: Instant.parse("2026-06-01T10:00:10Z"),
    }
    const result = await createSeam({ stores: { db: store }, clock }).verify(m, { window })
    expect(result.passed).toBe(false)
    expect(result.failures.map((f) => f.message).join("\n")).toMatch(
      /instantInWindow expects a instant, got a localDateTime/,
    )
  })

  test("a local date-time is compared as written, without conversion", async () => {
    const store = db()
    store.insert("t", { id: 1, at: new LocalDateTime("2026-06-01T19:00:00") })
    const seam = createSeam({ stores: { db: store }, clock })
    const same = defineManifest("same", (s) =>
      s.entry("x", resource("db", "t"), { id: 1, at: new LocalDateTime("2026-06-01T19:00:00") }),
    )
    const shifted = defineManifest("shifted", (s) =>
      s.entry("x", resource("db", "t"), { id: 1, at: new LocalDateTime("2026-06-01T10:00:00") }),
    )
    expect((await seam.verify(same)).passed).toBe(true)
    expect((await seam.verify(shifted)).passed).toBe(false)
  })
})
