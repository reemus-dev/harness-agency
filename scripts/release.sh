#!/usr/bin/env bash
# Releases both packages at one version: checks everything, the gated tests
# included, sets the version, commits, tags, and pushes. The tag push starts
# the release workflow, which publishes to npm.
# Run it from a clean, current `main`: `mise run release <version>`.
set -euo pipefail

version=$1
tag=v$version
packages=(harness/pi harness/claude)
plugin=harness/claude/.claude-plugin/plugin.json
release_files=("${packages[@]/%//package.json}" "$plugin" package-lock.json)

cd "$(dirname "$0")/.."

fail() {
  echo "release: $*" >&2
  exit 1
}

# Whether origin/main is the commit the release starts from. A caller's `||`
# turns off `set -e` here, so a failed fetch returns explicitly.
in_sync() {
  git fetch --quiet origin main --tags || return 1
  [[ $(git rev-parse refs/remotes/origin/main) == "$base" ]]
}

# The body of a package's changelog entry for $version.
changelog_entry() {
  awk -v heading="## [$version]" '
    index($0, heading) == 1 { found = 1; next }
    found && /^## / { exit }
    found {
      lines[++n] = $0
      if ($0 != "") { if (!first) first = n; last = n }
    }
    END {
      if (!found) exit 1
      for (i = first; i <= last; i++) print lines[i]
    }
  ' "$1/CHANGELOG.md"
}

# ─── Preconditions ───

base=$(git rev-parse HEAD)
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "$version is not x.y.z"
[[ $(git branch --show-current) == main ]] || fail "run it on main"
[[ -z $(git status --porcelain) ]] || fail "commit or stash your changes first"
in_sync || fail "main differs from origin/main"
[[ -z $(git tag --list "$tag") ]] || fail "$tag exists"

notes=""
for dir in "${packages[@]}"; do
  entry=$(changelog_entry "$dir") ||
    fail "$dir/CHANGELOG.md has no \"## [$version]\" entry"
  notes+="## $(jq -r .name "$dir/package.json")"$'\n\n'"$entry"$'\n\n'
done
notes=${notes%$'\n\n'}

# ─── Checks ───

mise run check
mise run test:e2e

# Release only what the checks ran on. Edits elsewhere stay out of the commit.
[[ $(git branch --show-current) == main && $(git rev-parse HEAD) == "$base" ]] ||
  fail "HEAD moved during the checks"
git diff --quiet HEAD -- "${release_files[@]}" ||
  fail "a version file changed during the checks"
[[ -z $(git tag --list "$tag") ]] || fail "$tag appeared during the checks"
in_sync || fail "origin/main moved during the checks. Pull, then run it again."

# ─── Version, commit, tag, push ───

npm version "$version" "${packages[@]/#/--workspace=}" \
  --no-git-tag-version --allow-same-version
jq --arg version "$version" '.version = $version' "$plugin" >"$plugin.tmp"
mv "$plugin.tmp" "$plugin"

if ! git diff --quiet HEAD -- "${release_files[@]}"; then
  git commit --quiet --message "chore: release $tag" -- "${release_files[@]}"
fi
# Verbatim, so the changelog headings survive as the release notes.
git tag --annotate --cleanup=verbatim --message "$notes" "$tag"

if ! git push --atomic origin main "refs/tags/$tag"; then
  # Undo the release commit and tag, so the next run starts clean. Only the
  # version files go back, so other edits, staged or not, stay as they were.
  git tag --delete "$tag" >/dev/null
  git reset --quiet --soft "$base"
  git restore --quiet --source="$base" --staged --worktree -- "${release_files[@]}"
  fail "the push failed, so the release commit and tag are undone. Run it again."
fi
echo "release: pushed $tag. The release workflow publishes it."
