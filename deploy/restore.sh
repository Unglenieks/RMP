#!/usr/bin/env bash
# Restore RMP from a backup folder made by backup.sh. Stops the app, replaces the DB and uploads, starts it.
# Usage: sudo ./restore.sh /var/backups/rmp/<stamp>     (needs the same ENCRYPTION_KEY in .env)
set -euo pipefail
trap 'rc=$?; if [ $rc -ne 0 ] && [ -n "${ts:-}" ]; then echo "restore FAILED (exit $rc). The app may be stopped. Rollback copies: previous DB in ${data:-rmp-data}/pre-restore-$ts, previous uploads in ${up:-rmp-uploads}.pre-restore-$ts. Put them back, then: docker compose start rmp" >&2; fi' EXIT
src=${1:?usage: restore.sh BACKUP_DIR}
cd "$(dirname "$0")"
src=$(cd "$src" && pwd)
if grep -q "  /" "$src/SHA256SUMS"; then echo "SHA256SUMS in $src uses absolute paths (pre-2026-12-05 backup): it would not check this copy; refusing" >&2; exit 1; fi
(cd "$src" && sha256sum --strict -c SHA256SUMS) || { echo "checksum mismatch in $src" >&2; exit 1; }
grep -qxE '[0-9a-f]{64}  travel\.db' "$src/SHA256SUMS" || { echo "SHA256SUMS in $src does not cover travel.db; refusing" >&2; exit 1; }
if [ -f "$src/uploads.tgz" ]; then grep -qxE '[0-9a-f]{64}  uploads\.tgz' "$src/SHA256SUMS" || { echo "SHA256SUMS does not cover uploads.tgz; refusing" >&2; exit 1; }; fi
sqlite3 "$src/travel.db" 'PRAGMA integrity_check;' | grep -qx ok
docker compose stop rmp
data=$(docker volume inspect rmp-data --format '{{.Mountpoint}}')
up=$(docker volume inspect rmp-uploads --format '{{.Mountpoint}}')
ts=$(date -u +%Y%m%dT%H%M%SZ)
mkdir -p "$data/pre-restore-$ts"
mv "$data"/travel.db* "$data/pre-restore-$ts/" 2>/dev/null || true
install -o 1000 -g 1000 -m 644 "$src/travel.db" "$data/travel.db"
if [ -f "$src/uploads.tgz" ]; then
  # restore into an empty tree; the current uploads are kept beside it for rollback
  mv "$up" "$up.pre-restore-$ts"
  install -d -o 1000 -g 1000 "$up"
  tar -C "$up" -xzf "$src/uploads.tgz"
  chown -R 1000:1000 "$up"
fi
docker compose start rmp
until curl -fsS http://127.0.0.1:3000/api/health/ready >/dev/null; do sleep 2; done
echo "restored from $src (previous DB kept in $data/pre-restore-$ts)"
