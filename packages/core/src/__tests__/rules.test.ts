import { describe, expect, test } from "vitest"
import {
  Instant,
  evaluateMembership,
  rules,
  seededRandom,
  type Rule,
  type RuleContext,
} from "../index.js"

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
    const truncated = now.floor(1_000_000_000n)
    expect(evaluateMembership(r, truncated, ctx(0)).ok).toBe(false)
    expect(evaluateMembership(r, truncated, ctx(0, { precisionNanos: 1_000_000_000n })).ok).toBe(
      true,
    )
    const before = Instant.parse("2026-06-01T09:59:59.999Z")
    expect(evaluateMembership(r, before, ctx(0, { precisionNanos: 1_000_000_000n })).ok).toBe(false)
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

  test("assertion-only rules have no sampler", () => {
    const r = rules.matches(/^a+$/)
    expect(r.sample).toBeUndefined()
    expect(evaluateMembership(r, "aaa", ctx(0)).ok).toBe(true)
    expect(evaluateMembership(r, "aab", ctx(0)).ok).toBe(false)
  })

  test("sampling is reproducible from the seed", () => {
    expect(rules.token().sample!(ctx(42))).toBe(rules.token().sample!(ctx(42)))
  })
})
