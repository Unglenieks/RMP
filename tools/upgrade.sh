#!/usr/bin/env bash
# Move the upstream pin to a new TREK release and prove it builds.
# Usage: tools/upgrade.sh vX.Y.Z [--prepare-only]
# 1) resolves the tag's commit and rewrites ./upstream, 2) runs build.sh (it stops and names
# any patch that no longer applies or any transform anchor that moved), 3) writes an upgrade
# note to build/UPGRADE-NOTE.md for the PR description. A full image build is heavy work on
# Shipyard: get Infra admission first, or use --prepare-only for the patch/transform check alone.
set -euo pipefail
here=$(cd "$(dirname "$0")/.." && pwd)
new=${1:?usage: upgrade.sh vX.Y.Z [--prepare-only]}; shift || true
mirror=${RMP_MIRROR:-$HOME/.cache/rmp/trek.git}
old=$(sed -n 1p "$here/upstream")
if [ -d "$mirror" ]; then git --git-dir="$mirror" fetch -q --depth 1 origin "refs/tags/$new:refs/tags/$new" 2>/dev/null || git --git-dir="$mirror" fetch -q origin "refs/tags/$new:refs/tags/$new"; fi
sha=$(git ls-remote https://github.com/liketrek/TREK.git "refs/tags/$new^{}" | cut -f1)
[ -n "$sha" ] || sha=$(git ls-remote https://github.com/liketrek/TREK.git "refs/tags/$new" | cut -f1)
[ -n "$sha" ] || { echo "no tag $new upstream" >&2; exit 2; }
cp "$here/upstream" "$here/upstream.bak"
trap '[ -f "$here/upstream.bak" ] && mv "$here/upstream.bak" "$here/upstream"' EXIT  # restore the pin unless the upgrade succeeded
printf '%s\n%s\n' "$new" "$sha" > "$here/upstream"
mkdir -p "$here/build"
set +e
"$here/build.sh" "$@" 2>&1 | tee "$here/build/upgrade.log"
rc=${PIPESTATUS[0]}
set -e
mkdir -p "$here/build"
{
  echo "## Upgrade TREK $old → $new"
  echo
  echo "- Upstream commit: \`$sha\`"
  echo "- build.sh exit: $rc"
  grep -E '^(PATCH FAILED|TRANSFORM FAILED|rename:|assets:|applied|precheck|built|UPSTREAM)' "$here/build/upgrade.log" | sed 's/^/- /' || true
  echo
  echo "Release notes: https://github.com/liketrek/TREK/releases/tag/$new"
} > "$here/build/UPGRADE-NOTE.md"
if [ $rc -ne 0 ]; then echo "upgrade FAILED (pin restored); see build/UPGRADE-NOTE.md" >&2; exit $rc; fi
rm -f "$here/upstream.bak"; echo "upgrade OK; commit ./upstream and paste build/UPGRADE-NOTE.md into the PR"
