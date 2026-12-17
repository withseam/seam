# Releasing Seam

## First beta

The approved source is `a760cadd31f1a9bb1cf6a2a286959996cc5bf016`.
The ten packages in the [first beta receipt](../scripts/release/first-beta.json)
are version `0.2.0-beta.0`. Use public access and the `beta` tag. Reserve
`latest` for the stable release. The receipt pins the Actions artifact ID,
the ZIP SHA-256, and the individual tarball SHA-256 values from the reviewed
local build. The release tooling can run from a newer main checkout.
[Required CI](https://github.com/withseam/seam/actions/runs/49784671169) ·
[Approved dry run](https://github.com/withseam/seam/actions/runs/49784678136)

The **Stage an npm beta** workflow can verify the first beta receipt and
rehearse staging without npm credentials. Enter the receipt values, select
`core`, and leave **Submit** unchecked. This mode checks all ten packages.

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
node scripts/release/beta.mjs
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

## Subsequent betas with GitHub Actions

Set up [the `npm-release` environment](https://github.com/withseam/seam/settings/environments)
with required reviewers, restricted to main and with self-review disabled.
Set its `SEAM_NPM_STAGE_ENABLED` variable to `true` when ready. In each
existing npm package's **Settings → Trusted publishing**, choose GitHub
Actions and enter `withseam`, `seam`, `publish.yml`, and `npm-release`.
Enable **Allow npm stage publish** only. Leave direct publish and dist-tag
permissions off. Configure trust just before use and confirm its first
successful publication within npm's verification window.

On the approved main commit with both CI jobs successful, dispatch
**Beta package dry run** and record the artifact ID and ZIP SHA-256.
[Stage an npm beta](https://github.com/withseam/seam/actions/workflows/publish.yml)
accepts the source SHA, artifact ID, ZIP SHA-256, version, and one package.
The workflow run and artifact source must share the approved commit so
npm provenance identifies the released source. Complete the dispatches
before advancing main. Leave **Submit** unchecked for preflight. Check it
for submission, then have a required environment reviewer review and
approve the job. The staging job checks the run's approval record and uses
GitHub OIDC from a hosted runner.

Dispatch and approve one package at a time in receipt order. Use the
maintainer session to run `npm stage list`, `npm stage view`, and
`npm stage download`. Compare the downloaded tarball's SHA-256 against the
approved bundle before 2FA approval. Stage-only OIDC cannot perform those
readbacks. Before retrying an interrupted job, reconcile the stage ID and
published version with that same bundle, then dispatch a fresh run for
approval. The workflow verifies published
predecessors, verifies and skips an already-published exact candidate, and
relies on npm's single version reservation to prevent duplicate staging.
Check the package's provenance after approval. Preserve the original bytes
when resuming. The subsequent release requires the same public digest and
consumer checks against that release's receipt.
