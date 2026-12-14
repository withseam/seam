# ADR 0001 — Manifests are an IR of typed expressions; data is never reinterpreted

Status: accepted

## Context

In drizzle-seam, manifests, observations and store values shared one shape: plain JSON whose objects could be "markers" recognized by a `kind` field. That caused:

- observed JSON turned into rules (#24)
- `$binary` tags colliding with data (#60)
- store values mistaken for markers (#61)

A later brand fixed recognition at runtime, but left the type level inconsistent (spread copies) and needed brand-preserving clones everywhere.

## Decision

- A manifest is an intermediate representation of `Expr` nodes: `Literal`, `RuleExpr`, `RefExpr`, `GeneratedExpr`, `ObjectExpr`, `ArrayExpr`.
- The DSL converts user input to `Expr` once, at the boundary. Builder results are `Expr` instances. Every other value becomes a `Literal`.
- `Expr` is recognized by class (`instanceof`), and the same class is its TypeScript type. The class has a private member, so the type is nominal: a spread copy or a hand-written object is not assignable to it.
- Observations are `SeamValue`s and never become `Expr` by parsing.
- Structures containing expressions are explicit (`seam.object`, `seam.array`).

## Consequences

- JSON with any shape is data, by construction.
- Runtime and type-level identity agree, including for spread copies, which are data in both worlds.
- Field inputs stay shallow (`T | Expr<T>`), which keeps type checking cheap (ADR 0007).
- Authors write `seam.object({...})` when a JSON value contains expressions. That is slightly more verbose, but explicit.
