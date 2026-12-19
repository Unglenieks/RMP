#!/usr/bin/env bash
# Smoke test an RMP image: boot it with throwaway volumes, run the agent path end to end,
# and check branding, the print route and the old fuel link, the fuel plan, overnight order and the hidden features' APIs.
# Usage: tools/smoke.sh IMAGE [PORT]      (needs docker, python3, curl; OSRM/Overpass reachable for fill)
set -euo pipefail
img=${1:?usage: smoke.sh IMAGE [PORT]}; port=${2:-18794}
here=$(cd "$(dirname "$0")/.." && pwd)
name=rmp-smoke-$$; tmp=$(mktemp -d); trap 'docker rm -f $name >/dev/null 2>&1; docker volume rm -f $name-data $name-up >/dev/null 2>&1; rm -rf "$tmp"' EXIT
umask 077
for f in pw1 pw2; do python3 -c 'import secrets;print(secrets.token_urlsafe(18)+"Aa1!")' > "$tmp/$f"; done  # policy: upper, lower, digit, special
docker run -d --name $name -p 127.0.0.1:$port:3000 -e NODE_ENV=production -e COOKIE_SECURE=false -e TZ=America/Detroit \
  -e ENCRYPTION_KEY=$(openssl rand -hex 32) -e ADMIN_EMAIL=smoke@rmp.local -e ADMIN_PASSWORD="$(cat "$tmp/pw1")" -e DEFAULT_LANGUAGE=en \
  -v $name-data:/app/data -v $name-up:/app/uploads "$img" >/dev/null
