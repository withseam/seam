# Writing a Seam store adapter

An adapter connects Seam to one kind of store. It does **I/O and value
mapping only**: it writes resources, finds them, and converts store values to
and from `SeamValue`. It never evaluates rules, compares values or decides
identity; the core does all of that, the same way for every store
(DESIGN.md §4, ADR 0006).

## The protocol

Store adapters use the protocol types from `@withseam/core`. The
`@withseam/core/adapter` entry provides `toSeamValue` to normalize input,
`valueKind` for representation checks, and `valueEquals` for lossless
round-trip checks. Core remains responsible for evaluating contract fields,
references and scopes.

```ts
interface StoreAdapter {
  readonly resources: Readonly<Record<string, ResourceSpec>>
  target(): Promise<StoreTarget>
  materialize(
    resource: string,
    values: StoreRecord,
    recordOwnership?: (token: object) => void,
  ): Promise<StoreRecord>
  discover(resource: string, filters: readonly Filter[]): Promise<StoreRecord[]>
  checkSecret?(
    resource: string,
    location: StoreRecord,
    field: string,
    value: SeamValue,
  ): Promise<boolean>
  cleanup?(resource: string, token: object): Promise<OwnedCleanupOutcome>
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
| `kind` / `occurredAt` | `event` for things that happen (messages, published events), with the name of their time field. Verification considers events in the run's window and excludes recorded fixture events for the registration. |
| `secrets`             | Fields the store accepts but never returns (passwords). Implement `checkSecret`.                                                                                                          |
| `capabilities`        | Required declaration of fixture writes, discovery limits and optional cleanup. |

For example, an object store that can only list a specific bucket declares:

```ts
const objects = {
  key: ["bucket", "name"],
  capabilities: { setup: true, discover: { partition: ["bucket"] } },
} satisfies ResourceSpec
```

Use `discover: "all"` for unfiltered reads, or `false` when discovery is
unavailable. Fixture setup also needs readback. A partitioned scope must
declare concrete values for its partition fields. An entry anchored by a
previous snapshot or fixture write can use that recorded key. Within a read
it supports, the adapter must return a superset of all candidates or throw.

The default kind, `persistent`, describes state read as it exists now, even
when the state lasts only as long as a page. Set `capabilities.setup: false`
for an observation-only resource. Setup refuses such entries before fixture
writes. A resource that cannot be read back cannot be used for ordinary
fixture setup.

For an event, set `occurredAt` to the name of a field whose records return an
`Instant`. Verify events
with the application's test window, using a dedicated backing store or
namespace. Register each physical event source once and share that sandbox
across scenarios. Fixture-event exclusion is keyed by the registered store
and resource. The guard refuses overlapping physical storage claims before
the first run (ADR 0027).

### `target`

Say what the adapter is connected to, for the sandbox's connection guard
(ADR 0017). Return `{ kind: "memory" }` only for a store that lives in the
process. Otherwise return `{ kind: "external", system, endpoint, names, storage }`:

- `system`: a short label, such as `"postgresql"`.
- `endpoint`: where the client is configured to connect, as written. Do not resolve it.
- `names`: every namespace the adapter can read or write, such as a database, a project or buckets. Ask the server when it can tell (`current_database()`), rather than repeating the configuration. Return an empty list if you cannot identify them; users then allow the target explicitly.
- `storage`: claims for the full physical read and write scope. Use the same
  opaque domain object or stable domain string for adapters that share a
  backing store. Declare one partition per physical table, bucket or
  equivalent. Add a prefix if only that part of the partition is accessible.
  A missing prefix claims the entire partition. External stores with
  resources need at least one claim. In-process stores can also supply
  claims when multiple adapter objects can wrap the same storage. Keep
  claims disjoint and stable for the lifetime of the registration. Omit credentials
  (ADR 0027).

The guard catches configuration mistakes. It does not replace separate
credentials for test environments.

A wrapper around an adapter (for metering, fault injection) must forward
`target()` unchanged.

### `materialize`

Write one resource and return it **as stored**, generated fields included.
Setup compares every value it wrote with what you return. If the store keeps
a different value, setup fails, so return the truth rather than the input.

### `cleanup`

Declare `capabilities.cleanup: true` for persistent resources that can atomically
delete a setup-owned insertion without side effects on other resources.
Call the optional `recordOwnership` callback once after a proven creation,
before any later lookup or conversion can fail. The token belongs to this
adapter and identifies a particular insertion, even if another resource
later exists at the same location. Adapters that overwrite existing data or
only know the key omit the capability.

Implement `cleanup(resource, token)` with an atomic ownership precondition.
Return `"deleted"` after deleting the original insertion, `"gone"` after
proving that it is absent, or `"not-owned"` when ownership cannot be proved.
An I/O failure rejects and can be retried. A wrapper that declares cleanup
forwards both the ownership callback and the conditional operation. See
[ADR 0020](./adr/0020-setup-owned-cleanup.md).

### `discover`

Return the resources that match **at least** one filter. A filter is a
conjunction of equalities on concrete values. An empty filter means
"everything". You may return more than asked: drop any filter term you
cannot evaluate exactly (JSON equality, single-precision floats). The core
re-checks every constraint. You must never return fewer.

If a filter cannot be served at all, throw a clear error. For example,
`@withseam/gcs` needs a bucket. Never return an empty list for it.

### `checkSecret`

Answer whether the resource at `location` holds `value` in a secret field.
`@withseam/firebase` signs in with the password.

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
over text where their own conversion would lose information; see `@withseam/sql`.

## Verifying an adapter

Run the conformance kit from `@withseam/core/testkit` against your store. It
checks the guarantees of DESIGN.md §3 with generated manifests:

- round trip, mutation and removal detection
- order independence
- observations as facts
- injectivity, no guessing
- complete scopes
- sandbox isolation
- fixture cleanup and preservation of application data for resources declaring cleanup

```ts
import { describe, test } from "vitest"
import { conformanceSuite } from "@withseam/core/testkit"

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

