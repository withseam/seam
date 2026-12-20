# Releasing Seam

## First beta

This section records how `0.2.0-beta.0` was published. Its commands need
`RELEASE_VERSION=0.2.0-beta.0` in the environment. Its owner-session checks
expect `latest` to be npm's staging placeholder, so they no longer pass once
a stable version is public.

The approved source is `a760cadd31f1a9bb1cf6a2a286959996cc5bf016`.
The ten packages in the [first beta receipt](../scripts/release/first-beta.json)
are version `0.2.0-beta.0`. Use public access and the `beta` tag. Reserve
`latest` for the stable release. The receipt pins the Actions artifact ID,
the ZIP SHA-256, and the individual tarball SHA-256 values from the reviewed
local build. The release tooling can run from a newer main checkout.
[Required CI](https://github.com/withseam/seam/actions/runs/49784671169) ·
[Approved dry run](https://github.com/withseam/seam/actions/runs/49784678136)

### Verify on a Mac

Use Node 24 and npm 11.21.3. GitHub CLI needs read access to the repository.
Sign in to your npm account, enable 2FA, and confirm you administer the
`withseam` organization and can create public packages.
[npm organization](https://www.npmjs.com/org/withseam)

From a checkout of current main, run:

```sh
node --version
npm install --global npm@11.21.3 --ignore-scripts --registry=https://registry.npmjs.org/
gh auth status
npm login --registry=https://registry.npmjs.org/
export RELEASE_VERSION=0.2.0-beta.0
node scripts/release/beta.mjs verify
```

The script checks the GitHub run, both required CI jobs, the source and
archive digests, every package manifest, registry availability, and your
npm organization role. It runs offline staging dry-runs against the
approved tarballs. If the GH CLI download fails, open the
[approved artifact](https://github.com/withseam/seam/actions/runs/49784678136/artifacts/16991304096),
save the ZIP without auto-extracting it, and run:

```sh
ZIP="$HOME/Downloads/seam-beta-a760cadd31f1a9bb1cf6a2a286959996cc5bf016.zip"
node scripts/release/beta.mjs verify --zip "$ZIP"
```

Use the same `--zip "$ZIP"` option on each command below when supplying the
download manually. `audit` skips npm authentication and registry checks.
`audit --local DIRECTORY` checks a local copy against the reviewed tarball
hashes without requiring GitHub or npm access. Only the verified GitHub ZIP
can be used for staging. Save the original ZIP while it is available.

### Submit and approve

After explicitly approving the batch for submission, run:

```sh
node scripts/release/beta.mjs stage
node scripts/release/beta.mjs staged
```

`stage` submits the original tarballs in dependency order. For a new package
npm creates a public `0.0.0-stage` placeholder at this step. The beta contents
remain private until you approve them with 2FA. The script downloads each
staged copy and compares its SHA-256 with the receipt. If interrupted, rerun
`stage` with the same ZIP. It checks staged and published versions before
making a new submission. A mismatched archive, uncertain reservation, or
unexpected tag stops the batch. Use `npm stage list @withseam/<package> --json`
to investigate an uncertain result before resuming.
[npm staged publishing](https://docs.npmjs.com/staged-publishing/) ·
[npm stage CLI](https://docs.npmjs.com/cli/v11/commands/npm-stage/)

In your [npm account settings](https://www.npmjs.com/settings/), open
**Staged Packages**. Select the ten versions whose IDs were printed by the
script, verify `0.2.0-beta.0` and `beta`, and wait for validation to finish.
Use **Add to batch** and approve with 2FA if batch actions are available.
Otherwise click **Approve** on each package in script order, or run
`npm stage approve <ID> --registry=https://registry.npmjs.org/` for each.
Approval makes each beta publicly installable. The account-based first
release has no CI provenance. npm documents configuring a Trusted Publisher
in an existing package's Settings. See
[Trusted publishing](https://docs.npmjs.com/trusted-publishers/).

### Check and announce

After approval and registry propagation, run:

```sh
node scripts/release/beta.mjs public
```

The script anonymously checks all ten public versions, their `beta` tags,
that `latest` never points to a release (npm may retain its staging stub),
npm's integrity metadata and the SHA-256 of the
published downloads. Run the clean consumer smoke test against an empty
local PostgreSQL database. It tests Memory and SQLite, then Drizzle and
Prisma with PostgreSQL.

```sh
SEAM_RELEASE_TEST_POSTGRES_URL=postgresql://postgres@127.0.0.1:5432/seam_release_test \
  node scripts/release/smoke-public.mjs
```

Once both commands pass, tag the original source and create the GitHub
pre-release using the prepared [release notes](first-beta-notes.md).

```sh
git tag -a seam-v0.2.0-beta.0 a760cadd31f1a9bb1cf6a2a286959996cc5bf016 -m 'Seam 0.2.0 beta'
git push origin refs/tags/seam-v0.2.0-beta.0
gh release create seam-v0.2.0-beta.0 --repo withseam/seam --verify-tag \
  --prerelease --latest=false --title 'Seam 0.2.0-beta.0' --notes-file docs/first-beta-notes.md
```

The post-publication documentation patch updates the root README, package
guide, and the Prisma and Redis installation instructions. The remaining
package READMEs already link to the shared guide. Once the public smoke test
passes, apply the draft and open a documentation PR:

```sh
git apply --unidiff-zero --check docs/first-beta-published.patch
git apply --unidiff-zero docs/first-beta-published.patch
```

Update [release issue #70](https://github.com/withseam/seam/issues/70) with
the pre-release link and verified smoke results. Suggested update for #70
and the [roadmap #19](https://github.com/withseam/seam/issues/19) release section:

> Seam 0.2.0-beta.0 is available for all ten @withseam packages under the
> beta dist-tag. The public npm archives match the approved GitHub Actions
> artifact. Clean installs passed for Memory, SQLite, PostgreSQL with
> Drizzle, and PostgreSQL with Prisma. The GitHub pre-release is
> seam-v0.2.0-beta.0. Trusted Publisher registration is tracked in #70.

## Releases after the first beta

[Release Please](https://github.com/googleapis/release-please) decides the
version from Conventional Commits PR titles ([ADR 0031](adr/0031-release-please.md)).
While Seam is below 1.0, `feat` bumps the minor version, `fix` and `perf`
bump the patch, and a breaking change (`!`) bumps the minor. Stable
versions go to the npm `latest` dist-tag
([ADR 0030](adr/0030-stable-releases-on-latest.md)). This path does not
produce betas. Packages are staged by GitHub Actions with npm provenance.

### One-time setup

Use Node 24 and npm 11.21.3 on the maintainer machine, with GitHub CLI
signed in to an account that can read the repository, and `npm login`
as an administrator of the `withseam` organization.

Create [the `npm-release` environment](https://github.com/withseam/seam/settings/environments).
Restrict its deployment branches to `main` and add yourself as a required
reviewer. Self-review may stay allowed while the project has one
maintainer: the staging job accepts any human approval of its own run.
Set the environment variable `SEAM_NPM_STAGE_ENABLED` to `true` when ready.

In each package's npm **Settings → Trusted publishing**, choose GitHub
Actions and enter `withseam`, `seam`, `publish.yml`, and `npm-release`.
Enable **Allow npm stage publish** only. Leave direct publish and dist-tag
permissions off. Configure trust just before use and confirm its first
successful publication within npm's verification window.

Create a GitHub App owned by `withseam` for Release Please. Give it
**Contents: Read and write**, **Pull requests: Read and write** and
**Issues: Read and write** (for release labels), turn off its webhook, and
install it on `withseam/seam` only. Store its client ID as the repository
variable `RELEASE_APP_CLIENT_ID` and a private key as the repository secret
`RELEASE_APP_PRIVATE_KEY`. A pull request opened with the default
`GITHUB_TOKEN` would not trigger the required CI.

In the repository's **Settings → General → Pull Requests**, set the squash
merge default commit message to **Pull request title**, so the checked
title is the commit Release Please reads, and turn off merge commits and
rebase merging. Add **PR title / conventional** to the required status
checks on `main`.

### Release

When main has `feat`, `fix` or `perf` commits since the last release,
Release Please keeps a release PR titled `chore(main): release seam X.Y.Z`
with the next version and the changelog. Merge it when you want to
release. The same **Release** run then tags `seam-vX.Y.Z` and creates the
GitHub release, using `docs/X.Y.Z-notes.md` as its notes when that file
exists. Once main CI has passed on the merge commit, it builds the
packages. Building and staging fail unless the tag points at the built
commit.

1. The `build` job packs the ten packages from that commit, audits them
   against a read-only local registry and uploads them as one artifact.
   Its summary shows the version and each archive's SHA-256.
2. Review the summary and approve the `npm-release` deployment. The
   `stage` job checks the approval, the artifact digest, main CI and every
   archive, then stages the packages in dependency order with GitHub OIDC.
   Already-published packages are verified and skipped.
3. Stage-only OIDC cannot read the staged copies back, so check them from
   the maintainer session:

   ```sh
   node scripts/release/beta.mjs staged
   ```

   `staged` uses the newest Release run that started a build. It requires
   each staged record's version, dist-tag (`latest`) and tarball SHA-256 to
   match that run's artifact, and prints the approval commands in
   dependency order.
4. In your npm account's **Staged Packages**, select the versions whose
   stage IDs `staged` printed, confirm the version and dist-tag, and wait
   for validation. Use **Add to batch** and approve with 2FA if batch
   actions are available. Otherwise run the printed commands in order. A
   package approved before its dependencies cannot be installed until they
   are approved too.

Do not merge anything to main after the release PR until `public` passes.
Recovery rebuilds main's head, which must still be the tagged commit, and
versions already public cannot be replaced.

If a run stops partway, run `staged`,
approve the packages it verified, and run
[Release](https://github.com/withseam/seam/actions/workflows/publish.yml)
manually on main. npm's single version reservation prevents duplicate staging. The
new run rebuilds the archives, so already-published packages are skipped
only if the rebuild is byte-identical. If it is not, or main has moved past
the tag, release the next patch: merge a `fix:` change and, while
`release-as` is still set, change it to that version.

To check a run other than the newest, name its receipt for one command:

```sh
RELEASE_SOURCE=SOURCE_SHA RELEASE_VERSION=VERSION RELEASE_ARTIFACT=ARTIFACT_ID \
  RELEASE_DIGEST="$(gh api repos/withseam/seam/actions/artifacts/ARTIFACT_ID --jq .digest)" \
  node scripts/release/beta.mjs staged
```

After approval, confirm that npm recorded provenance:

```sh
for p in core sql drizzle prisma redis s3 gcs firebase mailpit playwright cli; do
  npm view "@withseam/$p@VERSION" dist.attestations.provenance --json
done
```

### Check and announce

These commands use the same run. Check the public registry
and run the clean consumer smoke test against an empty local PostgreSQL
database:

```sh
node scripts/release/beta.mjs public
SEAM_RELEASE_TEST_POSTGRES_URL=postgresql://postgres@127.0.0.1:5432/seam_release_test \
  node scripts/release/smoke-public.mjs
```

`public` checks every version's dist-tag, integrity metadata, and the
SHA-256 of the public download against the approved artifact. The smoke
test installs all ten packages from npm and runs Memory, SQLite, Drizzle
and Prisma consumers.

Once both pass, update
[release issue #70](https://github.com/withseam/seam/issues/70) with the
release link and the verified smoke results.

After `0.2.0` ships, remove `release-as` from `release-please-config.json`
in a `chore:` pull request; otherwise the next release PR proposes `0.2.0`
again.