for i in $(seq 1 90); do curl -sf http://127.0.0.1:$port/api/health/ready >/dev/null && break; sleep 2; done
curl -sf http://127.0.0.1:$port/api/health/ready >/dev/null || { docker logs $name | tail -40; exit 1; }
fail() { echo "SMOKE FAIL: $*" >&2; exit 1; }
export RMP_URL=http://127.0.0.1:$port RMP_EMAIL=smoke@rmp.local RMP_PASSWORD_FILE="$tmp/pw1" RMP_SESSION_DIR="$tmp/s"
export RMP_HERE="$here"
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
import json,sys; a,b=(json.loads(x) for x in sys.argv[1:3]); assert a['added']>0 and b['kept']==a['added'] and b['added']==b['removed']==0, (a,b)
PY
# overnight order: in Friday's day list the 00:45 stop must come after every evening stop (server order_index)
python3 "$here/tools/check_overnight.py" "$c1" || fail "overnight order"
# share link + calendar feed (crew without logins)
sh=$(rmp share "$c1")
url=$(python3 -c 'import json,sys;print(json.loads(sys.argv[1])["share_url"])' "$sh"); feed=$(python3 -c 'import json,sys;print(json.loads(sys.argv[1])["calendar_feed"])' "$sh")
tok=${url##*/}; curl -sf http://127.0.0.1:$port/api/shared/$tok >/dev/null || fail "share link"
# the crew brief only with --brief: contacts/car/fuel notes and each row's people by name (field test 2)
curl -sf http://127.0.0.1:$port/api/shared/$tok | python3 -c 'import json,sys; d=json.load(sys.stdin); sys.exit(0 if not d.get("rmp_brief") else 1)' || fail "crew brief shared without --brief"
# the token feed (anyone with the link) carries no booking references while the brief is off
curl -sf "$feed" | python3 -c 'import sys; t=sys.stdin.read().replace("\r\n ",""); sys.exit(1 if "Confirmation" in t or "VRBO-DEMO" in t else 0)' || fail "booking reference in the public feed"
sh2=$(rmp share "$c1" --brief); tok2=$(python3 -c 'import json,sys;print(json.loads(sys.argv[1])["share_url"].rsplit("/",1)[1])' "$sh2")
curl -sf http://127.0.0.1:$port/api/shared/$tok2 | python3 -c '
import json,sys; d=json.load(sys.stdin); b=d.get("rmp_brief") or {}
titles={n["title"].lower() for n in b.get("notes",[])}
people=[p for rows in d.get("assignments",{}).values() for a in rows for p in a.get("rmp_people") or []]
assert {"car","fuel"} <= titles, titles
assert people and not any(p.startswith("guest-") for p in people), people[:5]' || fail "crew brief"
# a lodging booking on the share link carries its stay's days (TREK stores accommodation_id as text: "2.0")
curl -sf http://127.0.0.1:$port/api/shared/$tok2 | python3 -c '
import json,sys; d=json.load(sys.stdin); st=[r for r in d.get("reservations",[]) if r.get("accommodation_id") is not None]
assert st and all(r.get("accommodation_start_day_id") for r in st), [(r.get("accommodation_id"), r.get("accommodation_start_day_id")) for r in st]' || fail "shared stay days"
ics=$(curl -sf "http://127.0.0.1:$port/api/feed/trip/${feed##*/}") || fail "calendar feed"
grep -q 'PRODID:-//RMP//' <<<"$ics" || fail "calendar PRODID"
grep -q 'DTSTART;TZID=America/Detroit:20260207T004500' <<<"$ics" || fail "after-midnight row not on the next calendar day"
grep -q 'SUMMARY:FCO Leg 1' <<<"$ics" || fail "timed day note is not its own calendar event"
# a note time with detail ("00:25 Meet by trailer") is an event on the next calendar day
python3 - "$c1" <<'PY' || fail "could not add a detailed timed note"
import os, sys
sys.path.insert(0, os.path.join(os.environ['RMP_HERE'], 'tools')); import rmp
a = rmp.Api(); a.login(); b = a.call('GET', f'/trips/{sys.argv[1]}/bundle')
fri = next(d for d in b['days'] if d['date'] == '2026-02-06')
a.call('POST', f"/trips/{sys.argv[1]}/days/{fri['id']}/notes", {'text': 'Smoke: trailer check', 'time': '00:25 Meet by trailer'})
PY
ics=$(curl -sf "http://127.0.0.1:$port/api/feed/trip/${feed##*/}")
grep -q 'SUMMARY:Smoke: trailer check' <<<"$ics" && grep -q 'DTSTART;TZID=America/Detroit:20260207T002500' <<<"$ics" || fail "timed note with detail missing from the calendar or on the wrong day"
# a place-less row names its people (day_notes.rmp_people): stored, on the share page and in the feed with the brief on
python3 - "$c1" <<'PY' || fail "note people not stored"
import os, sys
sys.path.insert(0, os.path.join(os.environ['RMP_HERE'], 'tools')); import rmp
a = rmp.Api(); a.login(); b = a.call('GET', f'/trips/{sys.argv[1]}/bundle')
fri = next(d for d in b['days'] if d['date'] == '2026-02-06')
g = [m['id'] for m in a.call('GET', f'/trips/{sys.argv[1]}/members')['members'] if m.get('is_guest')][:2]
a.call('POST', f"/trips/{sys.argv[1]}/days/{fri['id']}/notes", {'text': 'Smoke: tow crew leaves', 'time': '05:45', 'rmp_people': g})
b = a.call('GET', f'/trips/{sys.argv[1]}/bundle')
n = next(n for d in b['days'] for n in d.get('notes_items', []) if n['text'] == 'Smoke: tow crew leaves')
assert sorted(rmp.note_people(n)) == sorted(g), n
PY
curl -sf http://127.0.0.1:$port/api/shared/$tok2 | python3 -c '
import json,sys; d=json.load(sys.stdin)
n=[x for v in d.get("dayNotes",{}).values() for x in v if x["text"]=="Smoke: tow crew leaves"]
assert n and len(n[0].get("rmp_people") or [])==2, n' || fail "note people on the share page"
ics=$(curl -sf "http://127.0.0.1:$port/api/feed/trip/${feed##*/}")
python3 - "$ics" <<'PY' || fail "note people in the calendar feed"
import sys
t = sys.argv[1].replace('\r\n ', '')
ev = [e for e in t.split('BEGIN:VEVENT') if 'SUMMARY:Smoke: tow crew leaves' in e]
assert ev and ev[0].count('ATTENDEE;CN=') == 2 and 'Who: ' in ev[0], ev[:1]
PY
curl -sf "$feed" | python3 -c 'import sys; t=sys.stdin.read().replace("\r\n ",""); sys.exit(0 if "Confirmation" in t else 1)' || fail "booking codes missing from the feed with the brief on"
# a stage track saved on an existing venue (field test 4, B1), and read back
python3 - "$c1" <<'PY' || fail "stage track not stored on an existing venue"
import json, os, sys
sys.path.insert(0, os.path.join(os.environ['RMP_HERE'], 'tools')); import rmp
a = rmp.Api(); a.login(); b = a.call('GET', f'/trips/{sys.argv[1]}/bundle'); p = b['places'][0]
a.call('PUT', f"/trips/{sys.argv[1]}/places/{p['id']}", {'route_geometry': json.dumps([[45.0, -79.0], [45.01, -79.01]])})
q = next(x for x in a.call('GET', f'/trips/{sys.argv[1]}/bundle')['places'] if x['id'] == p['id'])
assert json.loads(q['route_geometry'] or '[]') == [[45.0, -79.0], [45.01, -79.01]], q.get('route_geometry')
a.call('PUT', f"/trips/{sys.argv[1]}/places/{p['id']}", {'route_geometry': None})
PY
# with the brief: booking codes on the share page, and the brief links the calendar feed (field test 4, B8/F5)
curl -sf http://127.0.0.1:$port/api/shared/$tok2 | python3 -c '
import json,sys; d=json.load(sys.stdin)
assert any(r.get("rmp_code") for r in d.get("reservations",[])), [r.get("rmp_code") for r in d.get("reservations",[])]
assert (d.get("rmp_brief") or {}).get("feed_token"), "no feed token in the brief"' || fail "booking codes / feed link with the brief"
# a zone written in the row wins (crew calling home from the event)
python3 - "$c1" <<'PY' || fail "could not add a zoned note"
import os, sys
sys.path.insert(0, os.path.join(os.environ['RMP_HERE'], 'tools')); import rmp
a = rmp.Api(); a.login(); b = a.call('GET', f'/trips/{sys.argv[1]}/bundle')
fri = next(d for d in b['days'] if d['date'] == '2026-02-06')
a.call('POST', f"/trips/{sys.argv[1]}/days/{fri['id']}/notes", {'text': 'Smoke: call the shop (CT)', 'time': '20:00'})
PY
ics=$(curl -sf "http://127.0.0.1:$port/api/feed/trip/${feed##*/}")
grep -A2 'SUMMARY:Smoke: call the shop (CT)' <<<"$ics" >/dev/null && grep -q 'DTSTART;TZID=America/Chicago:20260206T200000' <<<"$ics" || fail "zone written in a note (CT) not used by the calendar feed"
# bookings: a zone written in the booking wins over its place; a 00:30 booking belongs to the night before
python3 - "$c1" <<'PY' || fail "could not add the zone and night bookings"
import os, sys
sys.path.insert(0, os.path.join(os.environ['RMP_HERE'], 'tools')); import rmp
a = rmp.Api(); a.login(); t = sys.argv[1]; b = a.call('GET', f'/trips/{t}/bundle')
fri = next(d for d in b['days'] if d['date'] == '2026-02-06'); pid = b['places'][0]['id']
a.call('POST', f'/trips/{t}/reservations', {'title': 'Smoke call 08:30 (CT)', 'type': 'other', 'place_id': pid, 'reservation_time': '2026-02-06T08:30'})
a.call('POST', f'/trips/{t}/reservations', {'title': 'Smoke night tow', 'type': 'other', 'day_id': fri['id'], 'end_day_id': fri['id'], 'reservation_time': '2026-02-07T00:30', 'reservation_end_time': '2026-02-07T01:15'})
a.call('POST', f'/trips/{t}/reservations', {'title': 'Smoke night call', 'type': 'other', 'day_id': fri['id'], 'reservation_time': '2026-02-07T00:20'})
bad = rmp.misfiled_bookings(a.call('GET', f'/trips/{t}/bundle'))
assert not bad, [r['title'] for r in bad]
PY
ics=$(curl -sf "http://127.0.0.1:$port/api/feed/trip/${feed##*/}")
grep -q 'DTSTART;TZID=America/Chicago:20260206T083000' <<<"$ics" || fail "zone written in a booking (CT) lost to its place"
# a place-less night booking takes the zone of the night before (Friday's lodging, Eastern), on Saturday's date
python3 - "$ics" <<'PY' || fail "night booking not in the previous rally day's zone"
import sys
ev = [e for e in sys.argv[1].split('BEGIN:VEVENT') if 'SUMMARY:Smoke night call' in e]
assert ev and 'DTSTART;TZID=America/Detroit:20260207T002000' in ev[0], ev
PY
# a booking naming two zones ends in the second; a row without an end is a 15-minute point, not TREK's hour
python3 - "$c1" <<'PY' || fail "could not add the two-zone booking"
import os, sys
sys.path.insert(0, os.path.join(os.environ['RMP_HERE'], 'tools')); import rmp
a = rmp.Api(); a.login()
a.call('POST', f'/trips/{sys.argv[1]}/reservations', {'title': 'Smoke flight SEA 07:00 (PT) → MQT 18:05 (ET)', 'type': 'other', 'reservation_time': '2026-02-08T07:00', 'reservation_end_time': '2026-02-08T18:05'})
PY
ics=$(curl -sf "http://127.0.0.1:$port/api/feed/trip/${feed##*/}")
grep -q 'DTSTART;TZID=America/Los_Angeles:20260208T070000' <<<"$ics" && grep -q 'DTEND;TZID=America/New_York:20260208T180500' <<<"$ics" || fail "two-zone booking not split across its zones"
python3 - "$ics" <<'PY' || fail "rows without an end are not 15-minute events"
import re, sys
ev = [e for e in sys.argv[1].split('BEGIN:VEVENT') if 'SUMMARY:Crew arrives at lodging' in e]
assert ev, 'no lodging-arrival event'
s = re.search(r'DTSTART[^:]*:\d{8}T(\d{2})(\d{2})', ev[0]); e = re.search(r'DTEND[^:]*:\d{8}T(\d{2})(\d{2})', ev[0])
assert s and e and (int(e[1]) * 60 + int(e[2])) - (int(s[1]) * 60 + int(s[2])) == 15, ev[0]
PY
# hidden features keep their API: Transports is only a hidden tab, its reservations API must still answer
python3 - "$c1" <<'PY' || fail "reservations API (hidden Transports tab) does not answer"
import os, sys, pathlib
sys.path.insert(0, os.path.join(os.environ['RMP_HERE'], 'tools')); import rmp
a = rmp.Api(); a.login(); r = a.call('GET', f'/trips/{sys.argv[1]}/reservations'); assert 'reservations' in r, r
PY
# a branched car never inherits another car's vehicle values
python3 - "$c2" <<'PY' || fail "car note of a branch carries another car's values"
import os, sys
sys.path.insert(0, os.path.join(os.environ['RMP_HERE'], 'tools')); import rmp
a = rmp.Api(); a.login(); notes = rmp.unwrap(a.call('GET', f'/trips/{sys.argv[1]}/collab/notes'), 'notes')
car = next(n for n in notes if n['title'] == 'Car'); assert 'Car: 985' in car['content'] and '15.9' not in car['content'], car['content']
PY
# print route and the old fuel link are served (client-rendered; /fuel opens the Fuel note, P9)
[ "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:$port/trips/$c1/print)" = 200 ] || fail "print route"
[ "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:$port/trips/$c1/fuel)" = 200 ] || fail "old fuel link"
# fuel plan: the branch keeps the Fuel note and marks per-car figures; with car 262's figures the
# schedule adds up to the event totals and needs no warnings (computed by the same fuel.ts the notes and printout use)
python3 - "$c1" "$c2" > "$tmp/notes.json" <<'PY' || fail "fuel notes on the branches"
import json, os, re, sys
sys.path.insert(0, os.path.join(os.environ['RMP_HERE'], 'tools')); import rmp
a = rmp.Api(); a.login()
n2 = rmp.unwrap(a.call('GET', f'/trips/{sys.argv[2]}/collab/notes'), 'notes')
car2 = next(n for n in n2 if n['title'] == 'Car')['content']
assert 'Stage MPG: (confirm for car 985)' in car2 and 'Reserve %: 15' in car2, car2
assert any(n['title'] == 'Fuel' for n in n2), 'Fuel note not copied'
n1 = rmp.unwrap(a.call('GET', f'/trips/{sys.argv[1]}/collab/notes'), 'notes')
car = next(n for n in n1 if n['title'] == 'Car')
content = car['content']
for k, v in (('Tank (gal)', '15'), ('Stage MPG', '6'), ('Transit MPG', '16')):
    content = re.sub(rf'^{re.escape(k)}:.*$', f'{k}: {v}', content, flags=re.M)
a.call('PUT', f"/trips/{sys.argv[1]}/collab/notes/{car['id']}", {'content': content})
print(json.dumps({'notes': rmp.unwrap(a.call('GET', f'/trips/{sys.argv[1]}/collab/notes'), 'notes')}))
PY
fuel=$(docker run --rm -i -v "$here":/w:ro --entrypoint node "$img" --experimental-strip-types --no-warnings /w/tools/fuel_check.mts < "$tmp/notes.json") || fail "fuel check did not run"
python3 - "$fuel" <<'PY' || fail "fuel plan of car 262: $fuel"
import json, sys; f = json.loads(sys.argv[1])
assert f['missing'] == [] and f['skipped'] == 0 and f['stage'] == 98.4 and f['transit'] == 152.6 and f['stops'] == 6 and f['warnings'] == 0, f
PY
rmp check "$c2" >/dev/null
echo "SMOKE OK: event $ev, cars $c1 $c2; fuel $fuel"
