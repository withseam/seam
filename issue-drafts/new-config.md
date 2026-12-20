## Background

The capture CLI ({{CLI}}, ADR 0032) must reuse the stores that tests already configure: the same adapters, connection settings and connection guard patterns. There must be no second, capture-only connection configuration. Today, stores are built inside test code, for example:

```ts
const dialect = postgresDialect({ connectionString: databaseUrl })
const seam = createSeam({
  stores: { db: sqlStore({ dialect, tables: await dialect.introspect(TABLES) }), mail },
})
```

A separate process cannot load test code, so the configuration needs a home that both can import.

## Findings

- Most adapters are built from plain settings: MySQL and PostgreSQL URIs, SQLite, Redis (`url`, `namespace`), S3 and GCS (`buckets`), Mailpit (`url`), and Firestore and Firebase Auth (`url`, `projectId`). Drizzle binds a schema module to a dialect. None of them needs a live client at definition time. The pools connect lazily.
- The Playwright stores (`playwrightStore`, `runtimeStore`) need a live `Page`. The CLI cannot build them from settings. Capturing them needs an attach step (#169).
- `createSandbox({ name, stores, targets })` already takes everything the guard needs. `SandboxOptions` is a public type.
- SQL table lists are partly test-specific: `introspect(TABLES)` needs table names in advance. Capture enumerates tables within the connected database itself (#165), so the table list is not part of the shared configuration that capture depends on.

## Proposal to validate

The smallest option needs no new API. A project module (for example `seam.config.ts`, overridable with `--config`) default-exports an async function that returns `SandboxOptions`. Tests call `createSandbox(await config())`, and the CLI calls the same function. A `defineConfig` helper is added only if typing or validation needs it.

Questions:

- **Loading TypeScript.** Node 22.18+ strips types natively, but not path aliases, extensionless imports or decorators. Should the CLI rely on native loading, ship a loader, or require JavaScript or compiled output?
- **Environment variables and secrets.** The module reads them as tests do. The CLI never prints them.
- **Per-test variation.** Isolated databases per worker, and stores that need a `Page`. These must not force tests into a shape they do not need.
- **Capture-only settings.** Scope, exclusions, redactions and limits stay optional and separate from connections.

## Non-goals

A new configuration language; capture-specific connection settings; changing `createSeam` or `createSandbox` unless loading proves impossible otherwise; configuring the browser.

## Acceptance criteria

- [ ] A documented configuration form used unchanged by an example test suite (parking-flow) and by the CLI, with no duplicated connection settings.
- [ ] The guard patterns from the configuration apply to the CLI. A configuration that allows no test target is refused before reads.
- [ ] A store that cannot be built by the CLI fails with a clear message naming it.
- [ ] A recorded decision on TypeScript loading, tested on the supported Node versions.

## Priority and dependencies

**P0** (`priority: top`). Product work. Blocks {{CLI}} and #165 end to end. The design can be settled in parallel with them.
