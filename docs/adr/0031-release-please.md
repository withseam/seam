# ADR 0031 — Version and trigger releases with Release Please

Status: proposed. Amends ADR 0030's release path; its dist-tag rule and
approvals stand.

## Context

A release needed a hand-written version bump pull request, hand-written
notes, and a manually started Release run followed by a manual tag and
GitHub release. Each step repeated information the repository already had.

## Decision

Release Please keeps one release PR for the lockstep version of all ten
packages. It reads Conventional Commits PR titles, which a `PR title` check
enforces, and squash merges use the PR title as the commit. Below 1.0,
breaking changes bump the minor version, as ADR 0030 requires.

Merging the release PR makes the Release workflow tag `seam-vX.Y.Z`, create
the GitHub release, wait for main CI on that commit, then build, audit and
stage as ADR 0030 describes. Building and staging require the tag
to point at the built commit, so npm and the tag cannot name different
sources. The deployment approval and
npm's 2FA approval gate every package. The maintainer readback before npm
approval is optional; the public check after publication compares the
same bytes without the maintainer's npm session.
Manual runs remain for recovery on the same commit.

Release Please runs with a GitHub App token owned by `withseam`, because a
pull request opened with `GITHUB_TOKEN` does not trigger the required CI.
The App can write contents, pull requests and issues but has no npm access.

`0.2.0` was the first release through this path, pinned with
`release-as` until it shipped.

## Consequences

- The GitHub release and tag appear before the npm packages are approved.
- The changelog for `0.2.0` lists only the entries its PR supplied through
  a commit override. The GitHub release uses `docs/X.Y.Z-notes.md` when
  present.
- Betas are not produced by this path.
- The App's private key is a repository secret that can push to branches
  allowed by branch protection.
