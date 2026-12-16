# ADR 0017 — Connection guard

Status: accepted (#38). Extends the adapter protocol of ADR 0006.

## Context

A setup writes wherever its adapters point. One wrong environment variable, such as `DATABASE_URL` pointing at a shared or production database, makes a test run seed real data. A verification against the wrong target reads data it should not see and can copy it into failure messages.

A loopback address is not evidence of a test target. Cloud SQL Auth Proxy, an SSH tunnel or `kubectl port-forward` make a production database answer on `127.0.0.1`. The host is the least reliable part of a target's identity. The database, project or bucket the adapter actually uses is more telling.

## Decision

1. **Every adapter reports its target.** `StoreAdapter.target(): Promise<StoreTarget>` is a required member of the protocol:
   - `{ kind: "memory" }` for a store that lives in the process and reaches nothing outside it.
   - `{ kind: "external", system, endpoint, names }` for anything else:
     - `system` is the adapter's label, such as `"postgresql"` or `"gcs"`.
     - `endpoint` is where the client is configured to connect (host and port, or a URL origin). It is never resolved.
     - `names` is every namespace the adapter can read or write: a database, a project and database, buckets. Where the server can report it, the adapter asks the server (SQL `current_database()` / `DATABASE()`) rather than trusting its configuration.
   - An empty `names` list means the adapter cannot identify what it touches.

2. **The sandbox decides, with one generic policy.** `createSandbox({ stores, targets })` and the shorthand `createSeam({ stores, targets })` take a list of patterns `{ system?, endpoint?, names? }`. Each property is a string, matched exactly, or a regular expression.
   - A target is allowed when it is a memory target, or when at least one pattern matches it.
   - A pattern matches when every property it gives matches. `names` matches only when the target has names and every one of them matches.
   - The core knows no database or cloud product. Adapters supply the descriptions, and the policy only compares them.

3. **The default policy is `[testTargets]`**: `{ names: /(?:^|[^a-z0-9])tests?(?:[^a-z0-9]|$)/i }`. Every namespace must contain `test` or `tests` as a separate word, as in `seam_test`, `app-test` or `test`.
   - Local test databases named this way need no configuration.
   - A production database reached through a local proxy is refused, whatever the host.
   - Endpoints play no part in the default.

4. **Unidentified targets are refused by default.** An external target with no names, such as a MailPit mailbox or a MySQL connection without a selected database, passes only an explicit pattern that does not require names, for example `{ system: "mailpit", endpoint: "127.0.0.1:8025" }`. `targets: [{}]` allows everything; it is a visible opt-out, never a default.

5. **Scope.** Before its first read or write, every setup and every verification on a sandbox checks all of the sandbox's stores. The result is cached for the sandbox, whether it succeeded or failed. A refusal caused by a transient error, such as a database that is still starting, needs a new sandbox.
   - A verification is checked too: its verdict would be meaningless, and its failures could expose real data.
   - A future cleanup (#13) runs through the sandbox and is checked in the same way.
   - Helpers an adapter offers outside Seam, such as `clear()`, are not covered.

6. **What this is not.** The guard catches configuration mistakes. It does not replace separate credentials, IAM roles or network isolation for test environments. A target can misreport itself, and a production namespace can be named like a test one. Not covered:
   - a connection that changes namespace after the check, for example a `USE other_db` run on a pooled MySQL connection through `dialect.query`;
   - a host name that resolves to different servers over time;
   - requests whose target a credential decides rather than the configuration, such as a Firebase API key of another project.
   - A pattern without `names` allows every namespace at its system and endpoint. That gives up the main protection, so it is meant only for targets that have no names. To allow a named target that is not test-named, list its exact names: `{ system: "postgresql", names: ["app_dev"] }`.

## Consequences

- Third-party adapters must implement `target()`. One that cannot identify its namespaces returns an empty list, and users allow it explicitly.
- The GCS adapter takes the buckets it may touch (`buckets`) and refuses any other, so its names are known.
- A refused run throws before any read or write of state by Seam. Only the adapter's own identification query, if any, runs first. The error names the store and its target. It suggests the exact names for a named target, and an endpoint pattern only for a target without names.