For a resource with a different shape, use `resourceConformanceSuite`.
It checks setup and observations, detects a changed value, and checks
absence and exact completeness before and after writes to the backing store.
It checks that whole-resource discovery works or reports the required
partition fields as declared.
For events, the suite uses a time window and checks that application
verification excludes events created during setup.

```ts
import { describe, test } from "vitest"
import { resourceConformanceSuite } from "@withseam/core/testkit"

resourceConformanceSuite(
  "my object store",
  {
    store: () => adapter,
    resource: "objects",
    where: { bucket: "seam-test" },
    fixture: { bucket: "seam-test", name: "sample", contents: "hello" },
    changed: { contents: "changed" },
    extra: { name: "extra" },
    insert: writeObjectDirectly,
  },
  { describe, test },
)
```

Use a test runner hook to start each case with an empty scope, and write
through the backing service in `insert`. The suite exercises generated
fields declared by the adapter when the fixture leaves them out.

Integration tests must skip only when their service is not configured.
Under `SEAM_REQUIRE_INTEGRATION=1`, which CI sets, they must fail instead.

## What an adapter must never do

Each of these turns "cannot tell" into an answer, so a verification can pass
on state it never read. Each was found in a bundled adapter and is now tested
there:

- **Return fewer resources than match.** Read every page and refuse a read the
  store cannot complete. MailPit refuses a full mailbox, which may have pruned
  messages, and listings with inconsistent counts, offsets or IDs. Keep the
  mailbox isolated during verification because MailPit uses offset pagination
  without a consistent snapshot across requests.
- **Turn an error into an empty result.** A failed read, an unknown field or
  a column missing from the result throws; it is never `NULL` or "not found".
- **Lose information.** A value is read exactly or refused: JSON numbers a
  double cannot hold, doubles printed with too few digits, bytes the transport
  transcoded (GCS objects with `Content-Encoding`).
- **Answer a secret check it cannot decide.** Only a definite mismatch is
  `false`; anything else (a disabled account, a rate limit) throws.

## Bundled adapters

