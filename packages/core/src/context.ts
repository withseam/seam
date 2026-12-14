/**
 * Explicit sources of time and randomness (ADR 0003). Nothing in the core
 * reads `Date.now()` or `Math.random()`; a run receives these objects.
 */

import { Instant } from "./values.js"

export interface Clock {
  now(): Instant
}

export interface Random {
  /** A float in [0, 1). */
  next(): number
}

export const systemClock: Clock = { now: () => Instant.fromEpochMilliseconds(Date.now()) }

export function fixedClock(instant: Instant): Clock {
  return { now: () => instant }
}

/** A deterministic generator (mulberry32), for reproducible fixtures. */
export function seededRandom(seed: number): Random {
  let state = seed >>> 0
  return {
    next() {
      state = (state + 0x6d2b79f5) >>> 0
      let t = state
      t = Math.imul(t ^ (t >>> 15), t | 1)
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    },
  }
}

/** Cryptographically random, for fixtures that must not collide across runs. */
export const cryptoRandom: Random = {
  next() {
    const words = new Uint32Array(1)
    crypto.getRandomValues(words)
    return words[0]! / 4294967296
  },
}

/** An inclusive time range during which the application ran. */
export interface TimeWindow {
  readonly start: Instant
  readonly end: Instant
}
