import { describe, expect, test } from "vitest"
import { Instant, seededRandom, type Rule, type RuleContext } from "../index.js"
import { evaluateMembership, rules } from "../rules.js"

const now = Instant.parse("2026-06-01T10:00:00.250Z")
const window = { start: now, end: Instant.parse("2026-06-01T10:00:05Z") }
const ctx = (seed: number, extra: Partial<RuleContext> = {}): RuleContext => ({
  now,
  window,
  random: seededRandom(seed),
  ...extra,
})

const sampled: Rule[] = [
  rules.token(),
  rules.token({ length: 4 }),
  rules.uuid(),
  rules.integer({ min: -3, max: 3 }),
  rules.integer({ min: 1, max: 2147483647 }),
  rules.oneOf(["a", "b"]),
  rules.matches(/^a+$/, { sample: "aa" }),
  rules.instantInWindow(),
]

describe("rules are defined once (ADR 0003)", () => {
  test("every sampled value is a member", () => {
    for (const r of sampled) {
      for (let seed = 0; seed < 500; seed++) {
        const c = ctx(seed)
        const value = r.sample!(c)
        expect(evaluateMembership(r, value, c), `${r.id} seed ${seed}`).toEqual({ ok: true })
      }
    }
  })

  test("integer samples and accepts exactly the declared range (#26)", () => {
    const r = rules.integer({ min: 1, max: 3 })
    const seen = new Set<number>()
    for (let seed = 0; seed < 200; seed++) seen.add(r.sample!(ctx(seed)))
    expect([...seen].sort()).toEqual([1, 2, 3])
    expect(evaluateMembership(r, 0, ctx(0)).ok).toBe(false)
    expect(evaluateMembership(r, 4, ctx(0)).ok).toBe(false)
    expect(() => rules.integer({ min: 2, max: 1 })).toThrow()
  })

  test("a store truncating to seconds still writes a member of the window (#27)", () => {
    const r = rules.instantInWindow()
    const seconds = { nanos: 1_000_000_000n, mode: "truncate" } as const
    const truncated = now.floor(1_000_000_000n)
    expect(evaluateMembership(r, truncated, ctx(0)).ok).toBe(false)
    expect(evaluateMembership(r, truncated, ctx(0, { precision: seconds })).ok).toBe(true)
    const before = Instant.parse("2026-06-01T09:59:59.999Z")
    expect(evaluateMembership(r, before, ctx(0, { precision: seconds })).ok).toBe(false)
  })

  test("a store rounding half up can write past the window's end, and that is a member", () => {
    const r = rules.instantInWindow()
    const w = { start: now, end: Instant.parse("2026-06-01T10:00:05.600Z") }
    const rounded = Instant.parse("2026-06-01T10:00:06Z")
    const round = { nanos: 1_000_000_000n, mode: "round" } as const
    const truncate = { nanos: 1_000_000_000n, mode: "truncate" } as const
    expect(evaluateMembership(r, rounded, ctx(0, { window: w, precision: round })).ok).toBe(true)
    expect(evaluateMembership(r, rounded, ctx(0, { window: w, precision: truncate })).ok).toBe(
      false,
    )
    // Rounding moves the start up: 10:00:00.250 rounds to 10:00:00, which a
    // write at the start can produce, but 09:59:59 is outside.
    const early = Instant.parse("2026-06-01T09:59:59Z")
    expect(evaluateMembership(r, early, ctx(0, { window: w, precision: round })).ok).toBe(false)
  })

  test("whatever instant in the window is written, the stored value is a member", () => {
    const r = rules.instantInWindow()
    const span = window.end.epochNanoseconds - window.start.epochNanoseconds
    const random = seededRandom(7)
    for (const nanos of [1n, 1_000n, 1_000_000n, 1_000_000_000n]) {
      for (const mode of ["truncate", "round"] as const) {
        for (let i = 0; i < 200; i++) {
          const offset = (span * BigInt(Math.floor(random.next() * 1_000_000))) / 1_000_000n
          const written = Instant.fromEpochNanoseconds(window.start.epochNanoseconds + offset)
          const stored = written.quantize(nanos, mode)
          expect(
            evaluateMembership(r, stored, ctx(0, { precision: { nanos, mode } })).ok,
            `${written} ${mode} ${nanos}`,
          ).toBe(true)
        }
      }
    }
  })

  test("oneOf keeps its meaning when the caller changes the array afterwards", () => {
    const values = ["a", "b"]
    const r = rules.oneOf(values)
    values.push("c")
    values[0] = "z"
    const seen = new Set<string>()
    for (let seed = 0; seed < 100; seed++) seen.add(r.sample!(ctx(seed)))
    expect([...seen].sort()).toEqual(["a", "b"])
    expect(evaluateMembership(r, "a", ctx(0)).ok).toBe(true)
    expect(evaluateMembership(r, "z", ctx(0)).ok).toBe(false)
    expect(evaluateMembership(r, "c", ctx(0)).ok).toBe(false)
  })

  test("matches gives the same verdict every time, whatever the flags", () => {
    for (const pattern of [/a/y, /a/g, /a/gy]) {
      const r = rules.matches(pattern, { sample: "a" })
      const verdicts = Array.from({ length: 4 }, () => evaluateMembership(r, "a", ctx(0)).ok)
      expect(verdicts, String(pattern)).toEqual([true, true, true, true])
      expect(pattern.lastIndex).toBe(0)
    }
  })

  test("built-in rule definitions cannot be changed", () => {
    const r = rules.integer({ min: 1, max: 3 })
    expect(Object.isFrozen(r)).toBe(true)
    expect(() => {
      ;(r as { member: unknown }).member = () => ({ ok: true })
    }).toThrow(TypeError)
    expect(Object.isFrozen(rules)).toBe(true)
  })

  test("a rule that judges time throws without a window, before reading the value", () => {
    expect(() =>
      evaluateMembership(rules.instantInWindow(), now, { now, random: seededRandom(0) }),
    ).toThrow(/needs a test window/)
  })

  test("a value of another kind is rejected uniformly", () => {
    expect(evaluateMembership(rules.integer({ min: 1, max: 9 }), "5", ctx(0))).toEqual({
      ok: false,
      reason: "integer expects a number, got a string",
    })
    expect(evaluateMembership(rules.instantInWindow(), "2026-06-01T10:00:01Z", ctx(0)).ok).toBe(
      false,
    )
  })

  test("matches samples the author's value, which must match the pattern", () => {
    const r = rules.matches(/^a+$/, { sample: "aa" })
    expect(r.sample(ctx(0))).toBe("aa")
    expect(evaluateMembership(r, r.sample(ctx(0)), ctx(0)).ok).toBe(true)
    expect(evaluateMembership(r, "aaa", ctx(0)).ok).toBe(true)
    expect(evaluateMembership(r, "aab", ctx(0)).ok).toBe(false)
    expect(() => rules.matches(/^a+$/, { sample: "b" })).toThrow(/does not match/)
  })

  test("sampling is reproducible from the seed", () => {
    expect(rules.token().sample!(ctx(42))).toBe(rules.token().sample!(ctx(42)))
  })

  test("a missing window is a configuration error whatever the value", () => {
    const noWindow = { now, random: seededRandom(0) }
    for (const value of [now, "not an instant", 5, null]) {
      expect(() => evaluateMembership(rules.instantInWindow(), value, noWindow)).toThrow(
        /needs a test window/,
      )
    }
  })

  test("instantInWindow samples a member even when now lies outside the window", () => {
    const r = rules.instantInWindow()
    const early = Instant.parse("2026-06-01T09:00:00Z")
    const late = Instant.parse("2026-06-01T11:00:00Z")
    for (const at of [early, late]) {
      const c = ctx(0, { now: at })
      expect(evaluateMembership(r, r.sample!(c), c).ok).toBe(true)
      for (const mode of ["truncate", "round"] as const) {
        const p = ctx(0, { now: at, precision: { nanos: 1_000_000_000n, mode } })
        expect(evaluateMembership(r, r.sample!(p), p).ok).toBe(true)
      }
    }
    // Without a window (setup), the run's reference time.
    expect(r.sample!({ now: early, random: seededRandom(0) })).toBe(early)
  })

  test("with rounding, the sampled value itself is a member, not only its stored form", () => {
    const r = rules.instantInWindow()
    const c = ctx(0, {
      window: {
        start: Instant.parse("2026-06-01T10:00:00.600Z"),
        end: Instant.parse("2026-06-01T10:00:01.100Z"),
      },
      precision: { nanos: 1_000_000_000n, mode: "round" },
    })
    expect(r.sample!(c).toString()).toBe("2026-06-01T10:00:01Z")
    expect(evaluateMembership(r, r.sample!(c), c).ok).toBe(true)
  })

  test("with mode either, both the truncated and the rounded stored forms are members", () => {
    const r = rules.instantInWindow()
    const precision = { nanos: 1_000_000_000n, mode: "either" } as const
    const w = {
      start: Instant.parse("2026-06-01T10:00:00.600Z"),
      end: Instant.parse("2026-06-01T10:00:05.600Z"),
    }
    const c = ctx(0, { window: w, precision })
    for (const text of ["2026-06-01T10:00:00Z", "2026-06-01T10:00:01Z", "2026-06-01T10:00:06Z"]) {
      expect(evaluateMembership(r, Instant.parse(text), c).ok, text).toBe(true)
    }
    for (const text of ["2026-06-01T09:59:59Z", "2026-06-01T10:00:07Z"]) {
      expect(evaluateMembership(r, Instant.parse(text), c).ok, text).toBe(false)
    }
    expect(evaluateMembership(r, r.sample!(c), c).ok).toBe(true)
  })
})
