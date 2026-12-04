#!/usr/bin/env bash
# Build RMP: pinned TREK release + overlay + transforms + patches -> precheck -> Docker image.
# Usage: ./build.sh [--prepare-only] [--no-precheck] [--tag NAME]
#   --prepare-only  stop after writing build/src (for patch work and CI checks)
#   --no-precheck   skip the client import-graph check before docker build
# Env: RMP_MIRROR (bare mirror of upstream, default ~/.cache/rmp/trek.git)
set -euo pipefail
shopt -s nullglob
umask 022   # files are COPYed into the image; private perms broke apt keyrings in the spike
here=$(cd "$(dirname "$0")" && pwd)
prepare_only=0; precheck=1; img_tag=""
while [ $# -gt 0 ]; do case $1 in
  --prepare-only) prepare_only=1;; --no-precheck) precheck=0;; --tag) img_tag=$2; shift;;
  *) echo "unknown option $1" >&2; exit 64;; esac; shift; done

tag=$(sed -n 1p "$here/upstream"); want_sha=$(sed -n 2p "$here/upstream")
mirror=${RMP_MIRROR:-$HOME/.cache/rmp/trek.git}
if [ ! -d "$mirror" ]; then   # no cache yet: a bare repo holding only the pinned tag (shallow, small)
  mkdir -p "$(dirname "$mirror")"
  git init -q --bare "$mirror"
  git --git-dir="$mirror" remote add origin https://github.com/liketrek/TREK.git
fi
git --git-dir="$mirror" rev-parse -q --verify "refs/tags/$tag^{commit}" >/dev/null \
  || git --git-dir="$mirror" fetch -q --depth 1 origin "refs/tags/$tag:refs/tags/$tag"
sha=$(git --git-dir="$mirror" rev-parse "refs/tags/$tag^{commit}")
[ "$sha" = "$want_sha" ] || { echo "UPSTREAM MISMATCH: $tag is $sha, upstream file pins $want_sha" >&2; exit 3; }

src="$here/build/src"
rm -rf "$src"; mkdir -p "$src"
git --git-dir="$mirror" archive "$tag" | tar -x -C "$src"
echo "upstream $tag ($sha)"

cp -a "$here/overlay/." "$src/"
for t in "$here"/transforms/[0-9]*.py; do python3 -I "$t" "$src" || { echo "TRANSFORM FAILED: $(basename "$t")" >&2; exit 4; }; done
export GIT_CEILING_DIRECTORIES="$here"   # build/src sits inside this repo; apply patches to it as plain files
for p in "$here"/patches/[0-9]*.patch; do
  if ! git -C "$src" apply --check --whitespace=nowarn "$p" 2>/tmp/rmp-patch.$$; then
    echo "PATCH FAILED: $(basename "$p")" >&2; cat /tmp/rmp-patch.$$ >&2; rm -f /tmp/rmp-patch.$$; exit 2
  fi
  git -C "$src" apply --whitespace=nowarn "$p"
done
rm -f /tmp/rmp-patch.$$
patches=("$here"/patches/[0-9]*.patch); echo "applied ${#patches[@]} patches"
rmp_rev=$(git -C "$here" rev-parse --short HEAD 2>/dev/null || echo 0)
git -C "$here" diff --quiet HEAD 2>/dev/null || rmp_rev="${rmp_rev}-dirty"
printf '%s\n' "${tag#v}-$rmp_rev" > "$src/RMP_VERSION"
chmod -R a+rX "$src"

if [ $precheck = 1 ]; then
  "$here/tools/deps.sh" "$src"
  node "$here/tools/precheck.mjs" "$src"
fi
[ $prepare_only = 1 ] && { echo "prepared $src"; exit 0; }

img=${img_tag:-rmp:${tag#v}-$rmp_rev}
rm -rf "$src/node_modules" "$src"/*/node_modules "$src/shared/dist"
DOCKER_BUILDKIT=1 docker build --build-arg APP_VERSION="${tag#v}+rmp.${rmp_rev}" -t "$img" "$src"
echo "built $img"
