# ADR 0021 — SQLite through the relational adapter

Status: accepted (#52).

## Context

SQLite can run a real fixture and verification in process. Its dynamic
storage classes and its primary key rules differ from MySQL and PostgreSQL.
A database driver's implicit conversion can also lose information. Node 22,
for example, can truncate SQLite TEXT at a NUL byte while the full value is
still stored in SQLite.

## Decision

- `seam-sql/sqlite` uses the built-in `node:sqlite` driver. It supports Node
  22.13 or later in the Node 22 line and Node 24, with no driver dependency.
  SQLite reuses the SQL adapter and the Core's contract semantics.
- The dialect works on ordinary or strict tables in the main database. It
  qualifies table references with `main`, so another schema cannot shadow
  those tables. It uses the same identifier subset as the other SQL dialects.
- Introspection supports declared `INT`, `INTEGER`, `REAL`, `TEXT` and `BLOB`.
  Their Seam types are bigint, number, string and Bytes, with nullability
  read from SQLite. A hand-written schema may use number for integers in
  JavaScript's safe integer range. Date and time strings are plain TEXT.
  Unsupported types and storage values are refused.
- Statements read integers as bigint. TEXT is read as bytes and decoded
  strictly as UTF-8 without stripping a byte order mark. Columns that
  actually hold another storage class are refused. The dialect requires a
  UTF-8 database.
- Each table needs a declared, non-null primary key. Introspection keeps
  the column order of composite keys. A true `INTEGER PRIMARY KEY` rowid
  alias is generated even without `AUTOINCREMENT`. Columns with database
  defaults or generated expressions are also marked generated.
- Setup uses `INSERT OR ABORT` so an existing row cannot be replaced by a
  table's conflict policy. SQLite's `RETURNING` observes the row before
  AFTER triggers. The dialect reads the final row by its exact key inside
  a savepoint before returning it. If that row cannot be read back, the
  insert is rolled back. A savepoint leaves transactions opened by the
  caller under the caller's control.
- Foreign key enforcement is enabled. In-memory databases have in-process
  targets. File databases report the main database's path and basename to
  the sandbox guard, which evaluates the basename for the default policy.
  A file is opened lazily after a guarded run accepts the resolved target.
  The first open refuses a changed canonical path, including after an earlier
  run cached target approval without using the database.
  Direct dialect APIs such as introspection and `database` access are outside
  the sandbox guard.

## Consequences

The same adapter performs setup and exhaustive scoped verification with
SQLite. The relational conformance suite runs in memory in both CI Node
jobs with no service or environment variable. SQLite's native value mapping
does not infer boolean, decimal, JSON or time semantics from affinity or
from the content of a cell.
