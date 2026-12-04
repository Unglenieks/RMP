#!/usr/bin/env bash
# Nightly consistent copy of RMP's data, run on the VM by rmp-backup.timer at 21:00.
# Writes a WAL-safe sqlite3 .backup of the live DB, the newest TREK backup zip and the uploads
# to /var/backups/rmp/<stamp> on the VM disk. Oceanus vzdump job backup-services (21:30, NAS Archive)
# then carries it off the VM every night. Keeps 14 days locally.
set -euo pipefail
umask 077
DEST=${DEST:-/var/backups/rmp}
stamp=$(date -u +%Y%m%dT%H%M%SZ)
data=$(docker volume inspect rmp-data --format '{{.Mountpoint}}')
out="$DEST/$stamp"
mkdir -p "$out"
# consistent online copy of the SQLite DB (WAL-safe)
sqlite3 "$data/travel.db" ".backup '$out/travel.db'"
sqlite3 "$out/travel.db" 'PRAGMA integrity_check;' | grep -qx ok
# newest app backup zip (scheduled daily by `rmp bootstrap`), if any
newest=$(ls -1t "$data"/backups/*.zip 2>/dev/null | head -1 || true)
[ -n "$newest" ] && cp -p "$newest" "$out/"
# uploads (small: notice-board PDFs, booking files)
tar -C "$(docker volume inspect rmp-uploads --format '{{.Mountpoint}}')" -czf "$out/uploads.tgz" .
(cd "$out" && sha256sum -- * > SHA256SUMS)   # relative names: verifies whichever copy is restored
find "$DEST" -mindepth 1 -maxdepth 1 -type d -mtime +14 -exec rm -rf {} +
echo "rmp-backup: $out"
