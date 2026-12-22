#!/usr/bin/env bash
# Build the GitHub Release body for a Kova tag from its CHANGELOG.md section.
#
# Usage: bash scripts/release-notes.sh vX.Y.Z [previous-tag]
#
# Exits non-zero if the tag is malformed or CHANGELOG.md has no section for it.
set -euo pipefail

tag="${1:?usage: release-notes.sh vX.Y.Z [previous-tag]}"
previous_tag="${2:-}"

if [[ ! "$tag" =~ ^v([0-9]+)\.([0-9]+)\.([0-9]+)$ ]]; then
  echo "Release tag must match vMAJOR.MINOR.PATCH: $tag" >&2
  exit 1
fi

version="${tag#v}"
major_minor="${BASH_REMATCH[1]}.${BASH_REMATCH[2]}"
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
changelog="$root/CHANGELOG.md"

if ! grep -q "^## \[${version}\]" "$changelog"; then
  echo "CHANGELOG.md has no '## [${version}]' section for ${tag}" >&2
  exit 1
fi

section="$(
  awk -v version="$version" '
    index($0, "## [" version "]") == 1 { printing = 1; print; next }
    printing && /^## \[/ { exit }
    printing { print }
  ' "$changelog"
)"

if [[ -z "${section//[[:space:]]/}" ]]; then
  echo "CHANGELOG.md section for ${tag} is empty" >&2
  exit 1
fi

printf '%s\n\n' "$section"
printf '**Image:** `ghcr.io/rushlightlab/kova:%s` (also `:%s` and `:latest`), multi-arch (amd64, arm64).\n' \
  "$version" "$major_minor"

if [[ -n "$previous_tag" ]]; then
  printf '\n**Full diff:** https://github.com/rushlightlab/kova/compare/%s...%s\n' \
    "$previous_tag" "$tag"
fi
