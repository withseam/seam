# ADR 0030 — Release 0.2.0 on the latest dist-tag

Status: proposed. Supersedes the beta-only dist-tag in ADR 0029; the
lockstep package set, the source tag and the review artifact stand.

## Context

ADR 0029 started the `@withseam` packages at `0.2.0-beta.0` on the `beta`
dist-tag and reserved `latest` for a stable release. The beta is public. npm
staged publishing left `latest` on its `0.0.0-stage` placeholder, so
`npm install @withseam/core` without a version installs an empty stub.

Seam keeps no backward compatibility (ADR 0008). A stable `0.x` version
does not promise compatibility either: under semver, a later minor version
may change the API.

## Decision

Release `0.2.0` from main as the first stable version of all ten packages.

The version decides the dist-tag. `X.Y.Z` goes to `latest`. `X.Y.Z-beta.N`
goes to `beta` and never moves `latest`. Other prerelease forms are
rejected. The packer writes the tag into each archive's `publishConfig`, and
the audit, staging and public checks require the same tag.

Stable releases use the staged path: one Release workflow run builds and
audits the artifact, then stages it with stage-only Trusted Publishing
after a protected deployment approval, followed by maintainer readback and
npm 2FA approval. A breaking change after `0.2.0` takes a new minor version.

The project has one maintainer, so the staging job accepts a human
approval of the `npm-release` deployment from the person who dispatched
it. The deployment approval stages only that run's artifact, whose digest
the stage job checks. Before npm's 2FA approval, the maintainer readback
compares every staged tarball with that artifact.

## Consequences

- A plain `npm install @withseam/<package>` installs a real release once
  `0.2.0` is approved.
- `beta` keeps pointing at `0.2.0-beta.0` until a later beta moves it. The
  stage-only publisher cannot change other dist-tags.
- Release automation such as Release Please is still not adopted. It can be
  reconsidered in a separate ADR without changing this tag rule.
