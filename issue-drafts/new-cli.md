## Background

ADR 0032 adopts **Capture. Declare. Resume.** The first step is a CLI that captures the state of the configured stores in one-shot processes and compares any two captures. It replaces the Skill First capture policy in #92. Humans and agents use the same commands. This issue designs and builds the command surface, file format, safety checks and outputs. SQL capture itself is #165, and the shared store configuration is {{CONFIG}}.

## Goal

```console
$ seam capture initial
$ # operate the application in any way
$ seam capture inquiry-created
$ seam diff initial inquiry-created
```

Names are provisional. The UX must stay this simple.

## Requirements

- **One-shot.** Each command is one process: it loads the configuration ({{CONFIG}}), runs the sandbox connection guard (ADR 0017), reads, writes, releases connections and exits. There are no start/stop pairs, sessions, daemons or servers. Any two captures of compatible configurations are comparable later.
- **Independent of how state was produced.** Capture needs no Manifest, test code or AI.
- **Outputs.** Readable text by default. `--json` emits a documented, versioned schema with stable ordering for tools and agents. Exit codes distinguish success, an uncertain result (anything not complete) and errors.
- **Per-store status.** Each store, and each table or resource within it, is `complete`, `partial` (for example a row limit), `unreadable` (permission or read error), `unsupported` (no capture support, or an unsupported column type) or `excluded` (by configuration). A store the CLI cannot capture is listed as unsupported, never skipped.
- **Diff semantics.** Net INSERT, UPDATE and DELETE by primary key, including composite keys, using lossless values (ADR 0002). Changed rows show unchanged columns. Related rows are reachable through recorded foreign keys. Key changes appear as a delete plus an insert and are never inferred as an update. Keyless or duplicate rows are compared as a multiset and flagged. Schema differences between the two captures are reported. A diff touching anything not `complete` is uncertain and never prints "no change".
- **Time.** Each store records when its read started and ended. Stores are read one after another, and nothing claims simultaneity.
- **Storage and retention.** Captures go under a project-local directory (for example `.seam/captures/`), which the CLI keeps out of git by writing its own `.gitignore`. Existing names are not overwritten without `--force`. Commands list and delete captures. Nothing is uploaded.
- **Bounded reads.** Default row and byte limits per table and per capture. Exceeding one marks the table `partial`; data is never silently truncated.
- **Seed and large static data.** Rows present in both captures are unchanged context, not changes. Each diffed row is labeled by whether it existed in the earlier capture, as a fact for the reader. Who owns a row (application seed, shared catalog, external parent or scenario data, see the [ownership guide](https://github.com/withseam/seam/blob/main/docs/recipes.md#decide-what-setup-owns)) is left to the Skill and people. Large seed tables must neither break the limits silently nor require exclusion. A per-table digest-only mode records the key and a row digest without values. It still detects inserts, deletes and changes, but shows no values. Excluded tables stay listed as `excluded`, and their changes are unknown.
- **Sensitive data.** Configured redactions, and fields an adapter declares secret, are stored only as a keyed digest that supports equality, never as plain text. By default, `--json` omits or digests values that are not needed for structure. Showing values is opt-in. Credentials never appear in captures, logs or errors.
- **Mechanical drafting aid (P1, after the first release).** Emit typed TypeScript fragments for selected changed rows, using the existing typed handles. Every value is marked as observed. Interpretation stays with #167.

## Non-goals

Transient history, causality and write order; CDC or binlog (#170); production use; resident processes; GUI; MCP server; a new Manifest DSL; Core changes for capture; automatic expectation updates.

## Design questions to settle first

- **Command names and file layout.** One file per capture with per-store sections, plus a format version.
- **Running the guard without a Core change.** For example, verify an empty Manifest on the configured sandbox, or export the existing guard. Prefer no Core change unless that is unsound or obscure.
- **Connection release.** The store protocol has no `close()`. Process exit releases sockets. Decide whether adapters need an explicit close for clean exits.
- **Packaging.** A new lockstep package (ADR 0029), or a `bin` in an existing one. The packaging must work for TypeScript configuration files ({{CONFIG}}).
- **Redaction key.** Where the key for digests lives, and how two captures share it.

## Acceptance criteria

- [ ] An accepted design note (or ADR) settles the questions above.
- [ ] `capture`, `diff`, list and delete work end to end on MySQL and PostgreSQL in CI, with `SEAM_REQUIRE_INTEGRATION=1`.
- [ ] A wrong target is refused before any read. A read-only transaction is used. A permission-narrowed account produces `unreadable` or an inventory failure, never a smaller complete capture (the #165 negative control).
- [ ] Row-limit overflow, an unsupported column type and an unsupported store each produce an explicit status, and the diff reports uncertainty.
- [ ] Captures are ignored by git by default. Canary secrets never appear in captures, text output, `--json`, logs or errors.
- [ ] The text and `--json` outputs are stable under row order and repeated captures of identical data (byte-identical canonical output). The JSON schema is published like `docs/coverage.schema.json`.
- [ ] Documentation covers the Capture. Declare. Resume. workflow and its limits.

## Priority and dependencies

**P0** (`priority: top`). Product work. Depends on {{CONFIG}} for configuration loading. #165 implements SQL capture behind this surface, and both can be built together. Unblocks #167, {{COVERAGE}}, #169 and #171.
