# ADR 0032 — Build exact text from live field references

Status: proposed. Extends the expressions in ADR 0001 under ADRs 0011, 0013 and 0018.

## Context

A stored path can identify which of two otherwise identical parents was
selected. A rule sampled with yesterday's ID would carry the wrong path.
A check after verification can be too late if neither parent is bound.

## Decision

Use `expr.concat` with literal strings and explicit field references.
Render strings verbatim and bigint and safe integer values in decimal.
Reject unsupported types without printing the input. With dynamic schemas
an unsupported value in the initial candidate domain is an error, even if
another candidate would work. A missing field cannot supply a value.

Extract dependencies for the existing planner. Setup renders after observing
the inputs. Verification renders forward in the same assignment as the
destination, including scopes. Substitute carried events as usual and keep
persistent references live across `before`. Report the field as a reference.
Fold text without references into a literal.

## Consequences

The existing search branches on referenced values. Direct equality pruning
cannot compare an input to the rendered string. Different inputs can yield
the same text, so keep all solutions when deciding identity. A wider search
may exhaust the budget and remain inconclusive. Require complete discovery
or refuse the plan. Keep the cycle check, including self references (#173).

No inverse parsing, escaping, callbacks, computed member names or sampled
suffixes. Applications decide their encoding and delimiters. Use a helper
when all inputs are known before defining the manifest.
