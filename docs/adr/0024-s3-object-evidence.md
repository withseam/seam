# ADR 0024 — S3 object reads use buckets and conditional requests

Status: accepted (#48).

## Context

S3 lists keys and ETags but returns bytes and user metadata on object reads.
An adapter must read every page, and a failed GET must remain an error.
Passing after a prefix listing missed an object would break absence and
completeness.

## Decision

- Use the AWS S3 SDK in `seam-s3`. The resource's location is its bucket and
  key. Discovery requires a concrete configured bucket and reads every
  `ListObjectsV2` page. An exact key may narrow the listing and filters the
  resulting keys by exact equality.
- A GET uses the listed ETag as `If-Match` and checks the returned validator
  and length. The ETag is an opaque conditional-request token. The adapter
  compares bytes and metadata with ordinary Seam values.
- Setup sends `If-None-Match: *` and reads the created object back. A compatible
  service must honor these preconditions. A reported object that disappears
  or changes its validator during discovery fails the run.
- Content-Encoding is refused. Object cleanup is unavailable: the location
  and ETag alone cannot establish ownership of the original insertion.

## Consequences

CI exercises these operations against RustFS. The adapter requires isolated
test state for a stable result across a listing and its object reads. The
test evidence covers RustFS and does not establish backend compatibility
beyond the exercised service and operations.
