# Releasing Kova

This is the end-to-end checklist for publishing a Kova release. Feature work lands on `next`; the release is cut from a short-lived `release/vX.Y.Z` branch, merged to `next`, then merged to `main` and tagged. Pushing the tag runs [`.github/workflows/release.yml`](./.github/workflows/release.yml), which tests, scans, publishes the multi-arch image to GHCR, and creates the GitHub Release with notes generated from `CHANGELOG.md`.

Replace `X.Y.Z` with the new version (for example `0.4.0`) and `PREV` with the previous release tag (for example `v0.3.0`).

## Before you start

- You can push to `rushlightlab/kova` and `rushlightlab/kova-site`, and `gh` is authenticated (`gh auth status`).
- Git signing is configured for tags (the repository sets `tag.gpgsign = true`). Release tags are annotated and signed; the tag name must match `vMAJOR.MINOR.PATCH`.
- `next` is green in CI and up to date (`git switch next && git pull --ff-only`).
- Pick the version using semver: new features → minor bump (`0.3.0` → `0.4.0`), fixes only → patch bump (`0.3.0` → `0.3.1`).

## 1. Write the release changelog

On `next`, edit `CHANGELOG.md`:

1. Move the `## [Unreleased]` entries under a new `## [X.Y.Z] — YYYY-MM-DD` section and remove the now-empty `## [Unreleased]` heading. (Add `## [Unreleased]` back above it when the next batch of unreleased changes starts.)
2. Start the section with a one-line summary, then `### Upgrading from <previous minor>` notes if anything needs care (image tag, new optional env vars, behaviour changes).
3. Keep `### Added`, `### Changed`, `### Security`, and `### Fixed` sections as needed. The GitHub Release body is copied verbatim from this section, so write it for users.

If the changelog change was not already reviewed on `next`, commit it there first.

## 2. Cut the release branch

```bash
git switch next
git pull --ff-only
git switch -c release/vX.Y.Z
```

## 3. Bump the version

Update all of these in one commit (`chore(release): vX.Y.Z`):

- `package.json`, `apps/server/package.json`, `apps/web/package.json`, `packages/shared/package.json` → `"version": "X.Y.Z"`
- Run `bun install` so `bun.lock` records the workspace versions.
- `README.md` → the `ghcr.io/rushlightlab/kova:X.Y` image tag.
- `docker-compose.example.yml` and `deploy/docker-compose.tls.yml` → `ghcr.io/rushlightlab/kova:X.Y`.
- `SECURITY.md` → mark `X.Y.x` as supported and the previous minor as unsupported.

## 4. Verify locally

```bash
bun install --frozen-lockfile
bun run format:check
bun run lint
bun run typecheck
bun run build
bun run test

# Preview the exact GitHub Release body the workflow will publish.
bash scripts/release-notes.sh vX.Y.Z vPREV
```

The script extracts `## [X.Y.Z]` from `CHANGELOG.md` and appends the image-tag and full-diff lines. It fails if the section is missing or empty, which is also the check the release workflow runs before creating the release.

## 5. Merge through `next` and `main`

```bash
git add -A
git commit -m "chore(release): vX.Y.Z"
git push -u origin release/vX.Y.Z
```

1. Open a PR from `release/vX.Y.Z` into `next` titled `Release vX.Y.Z`; wait for the `check` and `docker` jobs, then merge.
2. Open a PR from `next` into `main` titled `Release vX.Y.Z`; wait for CI, then merge.

Do not tag yet. Confirm the merge landed on `main` before continuing.

## 6. Tag and publish

```bash
git fetch origin --tags
git tag -a vX.Y.Z -m "vX.Y.Z" origin/main
git push origin vX.Y.Z
```

Pushing `vX.Y.Z` triggers the **Release Docker Image** workflow. It:

- validates the tag format;
- runs the Docker test stage (`typecheck` + `test`);
- builds an amd64 image and scans it with Trivy (fails on HIGH/CRITICAL with fixes available);
- pushes multi-arch images (`linux/amd64`, `linux/arm64`) with attestations and SBOM as `:X.Y.Z`, `:X.Y`, and `:latest`;
- creates the GitHub Release titled `vX.Y.Z` using `scripts/release-notes.sh` for the body (the changelog plus image tags and compare link).

Watch it finish:

```bash
gh run list --repo rushlightlab/kova --workflow "Release Docker Image" --limit 1
gh run watch --repo rushlightlab/kova <run-id> --exit-status
```

## 7. Verify the release

```bash
gh release view vX.Y.Z --repo rushlightlab/kova
docker manifest inspect ghcr.io/rushlightlab/kova:X.Y.Z
docker manifest inspect ghcr.io/rushlightlab/kova:X.Y
```

Check that the release body shows the changelog, image tags, and full-diff link, and that the workflow is green. If the release body needs a correction, edit it with `gh release edit vX.Y.Z --notes-file <file>`; the next release will regenerate it from `CHANGELOG.md`.

## 8. Update and publish kova-site

The documentation site lives in the separate `rushlightlab/kova-site` repository. Do this alongside the app release so install tags and changelog match:

1. On `kova-site` `next`, create `release/vX.Y.Z`.
2. Update `src/consts.ts` (`KOVA_VERSION = "X.Y.Z"` and the minor tag comment).
3. Move current-minor examples from `:PREV_MINOR` to `:X.Y` and `:PREV_MINOR.0` to `:X.Y.0` in `src/content/docs/docs/deploy/`, `getting-started/quickstart.mdx`, and `self-hosting/`. Move “next minor” examples (for example `:0.4`) up one minor, and point the rollback example in `self-hosting/upgrading.md` at the previous exact tag.
4. Mirror the new `CHANGELOG.md` section into `src/content/docs/docs/reference/changelog.md` (keep its em-dash heading style and remove the empty `## [Unreleased]` heading so it doesn't show as a blank section on the docs site).
5. Run `bun run format:check`, `bun run lint`, `bun run build`, and `bun run check:links`.
6. Commit (`docs: release Kova X.Y.Z`), PR into `next`, merge, then PR `next` into `main` and merge.
7. Verify the live site shows the new version on the landing page and the new section at `/docs/reference/changelog/`. If the site is not picked up automatically by its Cloudflare integration, deploy it from `kova-site` as described in its README.

## Troubleshooting

- **Release workflow fails before creating the release:** if `scripts/release-notes.sh` reports a missing changelog section, the tag points at a commit without `## [X.Y.Z]` in `CHANGELOG.md`. Fix the changelog on `next` and merge to `main`; because the workflow checks out the tag, you will need to move the tag to the corrected commit (`git tag -f -a vX.Y.Z -m "vX.Y.Z" <commit>` and force-push the tag) if no release has been published yet. Never move a tag after a release exists.
- **Docker job fails on Trivy:** fix or pin the vulnerable dependency/base image and re-run the workflow before publishing.
- **Wrong notes in the GitHub Release:** edit the release body with `gh release edit vX.Y.Z --notes-file notes.md`. The source of truth is still the `[X.Y.Z]` section in `CHANGELOG.md`.