|                                 | memory                                           | @withseam/sql (MySQL, PostgreSQL; @withseam/drizzle schemas)                                                                      | @withseam/mailpit                         | @withseam/gcs                                                | Firestore (@withseam/firebase)                                                    | Firebase Auth (@withseam/firebase)                                  |
| ------------------------------- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | ------------------------------------------------------- | ---------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Setup (materialize)             | yes                                              | yes                                                                                                                     | yes (sends mail)                     | yes                                                     | yes                                                                          | yes                                                            |
| Verification (discover)         | yes                                              | yes                                                                                                                     | yes                                  | yes                                                     | yes                                                                          | yes                                                            |
| Identity                        | key fields                                       | primary key (composite allowed)                                                                                         | id                                   | bucket + name                                           | id                                                                           | uid                                                            |
| References, also across stores  | yes                                              | yes                                                                                                                     | yes                                  | yes                                                     | yes                                                                          | yes                                                            |
| `complete` / `absent`           | yes                                              | yes                                                                                                                     | yes (window)                         | yes, within a bucket                                    | yes                                                                          | yes                                                            |
| Removal checks                  | yes                                              | yes                                                                                                                     | no (events cannot be removed)        | yes                                                     | yes                                                                          | yes                                                            |
| Event window                    | when declared as event                           | no events                                                                                                               | yes                                  | no events                                               | no events                                                                    | no events                                                      |
| Setup cleanup                   | owned persistent resources with insertion tokens | unsupported                                                                                                             | unsupported                          | unsupported                                             | unsupported                                                                  | unsupported                                                    |
| Target names (connection guard) | in-process, always allowed                       | the database the server reports                                                                                         | none: allow explicitly               | the configured `buckets`; others refused                | `projects/<id>/databases/<db>`                                               | `projects/<id>`                                                |
| Kinds                           | persistent, event                                | persistent                                                                                                              | event (`created`)                    | persistent                                              | persistent                                                                   | persistent                                                     |
| Unfiltered scan                 | yes                                              | yes                                                                                                                     | always lists everything              | needs a bucket                                          | full listing                                                                 | always lists everything                                        |
| Filter pushdown                 | exact                                            | equality, OR of ANDs, `IS NULL`; never on JSON or single-precision floats                                               | none (core filters)                  | bucket, name prefix                                     | `id` (direct read)                                                           | none (core filters)                                            |
| Pagination                      | none needed                                      | none needed (no `LIMIT`)                                                                                                | every page; refused at `maxMessages` | every page                                              | every page                                                                   | single query; refused at `listingCap` (production caps at 500) |
| Secret check                    | no                                               | no                                                                                                                      | no                                   | no                                                      | no                                                                           | password, by signing in                                        |
| Values                          | every kind                                       | number, bigint, decimal, string, boolean, bytes, JSON (lossless or refused), instant, local date-time, local date       | string, JSON arrays, instant         | bytes, string, JSON metadata, bigint size, instant      | null, boolean, int64 as bigint, double, string, bytes, timestamp, map, array | string, boolean, instant                                       |
| Time precision                  | as written                                       | from the schema (MySQL truncate or either, PostgreSQL round)                                                            | milliseconds                         | microseconds                                            | microseconds                                                                 | milliseconds                                                   |
| Generated keys                  | counter                                          | identity / `RETURNING`; MySQL: one auto-increment key, otherwise refused                                                | id, messageId, created               | contentType, metadata, size, generation, created        | id                                                                           | uid, emailVerified, disabled, createdAt                        |
| Refused                         | —                                                | unsupported column types, tables without a primary key, single-precision float keys, a column named `__proto__` (MySQL) | —                                    | objects with `Content-Encoding`; reads without a bucket | a field named `id`; references and geo points                                | fields beyond the listed ones; a disabled user's password      |

The generated conformance suite runs on Memory, MySQL, PostgreSQL and SQLite.
The shared resource suite also covers GCS, Firestore, Firebase Auth, Mailpit,
Redis or Valkey, S3 with RustFS, and Chromium browser storage. Runtime
Bridge tests exercise registered projections in real Chromium. The suites
also cover store-specific behavior.

Redis and Valkey support direct key discovery, byte strings and observable
absolute expiry. Every completeness or absence scope must name its key.
See the [Redis adapter guide](../packages/redis/README.md) for its direct-key
capability, connection guard, and runnable example.

