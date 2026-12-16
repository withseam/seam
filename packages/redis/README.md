# @withseam/redis

Seam verifies native string keys on a standalone Redis or Valkey server.
The adapter requires `PEXPIRETIME` (Redis 7.0 or later, also available in
Valkey). CI runs against Valkey 8.1.6.

## Run the example

In a clean project, install the local `@withseam/core` and `@withseam/redis` tarballs
together using the [local build guide](https://github.com/withseam/seam/blob/main/docs/packages.md). The example also uses `@redis/client` to play the application.

```sh
npm install ./packages/withseam-core-*.tgz ./packages/withseam-redis-*.tgz @redis/client@^5.12.5
SEAM_TEST_REDIS_URL=redis://127.0.0.1:6379 node redis-cache.mjs
```

Copy [`examples/redis-cache.mjs`](https://github.com/withseam/seam/blob/main/examples/redis-cache.mjs) into the
project before running it. It creates a session fixture in a fresh test
namespace and verifies the application's update to its value.

## Scope and guarantees

| Feature                 | Support                                                                             |
| ----------------------- | ----------------------------------------------------------------------------------- |
| Setup                   | Creates the named key with `SET NX`, with an optional absolute expiry.              |
| Identity                | `key`, a well-formed Unicode string, within one configured namespace.               |
| Value                   | `Bytes`. Encode text as UTF-8 before declaring it.                                  |
| Expiration              | `expiresAt` is a millisecond-exact `Instant` or `null` for a persistent key.        |
| Discovery               | Reads only explicitly named keys. Use a literal key or a previously bound location. |
| `complete` and `absent` | Each scope must name its concrete key.                                              |
| Cleanup                 | Unsupported for native Redis strings.                                               |

The configured `namespace` is one ASCII component using letters, digits,
dots, underscores or hyphens, starting with a letter or digit. A logical
`key` of `session` in namespace `app-test` addresses the physical Redis key
`app-test:session`. Use the same prefix in the application. The sandbox
connection guard checks the configured endpoint and namespace. `close()`
releases the adapter's dedicated connection.

`expiresAt` holds the server's observed absolute deadline, which stays
comparable as time passes. `null` or omission during setup creates a
persistent key. Sub-millisecond deadlines and timestamps outside the signed
64-bit millisecond range are rejected. A key that expires before fixture
readback makes setup fail.

Verification reads each key's bytes and expiry in one Redis transaction. A
missing reply counts as absence only when both commands say the key is
missing. Connection failures and a key holding a different Redis type are
errors. Different keys are read in separate transactions.

Cross-store references work when the Redis key can already be read. For
example, a named cache key can take its bytes from a database row, and a row
can reference that cache key or its value. Discovery needs a concrete key,
so resolving a live key reference without a `before` location is out of
scope. Namespace scans, other Redis data structures, cluster routing and
automatic cleanup are also outside this scope. Identical bytes and expiry on
a reused key cannot establish ownership of the original insertion.
