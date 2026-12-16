# ADR 0016 — Time without implicit zones

Status: accepted (#35). Supersedes the timezone in `RuleContext` from ADR 0003; the rest of ADR 0003 stands.

## Context

ADR 0003 and DESIGN.md §7 listed a timezone in `RuleContext`. No rule ever used it, and the implementation never had one. Values already separate the two kinds of time (ADR 0002):

- `Instant` is an absolute point in time.
- `LocalDateTime` and `LocalDate` are wall-clock values without a zone.

SQL adapters run every session in UTC (MySQL `time_zone = '+00:00'`, PostgreSQL `TimeZone=UTC`), so values round-trip without depending on the server's or the test machine's zone.

A zone in the rule context would let a rule turn a local value into an instant, or the other way round. The result would then depend on configuration rather than on the manifest, and the same manifest could pass in one environment and fail in another.

## Decision

1. **`Instant` is absolute.** Two instants are equal when they denote the same point in time, whatever offset they were written with.
2. **`LocalDateTime` and `LocalDate` have no zone.** They are compared by their canonical text. A local value never equals an instant.
3. **No implicit conversion.** Neither the core, a rule nor an adapter converts between local and absolute time on Seam's behalf. An adapter maps each store type to one value type: MySQL `DATETIME` and PostgreSQL `timestamp` are `LocalDateTime`, and `TIMESTAMP` and `timestamptz` are `Instant`.
4. **`instantInWindow` judges instants only.** On a store that declares its field types, binding it to a local date-time field is refused before any I/O. On a store without field types, nothing is known before the read; verification then fails any value that is not an instant (the core checks every rule's value kind), so a local date-time never satisfies it.
5. **An event's `occurredAt` must be an instant field**, so that "occurred during this run" is defined without a zone. This is refused when the manifest is bound if the store declares field types, and otherwise when the event is read.
6. **`RuleContext` has no timezone.** A zone-aware rule, such as "today in Asia/Tokyo", waits for a concrete use case. It would then take its zone as an explicit argument in the manifest, never from the environment.

## Consequences

- With Seam's adapters, a manifest's meaning does not depend on the machine's or the database server's zone. A custom store must map driver values without a zone conversion (ADR 0002, ADR 0006): a driver that turns a local `DATETIME` into a `Date` has already applied the process's zone, and Seam cannot detect it.
- An application that stores local time and means a particular zone must declare its expectations as local values. Seam does not guess which zone was meant.
- DESIGN.md §7 states that `RuleContext` has no timezone.