`@withseam/gcs` writes bytes and metadata together using a create-only
generation precondition. Setup refuses a live object at the same key.
Discovery validates list pages, uses [preconditions](https://docs.cloud.google.com/storage/docs/request-preconditions)
to match the live object's generation and metageneration against the listed
values, and checks the downloaded byte count. It checks the revision headers
on the media response and reads live metadata again when either header is
missing. A failed or incomplete read cannot establish absence or completeness.

[`@withseam/s3`](../packages/s3/README.md) uses bucket-scoped discovery and content
readback. It runs the same resource suite with a pinned RustFS server. It
checks complete and absent scopes within a configured bucket, reads all list
pages and refuses encoded content and incomplete reads. Cleanup is unavailable.

Firebase Auth refuses a listing that reaches `listingCap`. Configure an
integer from 1 to 500 (the default). The service may report only the capped
count, so that count cannot establish that every user was read.

Firestore accepts collection paths such as `projects/team/tasks`, where
collection and document IDs alternate. Invalid paths and document IDs are
refused before the adapter sends a request. Firestore's direct read by id
answers 404 both for a missing document and for a missing database;
@withseam/firebase lists the collection once before trusting a 404, so a misnamed
`database` fails instead of reading as absent.

### SQL connection addresses

MySQL and PostgreSQL dialects take TCP URLs with a network host. The optional
port defaults to 3306 or 5432 respectively. Specify the host and any custom
port in the URL authority. PostgreSQL query parameters that override the
endpoint and MySQL socket or stream overrides are rejected so the driver and
sandbox guard agree about which target the connection uses.

### SQLite

Import `sqliteDialect` from `@withseam/sql/sqlite`. Its default is an in-memory
database with no external service. The same connection is available as
`dialect.database` for application queries. The dialect requires Node 22.13
or later in the Node 22 line or Node 24, and a UTF-8 database.

| Capability | SQLite support |
| --- | --- |
| Setup and verification | Persistent tables in the main database, with exhaustive discovery |
| Identity and removal checks | A declared non-null primary key, including composite keys |
| Generated values | Rowid aliases, database defaults and generated columns |
| References, completeness and absence | Supported, including references to and from other stores |
| Values | `INT` and `INTEGER` as bigint, `REAL` as number, `TEXT` as string, `BLOB` as Bytes, and NULL for nullable fields |
| Unsupported | Ambiguous or other affinities, implicit temporal or decimal mapping, event windows and secret fields |

Use `sqliteDialect({ path })` for a file database. The sandbox uses the
filename for its default test-target policy and reports the full path.
After each insert, Seam reads the row the database actually stored inside
a savepoint, including changes made by AFTER triggers. A trigger that
moves the row's primary key causes the insert to roll back.

The [SQLite example](../examples/sqlite/README.md) runs without Docker.

### Playwright

`@withseam/playwright` uses Playwright 1.66 and Chromium. Pass the active Page, its
exact HTTP(S) origin, and a key prefix such as `seam-`. The origin is the
adapter's connection target. Allow the endpoint explicitly for local
origins without a test hostname. Use a fresh browser context per test.

| Resource | Setup and verification scope |
| --- | --- |
| `cookies` | Host-only, unpartitioned cookies at `/` in the Page's browser context. Cookie attributes include `httpOnly`, `secure`, `sameSite` (`null` when omitted) and `expires` (Unix seconds or `-1` for a session cookie). |
| `localStorage` | The Page's origin in its browser context. Other tabs at that origin in the same context share this storage. |
| `sessionStorage` | The Page's origin in that tab. |

All three resources use `name` as their key and support setup, discovery,
removal verification, `complete`, and `absent` within the prefix. Setup
inserts missing keys and refuses to replace an existing key. Cookies at
other paths are outside the resource. A parent-domain cookie or any
partitioned cookie, including one with an opaque partition, causes a read
error if it matches the host, root path and configured prefix.
Cookie scope is host-based, so ports do not isolate cookies. The adapter
checks the current document's origin for every Web Storage operation.
Dispose of the test context to clean up its browser state.

Chromium can evict unrelated cookies when a domain's cookie limit is
exceeded. Setup conservatively refuses a cookie insert when the context
already contains 180 cookies across all domains, paths and namespaces.
Use a fresh context and finish application activity that writes cookies
before running setup. [Chromium cookie limits](https://chromium.googlesource.com/chromium/src/+/main/net/cookies/cookie_monster.cc)

Cookie values are secret. Web Storage values are secret by default. If the
entire Web Storage prefix contains non-secret data, set
`exposeWebStorageValues: true` to make its values available to references,
observations and diagnostics. Secret values can be checked with literals.

IndexedDB, OPFS and in-memory application stores are outside the adapter's
scope. Playwright can capture IndexedDB in a context snapshot, but restoring
it to an existing context can clear unrelated browser state. Use a fresh
Playwright context if you need the snapshot workflow.
[Playwright BrowserContext storage state](https://playwright.dev/docs/api/class-browsercontext#browser-context-storage-state)

The [Playwright example](../examples/playwright-browser-state/README.md) runs
against Chromium. The shared resource conformance suite also runs against
all three browser resources in CI.

### Application runtime state

Use `runtimeStore` from `@withseam/playwright/runtime` to observe projections that
the app registers from a test-only entry point with `installRuntimeBridge`
from `@withseam/playwright/runtime-bridge` (ADR 0026). A projection defines
`read()` and may define `restore(fields)`. Enable setup only for projections
with restoration. Keep credentials and tokens out of the projected fields.

Runtime projections are current state. The adapter discovers the single
registered projection for each resource type and reports its generated
`runtimeId` key. Setup calls the app's restorer and verifies the readback.
The app controls when its state is ready and what applying the fixture
does; the bridge does not wait for application-side effects to settle.
Bind after initialization or hydration. A reload requires a fresh adapter
and sandbox. Each registration covers one Chromium document and plain JSON
data.

See [Pinia and Zustand](../examples/runtime-bridge/README.md) and
[Nuxt after hydration](../examples/runtime-nuxt/README.md) for the test-only
entry points and production build checks.
