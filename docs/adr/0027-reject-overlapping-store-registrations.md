# ADR 0027 — Reject overlapping store registrations in one sandbox

Status: accepted (#43). Extends ADR 0010 §4 and ADR 0017.

## Context

An event location and the all-different assignment are keyed by registered
store and resource names. Registering the same physical Mailpit inbox twice
gave fixture mail a second identity that could count as application evidence.
Two SQL adapters wrapping one SQLite table let one row satisfy two entries.

## Decision

Adapters report physical storage claims as part of the target check. A claim
consists of a domain, a partition and optionally a key prefix. A domain can
be an opaque in-process object or a stable string. Equal domain and partition
claims overlap when they cover the same or nested prefixes. A claim with no
prefix covers the whole partition. Claims describe the registration's complete
read and write surface and must remain stable for its lifetime.

The sandbox refuses overlapping claims within and between registrations
during guard initialization, before any fixture write or evidence discovery.
This preserves the existing
location keys, event ledger and assignment solver. External adapters with
resources must report claims. Separate instances of an in-process adapter can
use distinct opaque domains. A wrapper must forward the wrapped target's
claims. Do not include credentials in a domain.

SQL declares claims per physical table. In-memory SQLite uses a
connection-local identity. File SQLite reports its canonical path and, for
existing files, device and inode. PostgreSQL uses resolved relation IDs and
MySQL applies identifier case rules. Mailpit claims an inbox; object stores
claim buckets. Browser storage uses its actual context or tab, browser
partition and configured prefix. Runtime projections use the connected
document's instance identity and registered projection names.

## Consequences

- One sandbox can combine disjoint tables, databases, buckets, Redis
  namespaces, browser contexts and key prefixes.
- Claims are adapter evidence. They cannot prove that separately configured
  network endpoints, proxies or distinct application projections never reach
  the same data. Use each physical resource in only one registration. The
  guard does not provide a distributed lock, cross-process alias detection
  or provenance across different sandboxes.
- The guard reports logical registration names on overlap, without exposing
  domain values or credentials.
