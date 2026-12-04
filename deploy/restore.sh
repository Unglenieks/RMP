#!/usr/bin/env bash
# Restore RMP from a backup folder made by backup.sh. Stops the app, replaces the DB and uploads, starts it.
# Usage: sudo ./restore.sh /var/backups/rmp/<stamp>     (needs the same ENCRYPTION_KEY in .env)
set -euo pipefail
src=${1:?usage: restore.sh BACKUP_DIR}
cd "$(dirname "$0")"
(cd "$src" && sha256sum -c SHA256SUMS)
sqlite3 "$src/travel.db" 'PRAGMA integrity_check;' | grep -qx ok
docker compose stop rmp
data=$(docker volume inspect rmp-data --format '{{.Mountpoint}}')
up=$(docker volume inspect rmp-uploads --format '{{.Mountpoint}}')
ts=$(date -u +%Y%m%dT%H%M%SZ)
mkdir -p "$data/pre-restore-$ts"
mv "$data"/travel.db* "$data/pre-restore-$ts/" 2>/dev/null || true
install -o 1000 -g 1000 -m 644 "$src/travel.db" "$data/travel.db"
if [ -f "$src/uploads.tgz" ]; then
  mkdir -p "$up.pre-restore-$ts" && cp -a "$up/." "$up.pre-restore-$ts/" 2>/dev/null || true
  tar -C "$up" -xzf "$src/uploads.tgz" && chown -R 1000:1000 "$up"
fi
docker compose start rmp
until curl -fsS http://127.0.0.1:3000/api/health/ready >/dev/null; do sleep 2; done
echo "restored from $src (previous DB kept in $data/pre-restore-$ts)"
