#!/usr/bin/env bash
# Smoke test an RMP image: boot it with throwaway volumes, run the agent path end to end,
# and check branding, the print route, overnight order and the hidden features' APIs.
# Usage: tools/smoke.sh IMAGE [PORT]      (needs docker, python3, curl; OSRM/Overpass reachable for fill)
set -euo pipefail
img=${1:?usage: smoke.sh IMAGE [PORT]}; port=${2:-18794}
here=$(cd "$(dirname "$0")/.." && pwd)
name=rmp-smoke-$$; tmp=$(mktemp -d); trap 'docker rm -f $name >/dev/null 2>&1; docker volume rm -f $name-data $name-up >/dev/null 2>&1; rm -rf "$tmp"' EXIT
umask 077
python3 -c 'import secrets;print(secrets.token_urlsafe(18))' > "$tmp/pw1"; python3 -c 'import secrets;print(secrets.token_urlsafe(18))' > "$tmp/pw2"
docker run -d --name $name -p 127.0.0.1:$port:3000 -e NODE_ENV=production -e COOKIE_SECURE=false -e TZ=America/Detroit \
  -e ENCRYPTION_KEY=$(openssl rand -hex 32) -e ADMIN_EMAIL=smoke@rmp.local -e ADMIN_PASSWORD="$(cat "$tmp/pw1")" -e DEFAULT_LANGUAGE=en \
  -v $name-data:/app/data -v $name-up:/app/uploads "$img" >/dev/null
for i in $(seq 1 90); do curl -sf http://127.0.0.1:$port/api/health/ready >/dev/null && break; sleep 2; done
curl -sf http://127.0.0.1:$port/api/health/ready >/dev/null || { docker logs $name | tail -40; exit 1; }
fail() { echo "SMOKE FAIL: $*" >&2; exit 1; }
export RMP_URL=http://127.0.0.1:$port RMP_EMAIL=smoke@rmp.local RMP_PASSWORD_FILE="$tmp/pw1" RMP_SESSION_DIR="$tmp/s"
rmp() { python3 "$here/tools/rmp.py" "$@"; }
rmp set-password --new-file "$tmp/pw2" >/dev/null
rm -rf "$tmp/s"
# branding: page title, manifest, no TREK logo files
html=$(curl -sf http://127.0.0.1:$port/)
grep -q '<title>RMP</title>' <<<"$html" || fail "page title is not RMP"
curl -sf http://127.0.0.1:$port/manifest.webmanifest | grep -q '"short_name":"RMP"' || fail "PWA manifest name"
for f in icons/trek-loading-dark.gif icons/trek-loading-light.gif; do
  [ "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:$port/$f)" != "200" ] || ! curl -s http://127.0.0.1:$port/$f | head -c 6 | grep -q GIF || fail "TREK asset $f still served"
done
# agent path
rmp bootstrap --prune-categories >/dev/null
ev=$(rmp import "$here/agent/examples/snodrift2026-event.json" | python3 -c 'import json,sys;print(json.load(sys.stdin)["trip_id"])')
c1=$(rmp branch "$ev" --car 262 | python3 -c 'import json,sys;d=json.load(sys.stdin);assert d["rows_with_participants"]>0 and d["bookings_with_travelers"]>0, d;print(d["trip_id"])')
c2=$(rmp branch "$ev" --car 985 | python3 -c 'import json,sys;print(json.load(sys.stdin)["trip_id"])')
a=$(rmp fill "$c1"); b=$(rmp fill "$c1")
python3 - "$a" "$b" <<'PY' || fail "fill is not idempotent"
import json,sys; a,b=(json.loads(x) for x in sys.argv[1:3]); assert a['added']==b['added']==b['removed'] and a['added']>0, (a,b)
PY
# overnight order: in Friday's day list the 00:45 stop must come after every evening stop (server order_index)
python3 "$here/tools/check_overnight.py" "$c1" || fail "overnight order"
# share link + calendar feed (crew without logins)
sh=$(rmp share "$c1")
url=$(python3 -c 'import json,sys;print(json.loads(sys.argv[1])["share_url"])' "$sh"); feed=$(python3 -c 'import json,sys;print(json.loads(sys.argv[1])["calendar_feed"])' "$sh")
tok=${url##*/}; curl -sf http://127.0.0.1:$port/api/shared/$tok >/dev/null || fail "share link"
ics=$(curl -sf "http://127.0.0.1:$port/api/feed/trip/${feed##*/}") || fail "calendar feed"
grep -q 'PRODID:-//RMP//' <<<"$ics" || fail "calendar PRODID"
grep -q 'DTSTART;TZID=America/Detroit:20260207T004500' <<<"$ics" || fail "after-midnight row not on the next calendar day"
# print route is served (client-rendered page)
[ "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:$port/trips/$c1/print)" = 200 ] || fail "print route"
# hidden features keep their data/API: budget + transports endpoints still answer for an admin
rmp check "$c2" >/dev/null
echo "SMOKE OK: event $ev, cars $c1 $c2"
