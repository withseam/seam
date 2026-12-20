# ADR 0032 — Capture is a one-shot CLI that Skills use

Status: accepted (#92). Replaces the Skill First capture delivery policy
recorded in #19 and #92, which was not an ADR. The first commands, the
configuration module and the `seam-capture/1` and `seam-diff/1` formats are
described in [the capture guide](../capture.md).

## Context

The capture studies (#92, #165, #168) found that turning an application's
behaviour into a Manifest starts with the same mechanical work every time:

- connect to the stores;
- find what exists within the allowed scope;
- read it without losing types or precision;
- keep the result;
- compare two results.

That work needs no judgment. Under Skill First, it lived in scripts bundled with
a Skill, and a CLI required evidence of a gap first. That arrangement has
three problems:

- Each Skill or project would repeat connection settings, value mapping and
  safety checks that the adapters already implement.
- People cannot run the same steps without an agent.
- The safety findings must hold on every run, not only when an agent follows
  instructions. Example: the #165 negative control showed that metadata
  discovery silently accepted a partial inventory after grants were narrowed.

The maintainers adopted a CLI. This ADR records the policy and its limits.

## Decision

1. **Capture. Declare. Resume.** The developer workflow has three steps:
   1. Capture the state before and after an operation with the CLI.
   2. Declare the intended state as an ordinary Manifest.
   3. Resume later scenarios from it through Setup and Verification.

2. **One-shot commands.** For example, `seam capture initial`,
   `seam capture inquiry-created`, then `seam diff initial inquiry-created`.
   - Each command is one process. It loads the configuration, checks the
     targets, reads, writes its result, releases its connections and exits.
   - There is no start/stop pair, session, daemon or server. Any two captures
     can be compared later.
   - Capture needs no Manifest, no test code and no AI. It does not depend on
     how the application was operated between captures.
   - The CLI prints text for people by default. A documented, versioned JSON
     form serves tools and agents; both get the same commands and the same facts.

3. **One store configuration.** The CLI reads the same store definitions that
   tests pass to `createSandbox`: adapters, connection settings and connection
   guard patterns. It defines no capture-specific connections.
   - Capture-only settings are optional and narrow: scope, exclusions and limits.
   - Users do not list the tables an operation will change.

4. **Capture is outside Core.** Verification never requires a capture, and a
   capture never changes a verdict.
   - A capture is not a Snapshot (DESIGN.md §10). It never serves as `before`
     and never supplies pins or carried values.
   - Captured values are observations of the system. They never become
     expectations unconditionally (DESIGN.md §1). A Manifest drafted from them
     is a proposal that a person reviews.

5. **Capture support starts in adapters, not in the store protocol.**
   `discover(resource, filters)` reads one declared resource exhaustively for
   matching. It does not cover:
   - enumerating the resource types inside a namespace;
   - reporting relations such as foreign keys;
   - reading several resources at one consistent point;
   - proving that the inventory is complete for the credentials used.

   Capture reuses each adapter's connection, target report (ADR 0017) and value
   mapping (ADR 0002). It adds the missing reads in the adapter package, first
   for the SQL dialects. A shared capture interface is introduced only when a
   second kind of store implements capture and the common shape is known.

   A configured store without capture support is reported as unsupported. It
   is never skipped silently. Its Setup and Verification are unchanged.

6. **Fail closed.** Capture runs the sandbox connection guard before its first
   read. It reads in a read-only transaction where the store has one, and
   checks the inventory against the permitted scope.
   - Each table or resource in a capture is complete, partial, unreadable,
     unsupported or excluded.
   - A diff that involves anything not complete is reported as uncertain. It is
     never reported as "no change".
   - Data that could not be read is never shown as data that does not exist.

7. **Endpoints only, starting with MySQL and PostgreSQL.**
   - A diff reports the net insertions, updates and deletions between two
     captures, together with the unchanged columns and related rows.
   - It does not report transient changes, causality or write order.
   - CDC and binlogs are not assumed. They remain an optional study (#170).
   - Stores are captured one after another, and each records when it was
     observed. Captures across stores are not simultaneous, and the CLI does
     not claim that they are.

8. **Local and bounded data.**
   - Captures are written under a local directory that the CLI keeps out of
     git. Reads are limited in rows and bytes.
   - Configured or detected secrets are not stored as plain values, and the
     machine-readable output does not pass them to agents.
   - Captures are deleted with the CLI. Nothing is uploaded.

9. **Responsibilities.**
   - **The CLI** does the deterministic work: connect, enumerate, capture, save,
     load, diff, report schema and types, and mechanically assist drafting
     Manifests.
   - **Skills or agents** make the judgments:
     - when to capture, and what the differences mean;
     - which values are fixed or generated, and which are references;
     - writing the Manifest and splitting the scenarios;
     - running Setup and Verification, and checking that later scenarios can
       resume.
   - **People** decide the business specification, review inferred
     expectations and approve intended changes. Observed behaviour is not the
     specification.

10. **Not planned.** A resident capture server or session, an MCP server, a
    CDC-based design, a GUI, a new Manifest DSL, an AI-only Core API, a
    guaranteed simultaneous snapshot across stores, fully automatic inference
    of the specification, and automatic updates of expectations.

## Consequences

- A new CLI package joins the lockstep release (ADR 0029). The SQL dialects
  gain the following, without changes to the core protocol:
  - table enumeration;
  - foreign-key and unique-key metadata;
  - a read-only consistent read on one connection;
  - privilege checks.
- Tests and the CLI must be able to load one store configuration. Today
  stores are built in test code, so the configuration needs a loadable home.
  Stores that need a live object, such as a Playwright `Page`, cannot be built
  by the CLI. They need an attach step of their own before they can be captured.
- The Skill First evaluation no longer gates the CLI. #171 evaluates the
  workflow, and its results can change the CLI's scope but not its adoption.
- Comparing a diff with verification coverage (ADR 0015) is a separate,
  later feature. Coverage holds no locations, so the first comparison is by
  resource type. Being mentioned in coverage does not mean being verified.
