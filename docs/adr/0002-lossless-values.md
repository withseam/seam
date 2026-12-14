# ADR 0002 — One lossless runtime value model, owned by the core

Status: accepted

## Context

Legacy comparison normalized values ad hoc:

- bytes were decoded as UTF-8 (lossy, #25)
- DECIMAL compared number against string
- DATETIME fractions were dropped
- a `Date` or `Buffer` was copied key by key at setup and became `{}` or an index map

Store-specific normalization leaked into the core.

## Decision

`SeamValue` is the only runtime value type:

- `null`, `boolean`, `string`, finite `number`, `bigint`
- `Decimal`, `Bytes`, `Instant`, `LocalDateTime`, `LocalDate`
- JSON objects and arrays of `SeamValue`

Special values are classes. Equality is defined once, per type, and values of different types are never equal. Adapters map driver values to and from `SeamValue`. Serialization uses a separate versioned codec, never in-band tags.

## Consequences

- No silent precision or byte loss.
- No collision between data and special values.
- Store quirks (MySQL `DATETIME` is a `LocalDateTime`) live in adapters.
- Adapters must implement the mapping explicitly. That is extra work, but it can be tested with the conformance kit.
