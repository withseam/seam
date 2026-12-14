# Writing a Seam store adapter

An adapter connects Seam to one kind of store. It does **I/O and value
mapping only**: it writes resources, finds them, and converts store values to
and from `SeamValue`. It never evaluates rules, compares values or decides
identity; the core does all of that, the same way for every store
(DESIGN.md §4, ADR 0006).

## The protocol

```ts
interface StoreAdapter {
  readonly resources: Record<string, ResourceSpec>
  materialize(resource: string, values: Record_): Promise<Record_>
  discover(resource: string, filters: readonly Filter[]): Promise<Record_[]>
  checkSecret?(
    resource: string,
    location: Record_,
    field: string,
    value: SeamValue,
  ): Promise<boolean>
}
```

### `resources`

Describe each resource type:

| Field                 | Meaning                                                                                                                                                                                   |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `key`                 | The fields that locate a resource. Required.                                                                                                                                              |
| `generated`           | Fields the store assigns when omitted. Manifests may mark them `generated()`.                                                                                                             |
| `fields`              | Field types and nullability. Declare them whenever you know them: binding then refuses unknown fields and literals, rules or references of another type, before any I/O.                  |
| `precision`           | For instant fields: the unit and the rounding (`truncate`, `round`, or `either` when the store does both).                                                                                |
| `kind` / `occurredAt` | `event` for things that happen (messages, published events), with the field holding when. Events verify only if they occurred inside the run's window, and never when setup created them. |
| `secrets`             | Fields the store accepts but never returns (passwords). Implement `checkSecret`.                                                                                                          |

### `materialize`

Write one resource and return it **as stored**, generated fields included.
Setup compares every value it wrote with what you return. If the store keeps
a different value, setup fails, so return the truth rather than the input.

### `discover`

Return the resources that match **at least** one filter. A filter is a
conjunction of equalities on concrete values. An empty filter means
"everything". You may return more than asked: drop any filter term you
cannot evaluate exactly (JSON equality, single-precision floats). The core
re-checks every constraint. You must never return fewer.

If a filter cannot be served at all, throw a clear error. For example,
`seam-gcs` needs a bucket. Never return an empty list for it.

### `checkSecret`

Answer whether the resource at `location` holds `value` in a secret field.
`seam-firebase` signs in with the password.

## Values

Map store values to the matching `SeamValue` kind, without loss:

| Store value                | `SeamValue`                                  |
| -------------------------- | -------------------------------------------- |
| integer beyond 2^53, int64 | `bigint`                                     |
| fixed-point decimal        | `Decimal` (from text, never through a float) |
| bytes, blobs               | `Bytes` (never decode to text)               |
| timestamp with a zone      | `Instant`                                    |
| timestamp without a zone   | `LocalDateTime`                              |
| date                       | `LocalDate`                                  |
| JSON                       | plain arrays and objects                     |

A type with no faithful `SeamValue`, such as a geo point, is refused with an
error. It is never converted approximately. Configure drivers so they hand
over text where their own conversion would lose information; see `seam-sql`.

## Verifying an adapter

Run the conformance kit from `seam-core/testkit` against your store. It
checks the guarantees of DESIGN.md §3 with generated manifests:

- round trip, mutation and removal detection
- order independence
- observations as facts
- injectivity, no guessing
- complete scopes
- sandbox isolation

```ts
import { describe, test } from "vitest"
import { conformanceSuite } from "seam-core/testkit"

conformanceSuite("my store", myHarness, { describe, test }, { cases: 25 })
```

A harness exposes three resource types (`kit_a`, `kit_b`, `kit_c`), each
with:

- `id`: an integer generated key
- `label`: a string
- `code`: a nullable string
- `parent`: a nullable integer

It also implements `reset`, `insert`, `update` and `remove` to play the
application. See `packages/sql/src/__tests__/conformance.integration.test.ts`.

Integration tests must skip only when their service is not configured.
Under `SEAM_REQUIRE_INTEGRATION=1`, which CI sets, they must fail instead.
