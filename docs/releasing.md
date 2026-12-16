# Preparing the first beta

The release candidate is `0.2.0-beta.0` for all ten packages. Use the npm
`beta` dist-tag and reserve `seam-v0.2.0-beta.0` for the approved source commit.
The proposed stable version is `0.2.0` under `latest`. The former
`drizzle-seam` packages and `v0.1.x` tags are historical artifacts.

## Build and review

Run the **Beta package dry run** on the protected main commit, or run the
same commands locally after installing workspace dependencies:

```sh
vp run pack:packages dist/beta --release
node scripts/audit-beta-packages.mjs dist/beta
```

The workspace manifests are private. The packer makes only its ten
allowlisted staging manifests public and pins all within-Seam dependencies
to the candidate version. Adapters that share Core values use that version
as a peer. The audit installs each target by name from a
temporary read-only loopback registry, with npm resolving transitive
dependencies. Its npm publish commands use offline dry-run against that
local endpoint. The workflow has read-only GitHub permissions, no npm
credentials and no OIDC grant.

Review the tarballs, pack inventory, `SHA256SUMS` and `source-commit.txt` as
one artifact from the approved main commit. Confirm required CI, reviews,
integration and clean consumer tests, dependency advisories, publish access,
and npm name availability. Verify archive digests immediately before any
separately approved staging or publication. A PR artifact is useful for
inspection; build the release artifact from the approved main commit.

## Account-side setup, after approval

1. Verify organization access at [npm withseam](https://www.npmjs.com/org/withseam),
   including permission to create and publish all ten public scoped packages,
   and enable account 2FA. Check each npm package page for an existing package
   or an unexpected reservation before writing anything.
2. A new package may have no package Settings page yet. Confirm which
   first-package flow the account supports. npm documents maintainer first
   publication of a [public scoped package](https://docs.npmjs.com/creating-and-publishing-scoped-public-packages/)
   and authorized [staged publication](https://docs.npmjs.com/staged-publishing/)
   followed by 2FA approval. Staging a new name creates a public placeholder.
   Both actions require approval from the Seam owner. If first publication
   is performed interactively, do not claim that batch has CI provenance.
   Do not publish a dummy version solely to create a Settings page.
3. For each existing package, open
   `https://www.npmjs.com/package/@withseam/<name>/access` and use
   **Settings → Trusted publishing**. Names, in dependency order:

   | Order | npm package settings |
   | --- | --- |
   | 1 | [@withseam/core](https://www.npmjs.com/package/@withseam/core/access) |
   | 2 | [@withseam/sql](https://www.npmjs.com/package/@withseam/sql/access) |
   | 3–4 | [@withseam/drizzle](https://www.npmjs.com/package/@withseam/drizzle/access), [@withseam/prisma](https://www.npmjs.com/package/@withseam/prisma/access) |
   | 5–10 | [@withseam/redis](https://www.npmjs.com/package/@withseam/redis/access), [@withseam/s3](https://www.npmjs.com/package/@withseam/s3/access), [@withseam/gcs](https://www.npmjs.com/package/@withseam/gcs/access), [@withseam/firebase](https://www.npmjs.com/package/@withseam/firebase/access), [@withseam/mailpit](https://www.npmjs.com/package/@withseam/mailpit/access), [@withseam/playwright](https://www.npmjs.com/package/@withseam/playwright/access) |

   Enter GitHub Actions, organization `withseam`, repository `seam`,
   workflow filename `publish.yml` and environment `npm-release`. That
   workflow and environment are an activation design for a later approval.
   Configure them before registering: npm validates the workflow filename,
   and a newly registered connection must complete its first successful
   publish within the expiry documented by npm.
4. Use a GitHub-hosted runner, Node 24, and npm 11.15 or newer for staged
   publishing. Give only the future publishing job `id-token: write` and
   `contents: read`; require protected-environment approval. Stage-only
   Trusted Publishing lets a maintainer approve each package with 2FA.
   For the public repo and public packages, npm creates provenance for
   Trusted Publishing. No long-lived token is needed. Check the provenance
   points to the approved commit. See
   [Trusted publishing](https://docs.npmjs.com/trusted-publishers/) and the
   [GitHub OIDC reference](https://docs.github.com/en/actions/reference/security/oidc).

## Restarting an approved batch

Publication is per package. Process the pack inventory in order. Before
any write, check whether the exact version exists or is already staged.
Skip an existing version only when its registry integrity and expected
tag match the approved archive. A mismatch, uncertain result, staged
approval still in progress or unexpected tag needs the maintainer to
inspect and reconcile it before proceeding. Resume against the original
approved archives and digests. Never rebuild an archive to reuse a
version after one member of the batch is public. Keep `latest` reserved
for a stable release.
