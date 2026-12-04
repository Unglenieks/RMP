#!/usr/bin/env bash
# Give a prepared source tree its node_modules (hard-linked from a cache keyed on the
# lockfile) and a built shared/ package, for the precheck. Not used by the docker build.
set -euo pipefail
src=$1
cache=${RMP_DEPS_CACHE:-$HOME/.cache/rmp/deps}
key=$(cat "$src/package-lock.json" "$src"/*/package.json | sha256sum | cut -c1-16)
d="$cache/$key"
if [ ! -d "$d/node_modules" ]; then
  rm -rf "$d.tmp"; mkdir -p "$d.tmp"
  cp "$src/package.json" "$src/package-lock.json" "$d.tmp/"
  for w in shared client server; do mkdir -p "$d.tmp/$w"; cp "$src/$w/package.json" "$d.tmp/$w/"; done
  (cd "$d.tmp" && npm ci --ignore-scripts --no-audit --no-fund --workspace=client --workspace=shared --workspace=server --include-workspace-root >/dev/null)
  rm -rf "$d"; mv "$d.tmp" "$d"
  ls -1dt "$cache"/*/ | tail -n +3 | xargs -r rm -rf   # keep the two newest lockfiles
fi
cp -al "$d/node_modules" "$src/node_modules"
for w in client server shared; do [ -d "$d/$w/node_modules" ] && cp -al "$d/$w/node_modules" "$src/$w/node_modules"; done
(cd "$src" && npm run build --workspace=shared >/dev/null)
