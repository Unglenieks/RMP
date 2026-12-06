#!/usr/bin/env python3
"""rmp: the agent and admin CLI for an RMP instance (REST API, standard library only).

    rmp bootstrap                       apply RMP's admin defaults (addons, categories, defaults, permissions, backups)
    rmp import PLAN.json [--replace]    create an event trip from a reviewed plan JSON (agent/plan.schema.json)
    rmp branch TRIP --car 262 [--title T] [--owner EMAIL]  copy an event trip into a car plan, keeping people,
                                        participants and travelers; --owner hands it to the crew chief
    rmp fill TRIP [--rules F]           add or refresh ⚙ assumption rows (wake, meals, drive legs, bed, check-in/out)
    rmp handover TRIP EMAIL             make a crew chief's account the car plan's owner (adds them as a member first)
    rmp share TRIP [--brief]            create the read-only share link and calendar feed, print both URLs;
                                        --brief adds the crew brief (contacts, fuel plan, who is on each row)
    rmp shift TRIP DATE MINUTES [--from HH:MM] [--until HH:MM] [--match RE] [--dry-run]  move a car's controls by its start offset
    rmp merge-guest TRIP                (as the owner) merge the crew chief's guest into their account
    rmp check TRIP [--fix]              print a one-screen summary; report (and with --fix repair) bookings filed on the wrong day
    rmp set-password --new-file F       change this account's password (the first admin must)
    rmp validate PLAN.json              check a plan JSON offline

Connection: RMP_URL (e.g. https://rmp.home.unglenieks.com), RMP_EMAIL, and RMP_PASSWORD or
RMP_PASSWORD_FILE. One login per run: RMP/TREK allows 10 logins per 15 minutes per address.
TRIP is a trip id or an exact trip title.
"""
from __future__ import annotations

import argparse
import http.cookiejar
import json
import math
import os
import pathlib
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

HERE = pathlib.Path(__file__).resolve().parent
AUTO = '⚙'  # prefix of every row `rmp fill` owns; it deletes and re-adds only these
OSRM = 'https://routing.openstreetmap.de/routed-car/route/v1/driving'
UA = 'rmp-cli/1 (Radix Movement Plan)'


# ── HTTP ────────────────────────────────────────────────────────────────────────
class Api:
    def __init__(self) -> None:
        self.base = os.environ.get('RMP_URL', 'http://127.0.0.1:3000').rstrip('/')
        self.jar = http.cookiejar.CookieJar()
        self.op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.jar))
        self.token: str | None = None

    def cache_path(self) -> pathlib.Path:
        host = urllib.parse.urlsplit(self.base).netloc.replace(':', '_') or 'local'
        return pathlib.Path(os.environ.get('RMP_SESSION_DIR', pathlib.Path.home() / '.cache/rmp/sessions')) / f'{host}.json'

    def login(self) -> None:
        """Reuse a cached session when it still works; otherwise log in once and cache it (0600)."""
        cache = self.cache_path()
        if cache.exists():
            try:
                self.token = json.loads(cache.read_text()).get('token')
                if self.token and self.call('GET', '/auth/me', ok404=True, quiet401=True) not in (None, False):
                    return
            except (ValueError, OSError):
                pass
            self.token = None
        self.fresh_login()
        cache.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        old = os.umask(0o077)
        try:
            cache.write_text(json.dumps({'token': self.token}))
        finally:
            os.umask(old)

    def fresh_login(self) -> None:
        email = os.environ.get('RMP_EMAIL')
        pw = os.environ.get('RMP_PASSWORD')
        if not pw and os.environ.get('RMP_PASSWORD_FILE'):
            pw = pathlib.Path(os.environ['RMP_PASSWORD_FILE']).read_text().strip()
        if not email or not pw:
            sys.exit('rmp: set RMP_EMAIL and RMP_PASSWORD (or RMP_PASSWORD_FILE)')
        r = self.call('POST', '/auth/login', {'email': email, 'password': pw}, retry429=False)
        if r.get('mfa_required'):
            sys.exit('rmp: this account has two-factor sign-in; use an agent account without it')
        self.token = r.get('token')

    def call(self, method: str, path: str, body=None, *, ok404=False, retry429=True, quiet401=False, raw=False):
        url = self.base + '/api' + path
        data = None if body is None else json.dumps(body).encode()
        headers = {'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', 'User-Agent': UA}
        if self.token:
            headers['Authorization'] = 'Bearer ' + self.token
        for attempt in range(6):
            req = urllib.request.Request(url, data=data, method=method, headers=headers)
            try:
                with self.op.open(req, timeout=60) as resp:
                    text = resp.read().decode()
                    if raw:
                        return text
                    return json.loads(text) if text else {}
            except urllib.error.HTTPError as e:
                msg = e.read().decode()[:600]
                if e.code == 404 and ok404:
                    return None
                if e.code == 401 and quiet401:
                    return False
                if e.code == 429 and retry429 and attempt < 5:
                    time.sleep(min(60, 5 * 2 ** attempt))
                    continue
                raise SystemExit(f'rmp: {method} {path} -> HTTP {e.code}: {msg}')
        raise SystemExit(f'rmp: {method} {path} kept hitting the rate limit')


def unwrap(r, *keys):
    for k in keys:
        if isinstance(r, dict) and k in r:
            return r[k]
    return r


def find_trip(api: Api, ref: str) -> dict:
    trips = unwrap(api.call('GET', '/trips'), 'trips')
    archived = unwrap(api.call('GET', '/trips?archived=1'), 'trips') or []
    for t in list(trips) + list(archived):
        if str(t['id']) == str(ref) or t['title'] == ref:
            return t
    sys.exit(f'rmp: no trip {ref!r}')


def hhmm(minutes: int) -> str:
    minutes %= 24 * 60
    return f'{minutes // 60:02d}:{minutes % 60:02d}'


def mins(t: str | None) -> int | None:
    if not t:
        return None
    m = re.search(r'(?:^|T)(\d{1,2}):(\d{2})', t)
    return int(m.group(1)) * 60 + int(m.group(2)) if m else None


CUTOFF = 4 * 60


def rally(m: int | None) -> int | None:
    return None if m is None else (m + 1440 if m < CUTOFF else m)


# ── bootstrap ───────────────────────────────────────────────────────────────────
RADIX_CATEGORIES = [  # name, colour, lucide icon (Admin → Personalization)
    ('Rally HQ', '#00d4e8', 'Flag'), ('Service park', '#1676d6', 'Car'), ('Parc exposé/fermé', '#7c3aed', 'ParkingSquare'),
    ('Tech', '#0ea5e9', 'Activity'), ('Lodging', '#3b82f6', 'BedDouble'), ('Stage/recce', '#16a34a', 'Navigation'),
    ('Fuel', '#f59e0b', 'Fuel'), ('Parts', '#64748b', 'Store'), ('Tires', '#475569', 'Store'),
    ('Grocery', '#0d9488', 'ShoppingBasket'), ('Hardware', '#b45309', 'Store'), ('Medical', '#ef4444', 'Cross'),
    ('Food', '#ec4899', 'Utensils'),
]
USER_DEFAULTS = {
    'dark_mode': 'dark', 'temperature_unit': 'fahrenheit', 'distance_unit': 'imperial', 'time_format': '24h',
    'week_start': 'sunday', 'date_format': 'MM/DD/YYYY', 'default_currency': 'USD',
    'map_tile_url': 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png',  # raster (Leaflet) maps
    'maplibre_style': 'https://tiles.openfreemap.org/styles/dark',                     # vector maps (default provider)
}
ADDONS_OFF = ['budget', 'journey', 'vacay', 'atlas', 'collections', 'tours', 'roadtrip', 'naver_list_import',
              'llm_parsing', 'ai_assistant', 'airtrail', 'dawarich', 'immich', 'synologyphotos',
              'paperless', 'papra', 'nextcloud', 'opencloud', 'synologydrive']
ADDONS_ON = ['packing', 'documents', 'collab', 'mcp']


def cmd_bootstrap(api: Api, args) -> None:
    addons = {a['id']: a for a in unwrap(api.call('GET', '/admin/addons'), 'addons')}
    for aid in ADDONS_OFF:
        if aid in addons and addons[aid]['enabled']:
            api.call('PUT', f'/admin/addons/{aid}', {'enabled': False})
    for aid in ADDONS_ON:
        if aid in addons and not addons[aid]['enabled']:
            api.call('PUT', f'/admin/addons/{aid}', {'enabled': True})
    api.call('PUT', '/admin/collab-features', {'chat': False, 'notes': True, 'links': False, 'polls': False, 'whatsnext': False})
    api.call('PUT', '/auth/app-settings', {'password_registration': 'false', 'allow_registration': 'false',
                                          'oidc_registration': 'false', 'mail_ingest_enabled': 'false'})
    api.call('PUT', '/admin/default-user-settings', USER_DEFAULTS)
    # Defaults reach accounts created later; the admin running this gets them directly.
    api.call('POST', '/settings/bulk', {'settings': {**USER_DEFAULTS, 'language': 'en'}})
    # Members edit days, places, bookings, lists and notes; only the owner (or admin) deletes trips and manages sharing.
    api.call('PUT', '/admin/permissions', {'permissions': {
        'trip_create': 'admin', 'trip_edit': 'trip_owner', 'trip_delete': 'trip_owner', 'trip_archive': 'trip_owner',
        'member_manage': 'trip_owner', 'share_manage': 'trip_owner', 'place_edit': 'trip_member', 'day_edit': 'trip_member',
        'reservation_edit': 'trip_member', 'packing_edit': 'trip_member', 'collab_edit': 'trip_member',
        'file_upload': 'trip_member', 'file_edit': 'trip_member', 'file_delete': 'trip_member',
    }})
    cats = {c['name']: c for c in unwrap(api.call('GET', '/categories'), 'categories')}
    for name, color, icon in RADIX_CATEGORIES:
        if name not in cats:
            api.call('POST', '/categories', {'name': name, 'color': color, 'icon': icon})
        elif cats[name].get('color') != color or cats[name].get('icon') != icon:
            api.call('PUT', f"/categories/{cats[name]['id']}", {'name': name, 'color': color, 'icon': icon})
    if args.prune_categories:
        keep = {n for n, _, _ in RADIX_CATEGORIES}
        for name, c in cats.items():
            if name not in keep:
                api.call('DELETE', f"/categories/{c['id']}")
    tpls = unwrap(api.call('GET', '/admin/packing-templates'), 'templates') or []
    if not any(t.get('name') == 'RRC trailer load' for t in tpls):
        tpl = unwrap(api.call('POST', '/admin/packing-templates', {'name': 'RRC trailer load'}), 'template')
        for cat, items in TRAILER_TEMPLATE.items():
            c = unwrap(api.call('POST', f"/admin/packing-templates/{tpl['id']}/categories", {'name': cat}), 'category')
            for it in items:
                api.call('POST', f"/admin/packing-templates/{tpl['id']}/categories/{c['id']}/items", {'name': it})
    api.call('PUT', '/backup/auto-settings', {'enabled': True, 'interval': 'daily', 'keep_days': 14, 'hour': 3})
    print('bootstrap: addons, collab notes-only, invite-only, defaults (dark, °F, mi, 24 h, USD), permissions, '
          f'{len(RADIX_CATEGORIES)} Radix categories, trailer template, daily backups')


TRAILER_TEMPLATE = {
    'Car & support': ['Jacks and stands', 'Spare wheel sets', 'Fuel jugs + funnel', 'Tow straps'],
    'Tools & spares': ['Tool chest', 'Spares bin', 'Fluids (oil, coolant, brake)', 'Tape, zip ties, safety wire'],
    'Service area': ['Pop-up and weights', 'Lights and generator', 'Heater', 'Ground tarp', 'Trash bags', 'Fire extinguisher'],
}


# ── import ──────────────────────────────────────────────────────────────────────
def cmd_import(api: Api, args) -> None:
    plan = json.loads(pathlib.Path(args.plan).read_text())
    validate_plan(plan)
    ev = plan['event']
    for t in unwrap(api.call('GET', '/trips'), 'trips'):
        if t['title'] == ev['title']:
            if not args.replace:
                sys.exit(f"rmp: trip {ev['title']!r} exists (id {t['id']}); use --replace to rebuild it")
            api.call('DELETE', f"/trips/{t['id']}")
    trip = unwrap(api.call('POST', '/trips', {'title': ev['title'], 'description': ev.get('description', ''),
                                              'start_date': ev['start_date'], 'end_date': ev['end_date'], 'currency': 'USD'}), 'trip')
    tid = trip['id']
    days = {d['date']: d for d in unwrap(api.call('GET', f'/trips/{tid}/days'), 'days')}
    for d in plan.get('days', []):
        if d['date'] not in days:
            sys.exit(f"rmp: day {d['date']} is outside the event dates")
        if d.get('title'):
            api.call('PUT', f"/trips/{tid}/days/{days[d['date']]['id']}", {'title': d['title']})
        # A day's note becomes an untimed note row: the chief can see and edit it in the day plan (TREK's own day
        # notes field has no editor in the app and went stale on the printout; field test 3, B2).
        # A row holds 500 characters; a longer note becomes several rows in order, split between sentences, never cut.
        for part in note_parts(str(d.get('notes') or '')):
            api.call('POST', f"/trips/{tid}/days/{days[d['date']]['id']}/notes", {'text': part, 'time': None})

    cats = {c['name']: c['id'] for c in unwrap(api.call('GET', '/categories'), 'categories')}
    P: dict[str, int] = {}
    for v in plan.get('venues', []):
        notes = ' · '.join(x for x in [v.get('notes'), f"Hours: {v['hours']}" if v.get('hours') else None] if x)
        body = {'name': v['name'], 'lat': v['lat'], 'lng': v['lng'], 'address': v.get('address'), 'phone': v.get('phone'),
                'notes': notes or None, 'transport_mode': 'driving', 'website': v.get('website'),
                'category_id': cats.get(v.get('type', ''))}
        if v.get('track'):  # the stage's own line on the map (Panel FT2 M2)
            body['route_geometry'] = json.dumps(track_points(v['track'], pathlib.Path(args.plan).parent))
        P[v['key']] = unwrap(api.call('POST', f'/trips/{tid}/places', {k: x for k, x in body.items() if x is not None}), 'place')['id']

    G: dict[str, int] = {}
    for p in plan.get('people', []):
        G[p['key']] = unwrap(api.call('POST', f'/trips/{tid}/guests', {'name': p['name'][:50]}), 'member', 'guest')['id']
    groups = plan.get('groups', {})

    def ids(who) -> list[int]:
        if not who:
            return []
        keys = groups.get(who, [who]) if isinstance(who, str) else [k for w in who for k in groups.get(w, [w])]
        return [G[k] for k in keys if k in G]

    names = {p['key']: p['name'] for p in plan.get('people', [])}

    def label(who) -> str:
        if not who:
            return ''
        return ', '.join(w if w in groups else names.get(w, w) for w in ([who] if isinstance(who, str) else who))

    n_rows = 0
    for r in plan.get('rows', []):
        did = days[r['date']]['id']
        if r.get('venue'):
            a = unwrap(api.call('POST', f"/trips/{tid}/days/{did}/assignments", {'place_id': P[r['venue']], 'notes': r['text']}), 'assignment')
            if r.get('time') or r.get('end'):
                api.call('PUT', f"/trips/{tid}/assignments/{a['id']}/time", {'place_time': r.get('time'), 'end_time': r.get('end')})
            if ids(r.get('who')):
                api.call('PUT', f"/trips/{tid}/assignments/{a['id']}/participants", {'user_ids': ids(r.get('who'))})
        else:
            # Never cut: validate refuses a row longer than a note holds. Its people are the note's own people
            # (rmp_people), not a "[A, B]" tag in the text (Panel FT2 F5).
            api.call('POST', f"/trips/{tid}/days/{did}/notes", {'text': row_text(plan, r), 'time': r.get('time'),
                                                                 **({'rmp_people': ids(r.get('who'))} if ids(r.get('who')) else {})})
        n_rows += 1

    for bk in plan.get('bookings', []):
        if bk.get('type', 'lodging') == 'lodging' and bk.get('venue'):
            api.call('POST', f'/trips/{tid}/accommodations', {
                'place_id': P[bk['venue']], 'start_day_id': days[bk['check_in_date']]['id'],
                'end_day_id': days[bk['check_out_date']]['id'], 'check_in': bk.get('check_in'), 'check_out': bk.get('check_out'),
                'confirmation': bk.get('confirmation'), 'notes': bk.get('notes')})
            res = unwrap(api.call('GET', f'/trips/{tid}/reservations'), 'reservations')
            mine = [x for x in res if x.get('accommodation_place_id') == P[bk['venue']]]
            if mine:
                if bk.get('title') or bk.get('status'):
                    api.call('PUT', f"/trips/{tid}/reservations/{mine[-1]['id']}",
                             {k: v for k, v in (('title', bk.get('title')), ('status', bk.get('status'))) if v})
                if ids(bk.get('who')):
                    api.call('PUT', f"/trips/{tid}/reservations/{mine[-1]['id']}/travelers", {'user_ids': ids(bk.get('who'))})
        else:
            body = {'title': bk['title'], 'type': bk.get('type') if bk.get('type') != 'lodging' else 'hotel',
                    'status': bk.get('status', 'pending'), 'location': bk.get('location'),
                    # An untimed booking (an entry, permits) stays untimed: lodging's 15:00/11:00 would be invented times.
                    'reservation_time': bk['check_in_date'] + (f"T{bk['check_in']}" if bk.get('check_in') else ''),
                    'reservation_end_time': bk['check_out_date'] + (f"T{bk['check_out']}" if bk.get('check_out') else ''),
                    'confirmation_number': bk.get('confirmation'), 'notes': bk.get('notes')}
            res = unwrap(api.call('POST', f'/trips/{tid}/reservations', {k: v for k, v in body.items() if v is not None}), 'reservation')
            if ids(bk.get('who')):
                api.call('PUT', f"/trips/{tid}/reservations/{res['id']}/travelers", {'user_ids': ids(bk.get('who'))})

    # A booking after midnight (a 00:30 pickup) belongs to the evening before, as `check --fix` files it.
    refile_bookings(api, tid, misfiled_bookings(api.call('GET', f'/trips/{tid}/bundle')))
    for cat, items in plan.get('checklists', {}).items():
        for it in items:
            api.call('POST', f'/trips/{tid}/todo', {'name': it, 'category': cat})
    for cat, items in plan.get('packing', {}).items():
        for it in items:
            api.call('POST', f'/trips/{tid}/packing', {'name': it, 'category': cat})
    for n in plan.get('notes', []):
        api.call('POST', f'/trips/{tid}/collab/notes', {'title': n['title'], 'content': n.get('content', '')})
    print(json.dumps({'trip_id': tid, 'title': ev['title'], 'venues': len(P), 'people': len(G), 'rows': n_rows,
                      'bookings': len(plan.get('bookings', []))}, ensure_ascii=False))


def row_text(plan: dict, r: dict) -> str:
    """A row's text as it is stored (import and validate agree). A place-less row's people are the note's own
    people (day_notes.rmp_people), so they no longer take room in its text."""
    return str(r.get('text') or '')


def people_tags(b: dict, plan: dict | None = None) -> tuple[list, list]:
    """Place-less rows whose text ends in a "[A, B]" people tag and that have no people of their own:
    ([(day id, note, text without the tag, user ids)], [(day id, note, names not resolved)])."""
    members = b.get('members', [])
    base = lambda x: re.sub(r'\s+', ' ', str(x or '').split('·')[0]).strip().lower()
    by_name = {}
    for m in members:
        by_name.setdefault(base(m.get('username')), m['id'])
        by_name.setdefault(re.sub(r'\s+', ' ', str(m.get('username') or '')).strip().lower(), m['id'])
    pnames = {p['key']: p['name'] for p in (plan or {}).get('people', [])}
    groups = {k.lower(): [base(pnames.get(x, x)) for x in v] for k, v in (plan or {}).get('groups', {}).items()}
    everyone = [m['id'] for m in members]
    found, left = [], []
    for d in b['days']:
        for n in d.get('notes_items', []):
            text = str(n.get('text') or '')
            m = re.search(r'\s*\[([^\]]+)\]\s*$', text)
            if not m or text.startswith(AUTO) or note_people(n):
                continue
            ids, unknown = [], []
            for w in [x.strip() for x in m.group(1).split(',') if x.strip()]:
                k = w.lower()
                if k in ('all team', 'everyone', 'whole team', 'all'):
                    ids += everyone
                elif base(w) in by_name or k in by_name:
                    ids.append(by_name.get(k, by_name.get(base(w))))
                elif k in groups and all(g in by_name for g in groups[k]):
                    ids += [by_name[g] for g in groups[k]]
                else:
                    unknown.append(w)
            if unknown:
                left.append((d['id'], n, unknown))
            else:
                found.append((d['id'], n, text[:m.start()].rstrip(), sorted(set(ids))))
    return found, left


def stop_zones(api, tid) -> dict[int, str]:
    """Each timed stop's zone, as the server resolved it from the venue's coordinates for the calendar
    (DTSTART;TZID=… on UID trek-assign-<id>): `fill` compares real minutes across a zone line with it (Panel FT3 R1,
    Sol: 08:00 Chicago to 09:20 Detroit is 20 minutes, not 80). Empty when the export can't be read."""
    try:
        ics = api.call('GET', f'/trips/{tid}/export.ics', raw=True)
    except SystemExit:
        return {}
    if not isinstance(ics, str):
        return {}
    ics = ics.replace('\r\n ', '').replace('\n ', '')
    out = {}
    for ev in ics.split('BEGIN:VEVENT')[1:]:
        u = re.search(r'^UID:trek-assign-(\d+)@', ev, re.M)
        z = re.search(r'^DTSTART;TZID=([^:\r\n]+):', ev, re.M) or re.search(r'^X-RMP-TZID:([^\r\n]+)', ev, re.M)
        if u and z:
            out[int(u.group(1))] = z.group(1)
    return out


_ABBR = {'EST': -5, 'EDT': -4, 'CST': -6, 'CDT': -5, 'MST': -7, 'MDT': -6, 'PST': -8, 'PDT': -7, 'AKST': -9, 'AKDT': -8}


def explicit_offsets(text: str | None) -> list[int]:
    """The fixed offsets (minutes) a row writes itself ("01:30 (CDT) to 02:30 (CST)": [-300, -360]); the app's
    rmpExplicitOffsets does the same, and the calendar exports such a row in UTC."""
    found = re.findall(r'\((EST|EDT|CST|CDT|MST|MDT|PST|PDT|AKST|AKDT)\)|\d{1,2}:\d{2}\s*(EST|EDT|CST|CDT|MST|MDT|PST|PDT|AKST|AKDT)\b', str(text or ''))
    return [_ABBR[a or b] * 60 for a, b in found]


def fixed_zone(offset_min: int) -> str:
    """An IANA fixed-offset zone for an offset ("Etc/GMT+6" is UTC-6)."""
    h = -offset_min // 60
    return f"Etc/GMT{'+' if h >= 0 else '-'}{abs(h)}"


def zone_offset(zone: str | None, date: str | None, minute: int = 720) -> int:
    """Minutes from UTC of a zone at a rally-day clock (minutes; 1440+ is after midnight, on the next civil date), so
    a night across a clock change counts its real length (Panel FT3 R2, Astra). 0 when unknown."""
    if not zone or not date:
        return 0
    try:
        import datetime as _dt
        import zoneinfo
        d = _dt.datetime.fromisoformat(f'{date}T00:00') + _dt.timedelta(minutes=minute)
        return int(d.replace(tzinfo=zoneinfo.ZoneInfo(zone)).utcoffset().total_seconds() // 60)
    except Exception:
        return 0


def utc_offset_at(zone: str | None, date: str | None, utc_minute: int) -> int:
    """Minutes from UTC of a zone at an instant: minutes after 00:00 UTC on the date (unambiguous, unlike a clock time)."""
    if not zone or not date:
        return 0
    try:
        import datetime as _dt
        import zoneinfo
        t = _dt.datetime.fromisoformat(f'{date}T00:00').replace(tzinfo=_dt.timezone.utc) + _dt.timedelta(minutes=utc_minute)
        return int(t.astimezone(zoneinfo.ZoneInfo(zone)).utcoffset().total_seconds() // 60)
    except Exception:
        return 0


def plan_metric(car: str, fuel: str) -> bool:
    """Same rule as the app's rmpPlanMetric (overlay rmp/fuel.ts): "Units: metric", or Car and Fuel notes in L and km."""
    u = re.search(r'^\s*units?\s*:\s*(\w+)', car, re.I | re.M)
    if u:
        return bool(re.match(r'(metric|si|km|l)', u.group(1), re.I))
    metric_keys = len(re.findall(r'\((l|km)\)|l/100\s*km|\bkm/l\b|^\s*[^:\n]*\b(litres?|liters?)\b[^:\n]*:', car, re.I | re.M))
    imperial_keys = len(re.findall(r'\((gal|mi|miles)\)|\bmpg\b', car, re.I))
    km_lines = len(re.findall(r'^\s*(stage|transit|ss|liaison)[^\n]*\d\s*km\b', fuel, re.I | re.M))
    mi_lines = len(re.findall(r'^\s*(stage|transit|ss|liaison)[^\n]*,\s*~?\s*[\d.]+\s*(mi|miles)?\s*$', fuel, re.I | re.M))
    return metric_keys + km_lines > imperial_keys + mi_lines


def note_people(n: dict) -> set[int]:
    """A day note's people (user ids) from its stored JSON list."""
    raw = n.get('rmp_people')
    if isinstance(raw, list):
        return {int(x) for x in raw}
    try:
        v = json.loads(raw or '[]')
        return {int(x) for x in v} if isinstance(v, list) else set()
    except (ValueError, TypeError):
        return set()


def note_parts(text: str, limit: int = 500) -> list[str]:
    """A note in pieces of at most `limit` characters, split after a sentence or line, else at a space."""
    text = text.strip()
    parts = []
    while len(text) > limit:
        cut = max(text.rfind('. ', 0, limit), text.rfind('\n', 0, limit), text.rfind('; ', 0, limit))
        cut = cut + 1 if cut > limit // 3 else (text.rfind(' ', 0, limit) if text.rfind(' ', 0, limit) > 0 else limit)
        parts.append(text[:cut].strip())
        text = text[cut:].strip()
    return parts + ([text] if text else [])


def validate_plan(plan: dict) -> None:
    errs = []
    for k in ('event', 'days', 'venues', 'rows'):
        if k not in plan:
            errs.append(f'missing {k}')
    vkeys = {v.get('key') for v in plan.get('venues', [])}
    pkeys = {p.get('key') for p in plan.get('people', [])} | set(plan.get('groups', {}))
    dates = {d.get('date') for d in plan.get('days', [])}
    for i, r in enumerate(plan.get('rows', [])):
        if r.get('venue') and r['venue'] not in vkeys:
            errs.append(f"rows[{i}] venue {r['venue']!r} unknown")
        if r.get('date') not in dates:
            errs.append(f"rows[{i}] date {r.get('date')!r} not in days")
        rendered = row_text(plan, r)
        if len(rendered) > 500:
            errs.append(f"rows[{i}] is {len(rendered)} characters; a row holds 500: shorten or split it")
        for k in ('time', 'end'):
            if r.get(k) and not re.fullmatch(r'([01]\d|2[0-3]):[0-5]\d', r[k]):
                errs.append(f"rows[{i}] {k} {r[k]!r} is not a 24 h HH:MM time")
        for w in ([r['who']] if isinstance(r.get('who'), str) else r.get('who') or []):
            if w not in pkeys:
                errs.append(f"rows[{i}] who {w!r} unknown")
    for i, bk in enumerate(plan.get('bookings', [])):
        for w in ([bk['who']] if isinstance(bk.get('who'), str) else bk.get('who') or []):
            if w not in pkeys:
                errs.append(f"bookings[{i}] who {w!r} unknown")
        if bk.get('venue') and bk['venue'] not in vkeys:
            errs.append(f"bookings[{i}] venue {bk['venue']!r} unknown")
        for k in ('check_in_date', 'check_out_date'):
            if bk.get(k) and bk[k] not in dates:
                errs.append(f"bookings[{i}] {k} {bk[k]!r} not in days")
        for k in ('check_in', 'check_out'):
            if bk.get(k) and not re.fullmatch(r'([01]\d|2[0-3]):[0-5]\d', bk[k]):
                errs.append(f"bookings[{i}] {k} {bk[k]!r} is not a 24 h HH:MM time")
    for i, v in enumerate(plan.get('venues', [])):
        if not isinstance(v.get('lat'), (int, float)) or not isinstance(v.get('lng'), (int, float)):
            errs.append(f"venues[{i}] {v.get('name')!r} needs lat/lng")
    for n in plan.get('notes', []):
        if re.match(r'^\s*fuel\b', n.get('title') or '', re.I):
            errs += [f'notes "Fuel" {e}' for e in fuel_schedule_problems(n.get('content') or '')]
    if errs:
        sys.exit('rmp: plan JSON has problems:\n  ' + '\n  '.join(errs))


# The Fuel note's grammar, as the Fuel page and printout read it (overlay/client/src/rmp/fuel.ts).
FUEL_LINE = re.compile(r'^(stage|ss|transit|liaison|road|fuel|refuel)\s*:\s*(.*)$', re.I)
FUEL_MILES = re.compile(r'(?:^|,\s*|\s+)(?<![-\d.\w,])(\d+(?:\.\d+)?)\s*(?:mi|miles?|km|kms|kilomet(?:re|er)s?)?\s*$', re.I)


def fuel_bare(body: str) -> str:
    """A Fuel-note distance without its estimate marks ("~14.2 km", "14.2 est"), as fuel.ts reads it."""
    body = re.sub(r'\s*\(?\b(?:est\.?|estimated|approx\.?)\)?\s*$', '', body, flags=re.I)
    return re.sub(r'~\s*(?=\d[\d.]*\s*(?:mi|miles?|km|kms|kilomet(?:re|er)s?)?\s*$)', '', body, flags=re.I)


def fuel_schedule_problems(text: str) -> list[str]:
    errs, items = [], 0
    for i, raw in enumerate(text.splitlines(), 1):
        line = re.sub(r'^\s*[-*•]\s*', '', raw).strip()
        if not line or line.startswith('#'):
            continue
        m = FUEL_LINE.match(line)
        if not m:
            errs.append(f'line {i} {raw.strip()!r}: start with Stage:, Transit: or Fuel:')
        elif m.group(1).lower() not in ('fuel', 'refuel') and not FUEL_MILES.search(fuel_bare(m.group(2))):
            errs.append(f'line {i} {raw.strip()!r}: miles go last ("…, 12.4")')
        elif m.group(1).lower() not in ('fuel', 'refuel') and re.search(r'\b(SS|TC|MTC|ATC|RZ|PC|SR|Leg|Stage|Service|Section)\s+\d+(?:\.\d+)?\s*$', fuel_bare(m.group(2)), re.I):
            errs.append(f'line {i} {raw.strip()!r}: a control number is not a distance; put the miles after a comma ("SS 12, 10.4")')
        else:
            items += 1
    if items == 0:
        errs.append('has no Stage/Transit/Fuel lines')
    return errs


# Car-note keys that belong to one car; a branched car plan marks them "(confirm for car N)".
# Distances and the team's reserve % stay from the event plan.
VEHICLE_KEYS = ('tank', 'mpg', 'stage mpg', 'transit mpg', 'stage l/', 'transit l/', 'l/100', 'start fuel', 'fuel economy', 'tires', 'tyres', 'vin', 'plate')


def car_note_for(content: str, car: str) -> str:
    """The Car note of a new car plan: event distances stay; this car's number is set, and
    vehicle-specific values (tank, MPG, …) are marked for confirmation so the printout never
    shows another car's fuel estimate."""
    out, seen_car = [], False
    for line in content.splitlines():
        m = re.match(r'^(\s*[-*]?\s*)([^:]{1,40}):\s*(.*)$', line)
        key = m.group(2).strip().lower() if m else ''
        if key == 'car':
            out.append(f'{m.group(1)}Car: {car}'); seen_car = True
        elif any(key.startswith(k) for k in VEHICLE_KEYS):
            out.append(f'{m.group(1)}{m.group(2).strip()}: (confirm for car {car})')
        else:
            out.append(line)
    if not seen_car:
        out.insert(0, f'Car: {car}')
    return '\n'.join(out)


# ── branch ──────────────────────────────────────────────────────────────────────
def cmd_branch(api: Api, args) -> None:
    src = find_trip(api, args.trip)
    sid = src['id']
    title = args.title or re.sub(r'\s*·\s*(Event plan|Event)\s*$', '', src['title']) + f' · Car {args.car}'
    sb = api.call('GET', f'/trips/{sid}/bundle')
    sroster = api.call('GET', f'/trips/{sid}/members')
    # Everyone on the source plan: its owner too (after a handover that is the crew chief, and the agent is a member).
    smem = [m for m in [sroster.get('owner')] + list(sroster.get('members') or []) if m]
    snotes = unwrap(api.call('GET', f'/trips/{sid}/collab/notes', ok404=True) or {}, 'notes') or []
    new = unwrap(api.call('POST', f'/trips/{sid}/copy', {'title': title}), 'trip')
    nid = new['id']
    # Collab notes first, while this account is the copy's only member: a note added after the crew are on the
    # plan notifies each of them ("admin sent a message"; field test 2, B9).
    for n in snotes:
        content = n.get('content') or ''
        if re.match(r'^\s*car\b', n.get('title') or '', re.I):
            content = car_note_for(content, args.car)
        api.call('POST', f'/trips/{nid}/collab/notes', {'title': n['title'], 'content': content})
    # Copy keeps days, rows, notes, venues, bookings, checklists; it drops people, participants and travelers.
    idmap: dict[int, int] = {}
    nroster = api.call('GET', f'/trips/{nid}/members')
    present = {u['id'] for u in [nroster.get('owner')] + list(nroster.get('members') or []) if u}
    for m in smem:
        if m.get('is_guest'):
            idmap[m['id']] = unwrap(api.call('POST', f'/trips/{nid}/guests', {'name': m['username']}), 'member', 'guest')['id']
        elif m['id'] in present:
            idmap[m['id']] = m['id']  # the copy's owner (this account) or already on it
        else:
            r = api.call('POST', f'/trips/{nid}/members', {'identifier': m.get('email') or m['username']}, ok404=True)
            if r is not None:
                idmap[m['id']] = m['id']
    nb = api.call('GET', f'/trips/{nid}/bundle')
    sdays = sorted(sb['days'], key=lambda d: d['day_number'])
    ndays = sorted(nb['days'], key=lambda d: d['day_number'])
    n_part = 0
    for sd, nd in zip(sdays, ndays):
        sa = sorted(sd.get('assignments', []), key=lambda a: (a['order_index'], a['id']))
        na = sorted(nd.get('assignments', []), key=lambda a: (a['order_index'], a['id']))
        for a, b in zip(sa, na):
            uids = [idmap[p['user_id']] for p in a.get('participants', []) if p['user_id'] in idmap]
            if uids and (a.get('place', {}) or {}).get('name') == (b.get('place', {}) or {}).get('name'):
                api.call('PUT', f"/trips/{nid}/assignments/{b['id']}/participants", {'user_ids': uids})
                n_part += 1
        # A place-less row's people (rmp_people): the copy keeps the source's ids; guests got new ones.
        sn = sorted(sd.get('notes_items', []), key=lambda n: (n.get('sort_order') or 0, n['id']))
        nn = sorted(nd.get('notes_items', []), key=lambda n: (n.get('sort_order') or 0, n['id']))
        for a, b in zip(sn, nn):
            src = note_people(a)
            if src and a.get('text') == b.get('text'):
                uids = sorted(idmap[u] for u in src if u in idmap)
                if set(uids) != note_people(b):
                    api.call('PUT', f"/trips/{nid}/days/{nd['id']}/notes/{b['id']}", {'rmp_people': uids})
                n_part += 1
    n_trav = 0
    nres = nb.get('reservations', [])
    used: set[int] = set()
    for r in sb.get('reservations', []):
        uids = [idmap[t['user_id']] for t in r.get('travelers', []) if t['user_id'] in idmap]
        match = next((x for x in nres if x['id'] not in used and x.get('title') == r.get('title')
                      and x.get('type') == r.get('type')), None)
        if match:
            used.add(match['id'])
            if uids:
                api.call('PUT', f"/trips/{nid}/reservations/{match['id']}/travelers", {'user_ids': uids})
                n_trav += 1
    for t_src, t_new in zip(sorted(sb.get('todoItems', []), key=lambda t: t['id']), sorted(nb.get('todoItems', []), key=lambda t: t['id'])):
        if t_src.get('assigned_user_id') in idmap and t_src['name'] == t_new['name']:
            api.call('PUT', f"/trips/{nid}/todo/{t_new['id']}", {'assigned_user_id': idmap[t_src['assigned_user_id']]})
    # The trip description is public (cover, share page): it keeps the event's text only. The base trip is
    # reported here, not written into the plan.
    out = {'trip_id': nid, 'title': title, 'base_trip': sid, 'people': len(idmap),
           'rows_with_participants': n_part, 'bookings_with_travelers': n_trav}
    if args.owner:
        out['owner'] = handover(api, nid, args.owner)
    print(json.dumps(out, ensure_ascii=False))


# ── handover ────────────────────────────────────────────────────────────────────
def handover(api: Api, tid: int, email: str) -> str:
    """Make EMAIL's account the owner of trip TID. Guest names, the share link, the calendar feed and trip
    details are owner-only in TREK, so a crew chief needs to own their car plan. The previous owner (the agent
    account) stays a member; admins keep admin rights."""
    def roster():
        r = api.call('GET', f'/trips/{tid}/members')
        return r.get('owner') or {}, r.get('members') or []
    owner, members = roster()
    if (owner.get('email') or '').lower() == email.lower():
        return email
    if not any((m.get('email') or '').lower() == email.lower() for m in members):
        api.call('POST', f'/trips/{tid}/members', {'identifier': email})
        owner, members = roster()
    target = next((m for m in members if (m.get('email') or '').lower() == email.lower()), None)
    if not target:
        sys.exit(f'rmp: no account {email!r} (invite them first: Admin → Users → Invite links)')
    # Guests are the owner's to manage: merge the chief's guest while this account still owns the plan.
    merge_guest(api, tid, target)
    api.call('POST', f'/trips/{tid}/transfer', {'newOwnerId': target['id']})
    owner, _ = roster()
    if (owner.get('email') or '').lower() != email.lower():
        sys.exit(f'rmp: handover of trip {tid} to {email} did not take effect')
    return email


def merge_guest(api: Api, tid: int, account: dict) -> int:
    """The chief's guest ("Marisa Kettunen · Crew chief") and their account ("Marisa Kettunen") are one person: the
    guest's rows, bookings and tasks move to the account and the guest goes, so the plan lists the chief once and
    "Only my rows" finds them (field test 3, F6). Matched by name before any "·" role, or the guest named "Crew
    Chief" in a freshly branched plan; nothing else is touched."""
    def base(n):
        return re.sub(r'\s+', ' ', str(n or '').split('·')[0]).strip().lower()
    name = base(account.get('display_name') or account.get('username'))
    r = api.call('GET', f'/trips/{tid}/members')
    guests = [m for m in r.get('members') or [] if m.get('is_guest')]
    # Their own name, else the event plan's role guest: the account taking over a car plan is its crew chief.
    guest = next((m for m in guests if name and base(m.get('username')) == name), None) or \
        next((m for m in guests if base(m.get('username')) in ('crew chief', 'crew-chief', 'chief')), None)
    if not guest:
        return 0
    gid, aid = guest['id'], account['id']
    b = api.call('GET', f'/trips/{tid}/bundle')
    moved = 0
    for d in b['days']:
        for a in d.get('assignments', []):
            ids = [p['user_id'] for p in a.get('participants') or []]
            if gid in ids:
                new = list(dict.fromkeys([aid if i == gid else i for i in ids]))
                api.call('PUT', f"/trips/{tid}/assignments/{a['id']}/participants", {'user_ids': new})
                moved += 1
    for res in b.get('reservations', []):
        ids = [t['user_id'] for t in res.get('travelers') or []]
        if gid in ids:
            new = list(dict.fromkeys([aid if i == gid else i for i in ids]))
            api.call('PUT', f"/trips/{tid}/reservations/{res['id']}/travelers", {'user_ids': new})
            moved += 1
    for t in b.get('todoItems', []):
        if t.get('assigned_user_id') == gid:
            api.call('PUT', f"/trips/{tid}/todo/{t['id']}", {'assigned_user_id': aid})
            moved += 1
    for d in b['days']:
        for n in d.get('notes_items', []):
            ids = note_people(n)
            if gid in ids:
                api.call('PUT', f"/trips/{tid}/days/{d['id']}/notes/{n['id']}", {'rmp_people': sorted((ids - {gid}) | {aid})})
                moved += 1
    api.call('DELETE', f'/trips/{tid}/guests/{gid}')
    return moved


def cmd_merge_guest(api: Api, args) -> None:
    """For a car plan handed over before the merge existed: run as its owner (the crew chief's login), it merges their
    guest into their account. Guests are the owner's to manage (Panel FT2 R4, Astra)."""
    t = find_trip(api, args.trip)
    owner = api.call('GET', f"/trips/{t['id']}/members").get('owner') or {}
    print(json.dumps({'trip_id': t['id'], 'owner': owner.get('username'), 'moved': merge_guest(api, t['id'], owner)}, ensure_ascii=False))


def cmd_handover(api: Api, args) -> None:
    t = find_trip(api, args.trip)
    print(json.dumps({'trip_id': t['id'], 'owner': handover(api, t['id'], args.email)}, ensure_ascii=False))


# ── fill ────────────────────────────────────────────────────────────────────────
DEFAULT_RULES = HERE / 'fill-rules.json'


class RoutingError(Exception):
    pass


_DRIVE_CACHE: dict[tuple, tuple[float, float] | None] = {}


def drive(a: dict, b: dict) -> tuple[float, float] | None:
    key = (round(a['lat'], 5), round(a['lng'], 5), round(b['lat'], 5), round(b['lng'], 5))
    if key not in _DRIVE_CACHE:
        _DRIVE_CACHE[key] = _drive(a, b)
        time.sleep(0.4)  # be gentle with the public router; it refuses bursts
    return _DRIVE_CACHE[key]


def km_between(a: dict, b: dict) -> float | None:
    if not a or not b or a.get('lat') is None or b.get('lat') is None:
        return None
    la1, lo1, la2, lo2 = map(math.radians, (a['lat'], a['lng'], b['lat'], b['lng']))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 12742 * math.asin(math.sqrt(h))


def first_leave(rs: list, after: int, depart_re) -> int | None:
    """Rally minutes when the crew first leaves where it woke up, at or after `after`: a departure row, or the
    first row at another place (300 m or more away) for the same people. None when they stay."""
    base = next((r for r in rs if rally(r['t']) <= after and r['kind'] == 'stop'), None) or \
        next((r for r in rs if r['kind'] == 'stop'), None)
    for r in rs:
        t = rally(r['t'])
        if t < after:
            continue
        if depart_re.search(r['text']) and not r['text'].startswith(AUTO):
            return t
        if base and r['kind'] == 'stop' and (km_between(base['place'], r['place']) or 0) >= 0.3 \
                and (not base['who'] or (r['who'] and base['who'] & r['who'])):
            return t
    return None


def _drive(a: dict, b: dict) -> tuple[float, float] | None:
    """Driving (seconds, metres) from a to b via public OSRM. None = no route exists.
    Raises RoutingError when the service can't be reached after retries, so callers never
    mistake an outage for "no leg needed"."""
    url = f"{OSRM}/{a['lng']},{a['lat']};{b['lng']},{b['lat']}?overview=false"
    last = None
    for attempt in range(4):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': UA}), timeout=20) as r:
                j = json.loads(r.read())
            if j.get('code') == 'NoRoute':
                return None
            route = (j.get('routes') or [None])[0]
            if j.get('code') != 'Ok' or not route:
                raise RoutingError(j.get('code') or 'no routes')
            return route['duration'], route['distance']
        except (urllib.error.URLError, TimeoutError, ValueError, RoutingError, OSError) as e:
            last = e
            time.sleep(1.5 * (attempt + 1))
    raise RoutingError(f"{a.get('name')} -> {b.get('name')}: {last}")


# ── stage tracks ────────────────────────────────────────────────────────────────
def parse_track(text: str) -> list[list[float]]:
    """The longest line in a GPX, KML or GeoJSON text as [lat, lng(, ele)] points (the app's rmpParseTrack does the same)."""
    import xml.etree.ElementTree as ET
    lines: list[list[list[float]]] = []
    t = text.strip()
    if t[:1] in '{[':
        def walk(g):
            if not g:
                return
            if g.get('type') == 'FeatureCollection':
                for f in g.get('features') or []:
                    walk(f.get('geometry'))
            elif g.get('type') == 'Feature':
                walk(g.get('geometry'))
            elif g.get('type') == 'LineString':
                lines.append([[c[1], c[0]] + list(c[2:3]) for c in g['coordinates']])
            elif g.get('type') == 'MultiLineString':
                for l in g['coordinates']:
                    lines.append([[c[1], c[0]] + list(c[2:3]) for c in l])
        walk(json.loads(t))
    else:
        root = ET.fromstring(t)
        local = lambda e: e.tag.rsplit('}', 1)[-1]
        for seg in root.iter():
            if local(seg) in ('trkseg', 'rte'):
                pts = []
                for p in seg:
                    if local(p) in ('trkpt', 'rtept'):
                        ele = next((float(c.text) for c in p if local(c) == 'ele' and c.text), None)
                        pts.append([float(p.get('lat')), float(p.get('lon'))] + ([ele] if ele is not None else []))
                lines.append(pts)
            elif local(seg) == 'LineString':
                c = next((x.text for x in seg if local(x) == 'coordinates'), '') or ''
                lines.append([[float(v[1]), float(v[0])] + ([float(v[2])] if len(v) > 2 else []) for v in (x.split(',') for x in c.split()) if len(v) >= 2])
    best = max((l for l in lines if len(l) >= 2), key=len, default=None)
    if not best:
        raise SystemExit('rmp: no line with at least 2 points in that file')
    # A line drawn flat (every point at one elevation, often 0) has no elevation (field test 4, F10).
    return drop_flat_elevation(best)


def drop_flat_elevation(pts: list[list[float]]) -> list[list[float]]:
    """A line drawn flat, or whose altitude is mostly missing and written as 0 between real samples (the Charlevoix
    KMZ: 710 of 781 points at 0; Panel FT3 R1, Astra), carries no elevation. Same rule as the app's
    rmpDropFlatElevation; also applied to a line moved from another venue (R2)."""
    eles = [p[2] for p in pts if len(p) > 2]
    zeros = sum(1 for e in eles if e == 0)
    flat = bool(eles) and (len(set(eles)) <= 1 or (0 < zeros < len(eles) and zeros / len(eles) > 0.2))
    return [list(p[:2]) for p in pts] if flat else pts


def track_file_text(path: pathlib.Path) -> str:
    """A track file's text; a KMZ (zip) gives its first .kml (field test 4, B2)."""
    import zipfile
    if zipfile.is_zipfile(path):
        with zipfile.ZipFile(path) as z:
            name = next((n for n in z.namelist() if n.lower().endswith('.kml')), None)
            if not name:
                raise SystemExit(f'rmp: no .kml inside {path.name}')
            return z.read(name).decode('utf-8', 'replace')
    return path.read_text(encoding='utf-8', errors='replace')


def track_km(pts: list[list[float]]) -> float:
    m = 0.0
    for a, b in zip(pts, pts[1:]):
        p1, p2 = math.radians(a[0]), math.radians(b[0])
        h = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(b[1] - a[1]) / 2) ** 2
        m += 2 * 6371 * math.asin(math.sqrt(h))
    return m


def route_via(points: list[list[float]]) -> list[list[float]]:
    """A road line through start, via points and finish (public OSRM, one request), for a stage whose organiser
    publishes the roads but no GPX: the chief or the agent traces it from the stage map's road names."""
    url = f"{OSRM}/{';'.join(f'{p[1]},{p[0]}' for p in points)}?overview=full&geometries=geojson"
    with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': UA}), timeout=30) as r:
        j = json.loads(r.read())
    if j.get('code') != 'Ok' or not j.get('routes'):
        raise SystemExit(f"rmp: no road route through those points ({j.get('code')})")
    return [[c[1], c[0]] for c in j['routes'][0]['geometry']['coordinates']]


def track_points(spec: dict, base: pathlib.Path | None = None) -> list[list[float]]:
    """A venue's `track` from a plan (or the track command): {"file": …} | {"via": [[lat, lng], …]} | {"points": …}."""
    if spec.get('file'):
        f = pathlib.Path(spec['file'])
        return parse_track(track_file_text((base / f) if base and not f.is_absolute() else f))
    if spec.get('via'):
        return route_via(spec['via'])
    return [list(map(float, p)) for p in spec.get('points') or []]


def fuel_stage_km(notes: list[dict], name: str) -> float | None:
    """The Fuel note's length, in km, for a stage whose label contains this venue's name ("Stage: SS1 Rocky Ridge,
    10.4" in miles, or "…, 4.26 km"). The bundle carries no collab notes; the caller reads them (field test 4, B3)."""
    key = re.sub(r'\s+', ' ', name.split('·')[0]).strip().lower()
    for n in notes:
        if str(n.get('title') or '').lower().startswith('fuel'):
            for line in str(n.get('content') or '').splitlines():
                m = re.match(r'\s*(?:stage|ss)\s*:\s*(.+?),\s*~?\s*([\d.]+)\s*(km|mi|miles?)?\b', line, re.I)
                if m and key and key in m.group(1).lower():
                    v = float(m.group(2))
                    return v if (m.group(3) or '').lower() == 'km' else v * 1.609344
    return None


def cmd_track(api: Api, args) -> None:
    """Give a stage venue its own line on the map (places.route_geometry): the organiser's GPX/KML/GeoJSON (--file),
    a road line through points (--via "lat,lng lat,lng …"), or none (--clear). TREK then draws the track instead of a
    road route between its ends (Panel FT2 M2)."""
    t = find_trip(api, args.trip)
    b = api.call('GET', f"/trips/{t['id']}/bundle")
    hits = [p for p in b['places'] if p['name'].lower() == args.venue.lower()] or \
        [p for p in b['places'] if args.venue.lower() in p['name'].lower()]
    if len(hits) != 1:
        sys.exit(f"rmp track: {len(hits)} venues match {args.venue!r}" + (': ' + '; '.join(p['name'] for p in hits) if hits else ''))
    p = hits[0]
    def stored() -> list | None:
        q = next((x for x in api.call('GET', f"/trips/{t['id']}/bundle")['places'] if x['id'] == p['id']), {})
        try:
            return json.loads(q['route_geometry']) if q.get('route_geometry') else None
        except ValueError:
            return None
    if args.clear:
        api.call('PUT', f"/trips/{t['id']}/places/{p['id']}", {'route_geometry': None})
        if stored() is not None:
            sys.exit(f"rmp track: the server still has a line on {p['name']!r}")
        print(json.dumps({'venue': p['name'], 'track': None}, ensure_ascii=False))
        return
    src = None
    if getattr(args, 'from_venue', None):
        # A line made by TREK's own Import file (a "Track Segment 1" venue) moves onto the stage venue; the import
        # venue goes too when no row uses it (field test 4, F2; Panel FT3 R1, Sol and Opus).
        cands = [x for x in b['places'] if x['id'] != p['id'] and x.get('route_geometry') and
                 (str(x['id']) == args.from_venue or x['name'].lower() == args.from_venue.lower() or args.from_venue.lower() in x['name'].lower())]
        if len(cands) != 1:
            sys.exit(f"rmp track: {len(cands)} venues with a line match {args.from_venue!r}" + (': ' + '; '.join(x['name'] for x in cands) if cands else ''))
        src = cands[0]
        pts = drop_flat_elevation(json.loads(src['route_geometry']))
    elif args.file:
        pts = track_points({'file': args.file})
    elif args.via:
        pts = track_points({'via': [[float(x) for x in v.split(',')] for v in args.via.split()]})
    else:
        sys.exit('rmp track: give --file, --via, --from-venue or --clear')
    km = track_km(pts)
    out = {'venue': p['name'], 'points': len(pts), 'km': round(km, 2), 'miles': round(km / 1.609344, 2)}
    if p.get('lat') is not None and p.get('lng') is not None:
        # A line far from its venue is the wrong stage or a file with latitude and longitude swapped (Panel FT3 R2, Opus).
        near = min(track_km([[float(p['lat']), float(p['lng'])], q[:2]]) for q in pts)
        if near > 10:
            out['warning_far'] = f"the line's nearest point is {near:.0f} km from {p['name']}: the wrong stage, or latitude and longitude swapped?"
    notes = unwrap(api.call('GET', f"/trips/{t['id']}/collab/notes", ok404=True) or {}, 'notes') or []
    fuel = fuel_stage_km(notes, p['name'])
    if fuel:
        out['fuel_note_km'] = round(fuel, 2)
        if abs(fuel - km) > max(0.3, 0.05 * fuel):
            out['warning'] = f"the Fuel note says {fuel:.2f} km ({fuel / 1.609344:.2f} mi) for this stage; the track is {km:.2f} km"
    if not args.dry_run:
        api.call('PUT', f"/trips/{t['id']}/places/{p['id']}", {'route_geometry': json.dumps(pts)})
        # Read it back: saved only when the venue now has exactly this line (field test 4, B1), and only then is a
        # moved line's old venue removed (Panel FT3 R2, Astra: a stale read deleted the only copy).
        got = stored()
        if got != json.loads(json.dumps(pts)):
            sys.exit(f"rmp track: the server did not store this line on {p['name']!r}; nothing was removed")
        out['saved'] = True
        b2 = api.call('GET', f"/trips/{t['id']}/bundle")
        if src is not None:
            # Removing the old venue is a separate, explicit step, and only for a venue nothing else uses: deleting a
            # place also deletes a stay or booking linked to it (Panel FT3 R2, Sol).
            links = []
            if any(a.get('place_id') == src['id'] or (a.get('place') or {}).get('id') == src['id'] for d in b2['days'] for a in d.get('assignments', [])):
                links.append('a row')
            if any(x.get('place_id') == src['id'] for x in b2.get('accommodations', [])):
                links.append('a stay')
            if any(x.get('place_id') == src['id'] or x.get('accommodation_place_id') == src['id'] for x in b2.get('reservations', [])):
                links.append('a booking')
            if links:
                out['source_kept'] = f"{src['name']} is used by {', '.join(links)}; left as it is"
            elif getattr(args, 'remove_source', False):
                api.call('DELETE', f"/trips/{t['id']}/places/{src['id']}")
                out['source_removed'] = src['name']
            else:
                out['source_kept'] = f"{src['name']} still has the line; add --remove-source to delete that venue"
                
    elif src is not None:
        out['would_move_from'] = src['name']
    print(json.dumps(out, ensure_ascii=False))


# own_power_match's {car} when the trip title names no car: any number not after a hyphen ("F-250") and not a duration.
OWN_NO_CAR = r'(?<![\w-])\d{2,4}(?! ?(min|mins|h|hr|hrs|hours|km|mi)\b)'


def cmd_fill(api: Api, args) -> None:
    rules = json.loads(pathlib.Path(args.rules or DEFAULT_RULES).read_text())
    trip = find_trip(api, args.trip)
    tid = trip['id']
    b = api.call('GET', f'/trips/{tid}/bundle')
    places = {p['id']: p for p in b['places']}
    days = sorted(b['days'], key=lambda d: d['day_number'])
    old_auto: dict[tuple, int] = {}   # one kept id per (day, time, text)
    old_people: dict[int, set] = {}   # their people
    dup_auto: list[tuple[int, int]] = []  # extra identical ⚙ rows (older runs, hand copies): always removed
    for d in days:
        for n in sorted(d.get('notes_items', []), key=lambda n: n['id']):
            if not str(n.get('text', '')).startswith(AUTO):
                continue
            key = (d['id'], (n.get('time') or '')[:5], str(n.get('text', '')))
            if key in old_auto:
                dup_auto.append((d['id'], n['id']))
            else:
                old_auto[key] = n['id']
                old_people[n['id']] = note_people(n)
    plan: dict[int, list[tuple[int, str]]] = {d['id']: [] for d in days}

    def rows(d):
        out = []
        for a in d.get('assignments', []):
            p = a.get('place') or places.get(a['place_id']) or {}
            out.append({'t': mins(a.get('assignment_time') or p.get('place_time')), 'end': mins(a.get('assignment_end_time')),
                        'text': a.get('notes') or '', 'place': p, 'kind': 'stop', 'id': a.get('id'),
                        'route_excluded': bool(a.get('route_excluded')),
                        'who': {x['user_id'] for x in a.get('participants') or []}})
        for n in d.get('notes_items', []):
            if str(n.get('text', '')).startswith(AUTO):
                continue  # our own earlier rows: replaced below, never used as input
            out.append({'t': mins(n.get('time')), 'text': n.get('text') or '', 'place': None, 'kind': 'note', 'who': note_people(n)})
        return sorted([r for r in out if r['t'] is not None], key=lambda r: rally(r['t']))

    def has(rs, pattern):
        return any(re.search(pattern, r['text'], re.I) for r in rs)

    wake_at: dict[int, int] = {}
    failures: list[str] = []
    tight: list[str] = []  # legs the plan doesn't leave time to drive
    # A plan written in L and km (a Canadian event) gets its drive rows in km (Panel FT3 R1, Opus R1-4).
    _notes = unwrap(api.call('GET', f'/trips/{tid}/collab/notes', ok404=True) or {}, 'notes') or []
    _txt = lambda rx: next((str(n.get('content') or '') for n in _notes if re.match(rx, str(n.get('title') or ''), re.I)), '')
    metric_plan = plan_metric(_txt(r'car\b'), _txt(r'fuel\b'))
    zones = stop_zones(api, tid)
    # A stop that writes its own offset ("08:00 (CST)") is exported in UTC, without a TZID: its zone is that fixed
    # offset, not the other end's (Panel FT3 R6, Astra).
    for d_ in days:
        for a_ in d_.get('assignments', []):
            offs_ = explicit_offsets(a_.get('notes'))
            if offs_ and a_['id'] not in zones:  # an older feed: a UTC start without X-RMP-TZID
                zones[a_['id']] = fixed_zone(offs_[0])
    # Minutes to add to a wall-clock difference from x to y for the real time between them (zone change that day).
    def row_offset(r, zone, date, t):
        """The offset a row's clock t (rally minutes) means: its written abbreviation where that names one of the two
        meanings of a repeated clock, else the first occurrence (as calendars read it) (Panel FT3 R8, Sol)."""
        cands = {zone_offset(zone, date, t - 180), zone_offset(zone, date, t + 180), zone_offset(zone, date, t)}
        valid = [o for o in cands if utc_offset_at(zone, date, t - o) == o]
        offs = explicit_offsets(r.get('text') or r.get('notes'))
        if len(valid) > 1:
            return offs[0] if offs and offs[0] in valid else max(valid)
        return valid[0] if valid else zone_offset(zone, date, t)

    def end_utc(x, date):
        """A stop's end as real minutes (UTC-based, like row_offset), or None: its clock's first instant after the start,
        with the end's written abbreviation when the row writes two ("01:50 CDT to 01:35 CST"), as the feed exports
        it (Panel FT3 R9, Sol: the service ended at 07:35Z, not at 01:50)."""
        zx = zones.get(x.get('id'))
        if x.get('end') is None or not zx:
            return None
        s = rally(x['t']) - row_offset(x, zx, date, rally(x['t']))
        offs = explicit_offsets(x.get('text') or x.get('notes'))
        written = offs[-1] if len(offs) > 1 else None
        for e in (rally(x['end']), rally(x['end']) + 1440):
            cands = {zone_offset(zx, date, e - 180), zone_offset(zx, date, e + 180), zone_offset(zx, date, e)}
            valid = sorted((o for o in cands if utc_offset_at(zx, date, e - o) == o and (written is None or o == written)), reverse=True)
            for o in valid:
                if e - o > s:
                    return e - o
        return None

    def depart_clock(x, y, date, total):
        zx, zy = zones.get(x.get('id')), zones.get(y.get('id'))
        zx, zy = zx or zy, zy or zx
        arr_utc = rally(y['t']) - row_offset(y, zy, date, rally(y['t']))
        dep_utc = arr_utc - total
        local = dep_utc + utc_offset_at(zx, date, dep_utc)  # an instant has one offset; a clock time may have two
        # Is this clock time ambiguous that night (it happens twice when the clocks go back)? Then a timed row can't
        # say which one is meant (Panel FT3 R4, Sol: the feed reads the first 01:30, an hour early).
        offs = {utc_offset_at(zx, date, dep_utc - 180), utc_offset_at(zx, date, dep_utc + 180)}
        ambiguous = len(offs) > 1 and sum(1 for o in offs if utc_offset_at(zx, date, local - o) == o) > 1
        # Which of the two: the first is still on summer time (the larger offset).
        which = ('first' if utc_offset_at(zx, date, dep_utc) == max(offs) else 'second') if ambiguous else None
        if which:
            # The abbreviation that names this occurrence ("CDT" for the first, "CST" for the second): a row that
            # writes it is exported as exactly that instant (Panel FT3 R5, Sol).
            try:
                import datetime as _dt
                import zoneinfo
                t = _dt.datetime.fromisoformat(f'{date}T00:00').replace(tzinfo=_dt.timezone.utc) + _dt.timedelta(minutes=dep_utc)
                which = (which, t.astimezone(zoneinfo.ZoneInfo(zx)).tzname())
            except Exception:
                which = (which, None)
        return local, which

    def leave_check(x, y, date, leave):
        """For a departure clock time on the origin's clock: the real minutes until the arrival, and whether that
        clock time happens twice that night ('first'/'second' is not knowable from the clock alone: None or 'twice')."""
        zx, zy = zones.get(x.get('id')), zones.get(y.get('id'))
        zx, zy = zx or zy, zy or zx
        cands = {zone_offset(zx, date, leave - 180), zone_offset(zx, date, leave + 180)}
        valid = [o for o in cands if utc_offset_at(zx, date, leave - o) == o]
        if len(valid) > 1:
            return None, 'twice'
        o = valid[0] if valid else zone_offset(zx, date, leave)
        arr_utc = rally(y['t']) - row_offset(y, zy, date, rally(y['t']))
        return arr_utc - (leave - o), None

    # Each end on its own zone at its own dated clock; an end whose zone isn't known takes the other end's.
    def zshift(x, y, date, tx, ty):
        zx, zy = zones.get(x.get('id')), zones.get(y.get('id'))
        zx, zy = zx or zy, zy or zx
        return row_offset(x, zx, date, tx) - row_offset(y, zy, date, ty)
    who_of: dict[tuple, set] = {}  # (day id, text) → the people a generated row is for (field test 4, B5)
    tow_carry: list = []
    for d in days:
        rs = rows(d)
        if not rs:
            continue
        if has(rs, rules['wake']['match']):
            wake_at[d['id']] = next(r['t'] for r in rs if re.search(rules['wake']['match'], r['text'], re.I))
        else:
            first = next((r for r in rs if r['t'] >= CUTOFF), rs[0])
            w = max(0, first['t'] - rules['wake']['minutes_before_first'])
            wake_at[d['id']] = w
            plan[d['id']].append((w, rules['wake']['text']))
            sets_ = {frozenset(r['who']) for r in rs}
            # Every row that day is for the same group (a row with nobody named is everyone's): wake is theirs
            # (Panel FT3 R6, Sol; R7, Opus R7-4).
            if len(sets_) == 1 and next(iter(sets_)):
                who_of[(d['id'], rules['wake']['text'])] = set(next(iter(sets_)))
        span = (rally(rs[0]['t']), rally(rs[-1]['t']))
        gap = rules.get('meal_gap', {'before': 20, 'after': 40, 'step': 15})
        # Each row is busy from its start to its end (a recce window 10:00-14:00 is busy all along).
        busy = []
        for r in rs:
            s0 = rally(r['t'])
            e0 = rally(r['end']) if r.get('end') is not None else s0
            busy.append((s0, e0 if e0 >= s0 else e0 + 1440, r['who']))
        # A service from its "in" control to its "out" control is busy, and so is a timed booking that day
        # (a flight home), so a meal isn't proposed in the middle of either.
        svc_in = re.compile(r'\bservice\b[^·\n]{0,24}\bin\b|\bin to service\b', re.I)
        svc_out = re.compile(r'\bservice\b[^·\n]{0,24}\bout\b|\bout of service\b', re.I)
        for k, r in enumerate(rs):
            if svc_in.search(r['text']):
                out_row = next((x for x in rs[k + 1:] if svc_out.search(x['text'])), None)
                if out_row:
                    busy.append((rally(r['t']), rally(out_row['t']), r['who']))
        # A timed booking covers the part of this rally day (04:00 to 04:00 next morning) it overlaps,
        # including a trip that runs overnight from or into this day.
        for bk in b.get('reservations', []):
            iv = booking_span_on(bk, d.get('date'))
            if iv:
                # A booking with travelers keeps only them busy; one without keeps everyone (Panel FT3 R3, Astra).
                busy.append((iv[0], iv[1], {x['user_id'] for x in bk.get('travelers') or []}))

        # Busy for these people: a row for others doesn't block their meal; a row with nobody on it blocks everyone
        # (Panel FT3 R2, Astra: the free half of a split crew got no dinner).
        # Between two competitive rows of the same people (TC, SS, service in/out, parc) they are in the event, not
        # free for a meal (Panel FT3 R4, Opus R4-1: the drivers got lunch between SS5 and Service 2).
        _comp_text = re.compile(rules['drive_legs'].get('skip_text', r'$^'), re.I)
        _comp_cats = {c.lower() for c in rules['drive_legs'].get('skip_categories', [])}
        _stage_tc = re.compile(r'\b(MTC|TC|SS|ATC|RZ)\s?\d|\bstage\b', re.I)
        _on_card = lambda r: bool(_stage_tc.search(r['text'])) and not re.search(r'\bservice\b', r['text'], re.I)
        def _competitive(r) -> bool:
            p_ = r.get('place') or {}
            cat = str(p_.get('category_name') or (p_.get('category') or {}).get('name') or '').lower()
            return cat in _comp_cats or bool(_comp_text.search(r['text']))
        comp_spans: list = []
        # Per person, through that person's own next row: after a shared SS1 the crew may split (Panel FT3 R5, Astra).
        for k_, r1 in enumerate(rs):
            if not _competitive(r1):
                continue
            for person in r1['who']:
                r2 = next((q for q in rs[k_ + 1:] if person in q['who']), None)
                # At least one end on the time card (a stage or a TC), not two service rows of a crew whose service
                # rows carry TC codes: they eat between those (Panel FT3 R5, Opus R5-4).
                if r2 is not None and _competitive(r2) and (_on_card(r1) or _on_card(r2)):
                    busy.append((rally(r1['t']), rally(r2['t']), {person}))
                    comp_spans.append(busy[-1])

        def free(t: int, who: set | None = None) -> bool:
            return not any(t - gap['before'] <= e and s <= t + gap['after'] and (not who or not w or (w & who))
                           for s, e, w in busy)
        # A departure row ("Depart Sudbury", "Leave for the shop") starts a drive that lasts until the next row
        # at a place: a meal there is eaten on the road, and breakfast comes before the first one.
        depart_re = re.compile(rules['drive_legs'].get('skip_after_match', r'$^'), re.I)
        drives = []
        for k, r in enumerate(rs):
            # The drive ends at the next stop of the same people; a timetable row with nobody on it ("12:00 Service
            # park opens") is not where they arrive (Panel FT2 R2, Opus N2).
            nxt = next((x for x in rs[k + 1:] if x['kind'] == 'stop' and (x['who'] if r['who'] else True)
                        and (not r['who'] or r['who'] & x['who'])), None)
            if depart_re.search(r['text']):
                drives.append((rally(r['t']), rally(nxt['t']) if nxt else span[1], r['who']))
            elif r['kind'] == 'stop' and nxt and (km_between(r['place'], nxt['place']) or 0) > 30:
                # Two stops more than 30 km apart for the same people: they are on the road in between.
                drives.append((rally(r['end']) if r.get('end') is not None else rally(r['t']), rally(nxt['t']), r['who']))
        first_dep = first_leave(rs, rally(wake_at[d['id']]), depart_re)
        # A ⚙ meal has no people: it is "on the road" only when the whole team is on that drive. When the drivers
        # drive while the crew are at the cabins, it is an ordinary meal (field test 3, B4).
        team = set().union(*(r['who'] for r in rs))
        team_drives = [(s0, e0) for s0, e0, who in drives if not who or not team or who >= team]
        for meal in rules['meals']:
            # A meal row for some of the crew (the refuel crew's dinner at Bataram) covers them only: the others still
            # get theirs, for their people (Panel FT3 R1, Sol and Astra). A meal row with nobody on it covers everyone.
            meal_rows = [r for r in rs if re.search(meal['match'], r['text'], re.I)]
            meal_who: set = set()
            if meal_rows:
                if any(not r['who'] for r in meal_rows) or not team:
                    continue
                meal_who = team - set().union(*(r['who'] for r in meal_rows))
                if not meal_who:
                    continue

            def add_meal(at_, text_):
                plan[d['id']].append((at_, text_))
                if meal_who:
                    who_of[(d['id'], text_)] = meal_who
            at = mins(meal['time']) if meal.get('time') else wake_at[d['id']] + meal.get('after_wake', 30)
            if at is not None and not meal.get('time') and first_dep is not None and rally(at) > first_dep - 45:
                # Breakfast after the wake-up but before the day's first departure, never after it.
                add_meal(max(rally(wake_at[d['id']]), first_dep - 30) % 1440, meal['text'])
                continue
            # Not "on the road" while anyone on that drive is between two of their time-card rows (Panel FT3 R6, Sol).
            on_card_now = at is not None and any(s0 <= rally(at) <= e0 for s0, e0, w in busy if w and len(w) == 1 and next(iter(w)) in team
                                                 and (s0, e0, w) in comp_spans)
            if at is not None and not on_card_now and any(s0 < rally(at) < e0 for s0, e0 in team_drives):
                add_meal(at, meal.get('on_road_text', meal['text'] + ' on the road'))
                continue
            if at is not None:
                # A meal moves to the nearest free slot in its window, or is left out: a rally day's rows (parc,
                # service, a tow, a booked flight) are the plan, and a meal on top of one is noise.
                w, step = meal.get('window_minutes', 60), gap['step']
                tries = sorted({rally(at) + k for k in range(-w, w + 1, step)}, key=lambda t: abs(t - rally(at)))
                # Breakfast may come before the day's first row, from the wake-up on (Panel FT2 R3, Opus N4).
                lo = min(span[0], rally(wake_at[d['id']])) if not meal.get('time') else span[0]
                # Lunch and dinner happen after the day's last row too (an arrival at 16:00 still needs dinner;
                # field test 4, B5: four travel days had none), until the evening.
                # Not on the trip's last day: home by then, the plan ends with the arrival.
                last_day = d['id'] == days[-1]['id']
                hi = max(span[1], rally(at) + w) if meal.get('time') and not last_day else span[1]
                slot = next((t for t in tries if lo <= t <= hi and free(t, meal_who or None)
                             and not any(s0 < t < e0 for s0, e0 in team_drives)), None)
                if slot is None:
                    # No time suits everyone who still needs it: each person eats when they are free, one row per
                    # time with its people (Panel FT3 R3, Astra: the free half of a split crew got no dinner).
                    need = meal_who or team
                    by_slot: dict[int, set] = {}
                    for person in sorted(need) if len(need) > 1 else []:
                        ps = next((t for t in tries if lo <= t <= hi and free(t, {person})
                                   and not any(s0 < t < e0 for s0, e0 in team_drives)), None)
                        if ps is not None:
                            by_slot.setdefault(ps, set()).add(person)
                    for ps, people in sorted(by_slot.items()):
                        plan[d['id']].append((ps % 1440, meal['text']))
                        who_of[(d['id'], meal['text'], hhmm(ps % 1440))] = people
                    continue
                at = slot % 1440
            if (min(span[0], rally(wake_at[d['id']])) if not meal.get('time') else span[0]) <= rally(at) <= \
                    (max(span[1], rally(mins(meal['time'])) + meal.get('window_minutes', 60)) if meal.get('time') and d['id'] != days[-1]['id'] else span[1]):
                add_meal(at, meal['text'])
        if rules['drive_legs']['enabled']:
            stops = [r for r in rs if r['kind'] == 'stop' and r['place'].get('lat') is not None]
            skip_from = re.compile(rules['drive_legs'].get('skip_after_match', r'$^'), re.I)
            comp_text = re.compile(rules['drive_legs'].get('skip_text', r'$^'), re.I)
            comp_cats = {c.lower() for c in rules['drive_legs'].get('skip_categories', [])}
            # Towing: on from a row that hitches or tows, off at a row that drops the trailer (drop wording wins,
            # "drop the trailer" also mentions a trailer), on again at the next hitch.
            tow_re = re.compile(rules['drive_legs'].get('tow_match', r'$^'), re.I)
            untow_re = re.compile(rules['drive_legs'].get('untow_match', r'$^'), re.I)
            park_re = re.compile(rules['drive_legs'].get('park_match', r'$^'), re.I)
            # The plan's own car number ("· Car 141"); without one, any number not after a hyphen and not a duration (Opus R8-1).
            _car = re.search(r'\bCar\s+#?(\w+)', str(trip.get('title') or ''), re.I)  # as printModel.carNumber
            own_re = re.compile(rules['drive_legs'].get('own_power_match', r'$^').replace('{car}', re.escape(_car.group(1)) if _car else OWN_NO_CAR), re.I)
            # A mark applies to its row's people (a note row, with none, to everyone), and the state carries into
            # the next day: the trailer stays hitched overnight until a row drops it.
            tow_marks = [(-1, on, who) for _, on, who in tow_carry]
            for r in rs:
                words = re.sub(r'\s*\[[^\]]*\]\s*$', '', r['text'])  # "[Tow crew]" names people, it doesn't tow
                if untow_re.search(words):
                    tow_marks.append((rally(r['t']), False, r.get('who') or set()))
                elif tow_re.search(words):
                    tow_marks.append((rally(r['t']), True, r.get('who') or set()))
                elif park_re.search(words) or own_re.search(words):  # left on a lot, or the car under its own power; the row doesn't tow (Opus R2-1, R7-1)
                    tow_marks.append((rally(r['t']), False, r.get('who') or set()))
            tow_carry = tow_marks

            def towing_at(t: int, who: set) -> bool:
                state = False
                for at, on, mw in tow_marks:
                    if at <= t and (not mw or not who or mw & who):
                        state = on
                return state

            def competitive(r) -> bool:
                cat = str(r['place'].get('category_name') or (r['place'].get('category') or {}).get('name') or '').lower()
                return cat in comp_cats or bool(comp_text.search(r['text']))
            # Each stop pairs with the next stop of its own people: person 2's appointment between person 1's two
            # stops doesn't hide person 1's drive (Panel FT3 R3, Sol). A stop with nobody named pairs with the next one.
            # From a stop two people share, each goes on to their own next stop; people going to the same one share
            # the leg (Panel FT3 R4, Astra: the motel leg was lost to the shop leg).
            legs_from = []
            for k, x in enumerate(stops):
                if not x['who']:
                    continue  # a row nobody is named on ("Service park opens") is no one's departure (Panel FT3 R5, Sol)
                to: dict[int, tuple] = {}
                for person in sorted(x['who']):
                    z = None
                    for q in stops[k + 1:]:
                        if not q['who'] and competitive(q):
                            break  # an unassigned control (TC5) stands between: the time card governs that stretch
                        if person in q['who']:
                            z = q
                            break
                    if z is not None:
                        to.setdefault(id(z), (z, set()))[1].add(person)
                legs_from += [(x, z, people) for z, people in to.values()]
            for x, y, crew in legs_from:
                if x['place'].get('id') == y['place'].get('id'):
                    continue
                if competitive(x) or competitive(y):
                    continue  # in competition the time card sets the transits
                if not crew:
                    continue  # unknown or different people at each end: nobody we know drives this leg
                between = [r for r in rs if rally(x['t']) <= rally(r['t']) <= rally(y['t']) and r is not y]
                # Only a departure for these people (or for everyone) states this leg: person 2's 19:00 airport run is
                # not person 1's drive to the lodge (Panel FT3 R2, Sol).
                stated = [r for r in between if skip_from.search(r['text']) and (not r['who'] or r['who'] & crew)]
                try:
                    leg = drive(x['place'], y['place'])
                except RoutingError as e:
                    failures.append(str(e))
                    continue
                if not leg or leg[0] < rules['drive_legs']['min_minutes'] * 60:
                    continue
                factor = rules['drive_legs'].get('tow_factor', 1.0) if towing_at(rally(y['t']) - 1, crew) else 1.0
                minutes = round(leg[0] * factor / 60)
                if stated:
                    # The plan already states a departure for this leg: no ⚙ row, but the drive must still fit between
                    # that departure and the arrival (Panel FT3 R1, Astra: "Depart 17:00", arrive 17:30, 90 min drive).
                    st_offs = explicit_offsets(stated[-1]['text'])
                    zst = zones.get(x.get('id')) or zones.get(y.get('id'))
                    tst = rally(stated[-1]['t'])
                    valid_ = [o for o in {zone_offset(zst, d.get('date'), tst - 180), zone_offset(zst, d.get('date'), tst + 180)}
                              if utc_offset_at(zst, d.get('date'), tst - o) == o]
                    # Only in the repeated hour does the abbreviation pick the instant (Panel FT3 R6, Opus R6-1).
                    if st_offs and len(valid_) > 1 and st_offs[0] in valid_:
                        # A departure written with its abbreviation ("01:30 (CST)") is that instant (Panel FT3 R6, Sol).
                        zy_ = zones.get(y.get('id')) or zones.get(x.get('id'))
                        room = (rally(y['t']) - row_offset(y, zy_, d.get('date'), rally(y['t']))) - (rally(stated[-1]['t']) - st_offs[0])
                    else:
                        room = rally(y['t']) - rally(stated[-1]['t']) + zshift(x, y, d.get('date'), rally(stated[-1]['t']), rally(y['t']))
                    if minutes > room:
                        tight.append(f"{d.get('date')} {hhmm(stated[-1]['t'])} {stated[-1]['text'][:40]!r} → {hhmm(y['t'])} "
                                     f"{y['place'].get('name', '')}: the drive takes {minutes} min{' towing' if factor != 1.0 else ''}, "
                                     f"the plan leaves {room}")
                    continue
                # Worked back from the arrival in real minutes, then put on the departure's clock: arriving 09:20
                # Eastern after 40 min is leaving 07:40 Central; arriving 02:10 CST after 40 is 01:30 CST, the second
                # 01:30 of a fall-back night (Panel FT3 R3, Sol).
                # A stop that ends in the repeated hour: the drive from its real end (Panel FT3 R9, Sol).
                eu = end_utc(x, d.get('date'))
                if eu is not None:
                    zy_ = zones.get(y.get('id')) or zones.get(x.get('id'))
                    room_ = rally(y['t']) - row_offset(y, zy_, d.get('date'), rally(y['t'])) - eu
                    if minutes > room_:
                        tight.append(f"{d.get('date')} {hhmm(x['end'])} {x['place'].get('name', '')} (end) → {hhmm(y['t'])} "
                                     f"{y['place'].get('name', '')}: the drive takes {minutes} min{' towing' if factor != 1.0 else ''}, "
                                     f"the plan leaves {room_}")
                        continue
                leave, clock_change = depart_clock(x, y, d.get('date'), minutes + rules['drive_legs']['buffer_minutes'])
                start = rally(x['end']) if x.get('end') is not None and rally(x['end']) >= rally(x['t']) else rally(x['t'])
                if leave <= start:
                    # No room before the next stop. When even the drive alone doesn't fit, the plan can't be driven
                    # as written: say so (field test 4, F1).
                    room = rally(y['t']) - start + zshift(x, y, d.get('date'), start, rally(y['t']))
                    if minutes > room:
                        tight.append(f"{d.get('date')} {hhmm(x['t'])} {x['place'].get('name', '')} → {hhmm(y['t'])} "
                                     f"{y['place'].get('name', '')}: the drive takes {minutes} min{' towing' if factor != 1.0 else ''}, "
                                     f"the plan leaves {room}")
                    continue
                latest = leave  # the latest departure that still arrives on time
                if x.get('end') is not None and rally(x['end']) >= rally(x['t']) and latest - start <= 90:
                    # A stop with an end time ("Mattawa 10:25–10:55") is left when it ends, not at a computed minute
                    # that strands the crew there (Panel FT3 R1/R2, Opus R1-5); not when it ended hours earlier
                    # (Panel FT3 R5, Opus R5-2: Tech ended 11:15, the evening drive is not from there at 11:15).
                    leave = start
                # Not before their own row on the way ("Lunch at the trailer 12:30" for Wren): they leave after it
                # (Panel FT3 R4, Opus R4-4).
                own_notes = [rally(r['t']) for r in between if r['kind'] == 'note' and r['who'] & crew and rally(r['t']) > rally(x['t'])]
                adjusted = False
                # Only a note that still leaves time to drive moves the departure; a note on the road (lunch at
                # Pembroke on the way to Kanata) doesn't (Panel FT3 R5, Opus R5-1).
                # The margin can be used up: a crew row up to the hard deadline (latest + margin) still moves the
                # departure; the final check below says how much margin is left (Panel FT3 R6, Sol).
                deadline = latest + rules['drive_legs']['buffer_minutes']
                on_time = [t_ for t_ in own_notes if t_ <= deadline]
                if on_time and leave < max(on_time):
                    leave = max(on_time)
                    adjusted = True
                late = [t_ for t_ in own_notes if t_ > deadline]
                if late:
                    # Said, not acted on: a row after the latest departure is on the road, or the drive doesn't fit
                    # (Panel FT3 R5: Opus's lunch on the way, Astra's radio check at the origin).
                    av_, _w = leave_check(x, y, d.get('date'), max(late))
                    what = (f"the {minutes} min drive no longer fits" + (f" (it leaves {av_} min)" if av_ is not None else "") if av_ is None or av_ < minutes else
                            f"it leaves {av_} min: the {minutes} min drive fits, without all of the {rules['drive_legs']['buffer_minutes']} min margin")
                    tight.append(f"{d.get('date')} {hhmm(latest)} → {y['place'].get('name', '')}: their row at {hhmm(max(late))} is after the "
                                 f"last time they can leave ({hhmm(deadline)}, or {hhmm(latest)} with the margin); if it is at {x['place'].get('name', '')}, {what}")
                # The crew's last known place was hours ago and they have rows of their own since: where they leave
                # from isn't known, so the leg is reported, not guessed (Panel FT3 R5, Opus R5-2).
                last_seen = rally(x['end']) if x.get('end') is not None and rally(x['end']) >= rally(x['t']) else rally(x['t'])
                # Same 90 minutes as the leave-at-end rule (Panel FT3 R6, Opus R6-3).
                if leave - last_seen > 90 and any(last_seen < t_ < leave for t_ in own_notes):
                    tight.append(f"{d.get('date')} {hhmm(leave)} → {y['place'].get('name', '')}: not added; "
                                 f"{x['place'].get('name', '')} at {hhmm(last_seen)} is the last place known for them, and they have other rows since")
                    continue
                if adjusted or (x.get('end') is not None and rally(x['end']) >= rally(x['t'])):
                    # The time was moved after the calculation: check it again, in real minutes and on the origin's
                    # dated clock (Panel FT3 R5, Astra: a 13:50 note left 10 minutes for a 60-minute drive).
                    avail, which = leave_check(x, y, d.get('date'), leave)
                    clock_change = which
                    if avail is not None and avail < minutes:
                        tight.append(f"{d.get('date')} {hhmm(leave)} {x['place'].get('name', '')} → {hhmm(y['t'])} "
                                     f"{y['place'].get('name', '')}: the drive takes {minutes} min{' towing' if factor != 1.0 else ''}, "
                                     f"leaving at {hhmm(leave)} leaves {avail}")
                        continue
                    if avail is not None and avail < minutes + rules['drive_legs']['buffer_minutes']:
                        tight.append(f"{d.get('date')} {hhmm(leave)} → {y['place'].get('name', '')}: leaving after their row at {hhmm(leave)} "
                                     f"leaves {avail} min: the {minutes} min drive fits, with {avail - minutes} of the "
                                     f"{rules['drive_legs']['buffer_minutes']} min margin")
                fmt = rules['drive_legs'].get('text_metric') if metric_plan and rules['drive_legs'].get('text_metric') else rules['drive_legs']['text']
                text = fmt.format(to=y['place'].get('name', ''), minutes=minutes, miles=f'{leg[1] / 1609.34:.0f}',
                                  km=f'{leg[1] / 1000:.0f}') + (' · towing' if factor != 1.0 else '')
                if clock_change:
                    # Not written as a timed row: its clock time happens twice tonight. The chief adds it by hand.
                    if clock_change == 'twice':
                        when, tag = hhmm(leave), "'(CDT)' or '(CST)' style: the daylight or the standard one"
                    else:
                        occ, abbr = clock_change
                        when = f"the {occ} {hhmm(leave)} ({'before' if occ == 'first' else 'after'} the clocks go back)"
                        tag = f"'({abbr})'" if abbr and not abbr.startswith(('+', '-')) else "its UTC offset"
                    tight.append(f"{d.get('date')} {text[:60]!r}: leave at {when}; "
                                 f"not added, because {hhmm(leave)} happens twice tonight. Add it by hand as '{hhmm(leave)} {text.split(' (')[0]}' with {tag}; the calendar then has the right one")
                    continue
                plan[d['id']].append((leave % 1440, text))
                # By time too: the same drive at 09:10 and at 15:10 is two crews (Panel FT3 R4, Astra).
                key = (d['id'], text, hhmm(leave % 1440))
                who_of[key] = who_of.get(key, set()) | crew
    for i, d in enumerate(days):
        rs = rows(d)
        if not rs or has(rs, rules['bed']['match']) or i + 1 >= len(days) or days[i + 1]['id'] not in wake_at:
            continue
        bed = wake_at[days[i + 1]['id']] - rules['bed']['hours_before_next_wake'] * 60
        last = rally(rs[-1]['t'])
        bed_r = bed + 1440 if bed < CUTOFF else bed
        text = rules['bed']['text']
        if bed_r <= last:
            bed_r = last + rules['bed']['after_last_minutes']
            # Later than the rule wants: say when they are up, not the rule (field test 4, B5). Not a count of hours:
            # across a clock change the night is an hour longer or shorter (Panel FT3 R1, Astra).
            text = f"Bed (up at {hhmm(wake_at[days[i + 1]['id']])})"
        plan[d['id']].append((bed_r % 1440, text))
        sets_ = {frozenset(r['who']) for r in rs}
        if len(sets_) == 1 and next(iter(sets_)):
            who_of[(d['id'], text)] = set(next(iter(sets_)))
    if rules['bookings']['enabled']:
        day_by_id = {d['id']: d for d in days}
        stay_people: dict[int, set] = {}
        for r in b.get('reservations', []):
            if r.get('accommodation_id') not in (None, ''):
                try:
                    stay_people.setdefault(int(float(r['accommodation_id'])), set()).update(t['user_id'] for t in r.get('travelers') or [])
                except (TypeError, ValueError):
                    pass
        for acc in b.get('accommodations', []):
            name = acc.get('place_name') or 'lodging'
            acc_who = stay_people.get(acc.get('id'), set())
            if acc['start_day_id'] in day_by_id and has(rows(day_by_id[acc['start_day_id']]), r'check.?in'):
                acc = {**acc, 'check_in': None}
            # The crew's own check-out row ("Cabins: keys to the office") counts too (field test 3, F16).
            if acc['end_day_id'] in day_by_id and has(rows(day_by_id[acc['end_day_id']]), r'check.?out|\bkeys? (to|back|in)\b|\breturn (the )?keys\b'):
                acc = {**acc, 'check_out': None}
            if acc.get('check_in') and acc['start_day_id'] in plan:
                ci = mins(acc['check_in'])
                # Not before the crew gets there: the first row at the lodging that day, if it is later (Opus N5).
                sd = day_by_id.get(acc['start_day_id'])
                there = [r['t'] for r in (rows(sd) if sd else []) if r['kind'] == 'stop' and r['place'].get('id') == acc.get('place_id')]
                if there and ci is not None and rally(min(there, key=rally)) > rally(ci):
                    ci = min(there, key=rally)
                plan[acc['start_day_id']].append((ci, rules['bookings']['check_in'].format(name=name)))
                who_of[(acc['start_day_id'], rules['bookings']['check_in'].format(name=name))] = acc_who
            if acc.get('check_out') and acc['end_day_id'] in plan:
                co = mins(acc['check_out'])
                # Out of the room before the crew leaves: a check-out after the day's first departure is wrong.
                ed = acc['end_day_id']
                dep = first_leave(rows(day_by_id[ed]), rally(wake_at.get(ed, CUTOFF)),
                                  re.compile(rules['drive_legs'].get('skip_after_match', r'$^'), re.I))
                if dep is not None and co is not None and rally(co) > dep - 15:
                    co = max(rally(wake_at.get(ed, CUTOFF)), dep - 15) % 1440
                plan[acc['end_day_id']].append((co, rules['bookings']['check_out'].format(name=name)))
                who_of[(acc['end_day_id'], rules['bookings']['check_out'].format(name=name))] = acc_who
    # A departure fill itself worked out ("Leave for Shop" at 07:50) bounds that day's breakfast and check-out too:
    # out of the room and fed before the car leaves (Panel FT2 R2).
    leave_prefix = rules['drive_legs']['text'].split('{')[0]
    co_prefix = rules['bookings']['check_out'].split('{')[0]
    breakfast = next((m['text'] for m in rules['meals'] if not m.get('time')), None)
    for d in days:
        items = plan[d['id']]
        w = rally(wake_at.get(d['id'], CUTOFF))
        gen = sorted(rally(t) for t, text in items if text.startswith(leave_prefix) and rally(t) >= w)
        if not gen:
            continue
        for k, (t, text) in enumerate(items):
            if text.startswith(co_prefix) and rally(t) > gen[0] - 15:
                items[k] = (max(w, gen[0] - 15) % 1440, text)
            elif breakfast and text.startswith(breakfast) and rally(t) > gen[0] - 15:
                items[k] = (max(w, gen[0] - 30) % 1440, breakfast)  # before leaving, not "on the road"
    if failures and not args.allow_partial:
        sys.exit('rmp fill: routing failed for ' + '; '.join(failures) +
                 '\nNothing was changed (the existing ⚙ rows stay). Retry later, or pass --allow-partial.')
    # Only now touch the plan, and only where it differs: unchanged ⚙ rows keep their id
    # (calendar subscribers keep their event and any reminder on it).
    wanted = {(did, hhmm(t), f'{AUTO} {text}'[:500]) for did, items in plan.items() for t, text in items}
    removed = kept = added = 0
    def people_for(did, text, t=None):
        bare = text[len(AUTO) + 1:] if text.startswith(AUTO) else text
        return sorted(who_of.get((did, bare, t), who_of.get((did, bare), set())))
    for key, nid in old_auto.items():
        if key in wanted:
            kept += 1
            ids = people_for(key[0], key[2], key[1])
            if set(ids) != old_people.get(nid, set()):
                api.call('PUT', f'/trips/{tid}/days/{key[0]}/notes/{nid}', {'rmp_people': ids})
        else:
            api.call('DELETE', f'/trips/{tid}/days/{key[0]}/notes/{nid}')
            removed += 1
    for did, nid in dup_auto:
        api.call('DELETE', f'/trips/{tid}/days/{did}/notes/{nid}')
        removed += 1
    for did, t, text in sorted(wanted - set(old_auto)):
        ids = people_for(did, text, t)
        api.call('POST', f'/trips/{tid}/days/{did}/notes', {'text': text, 'time': t, **({'rmp_people': ids} if ids else {})})
        added += 1
    # A side trip (Ayla to the airport between the crew's Walmart and cabin stops) shares no one with the stops
    # before and after it: it leaves the day's route line and drive times, which follow the team (field test 3,
    # B6). Only ever set, never cleared: a chief who puts it back keeps it.
    side = 0
    for d in (days if getattr(args, 'side_trips', False) else []):
        st = [r for r in rows(d) if r['kind'] == 'stop' and r['who']]
        for a, x, c in zip(st, st[1:], st[2:]):
            if not x['route_excluded'] and x.get('id') and not (x['who'] & a['who']) and not (x['who'] & c['who']):
                api.call('PUT', f"/trips/{tid}/assignments/{x['id']}/route", {'excluded': True})
                x['route_excluded'] = True
                side += 1
    for line in tight:
        print(f'  TOO TIGHT: {line}', file=sys.stderr)
    print(json.dumps({'trip_id': tid, 'kept': kept, 'removed': removed, 'added': added, 'side_trips_off_route': side, 'days': len(days), 'routing_failures': len(failures), 'too_tight': tight}, ensure_ascii=False))


def booking_span_on(bk: dict, date: str | None) -> tuple[int, int] | None:
    """The part of the rally day `date` (04:00 to 04:00 next morning, in rally minutes) a timed booking covers."""
    import datetime as _dt
    st, en = str(bk.get('reservation_time') or ''), str(bk.get('reservation_end_time') or '')
    if not date or len(st) < 16 or not re.fullmatch(r'\d{4}-\d{2}-\d{2}', st[:10]):
        return None
    try:
        day0 = _dt.date.fromisoformat(date)
        def at(v: str) -> int:
            return (_dt.date.fromisoformat(v[:10]) - day0).days * 1440 + (mins(v[11:16]) or 0)
        a = at(st)
        z = at(en) if len(en) >= 16 and re.fullmatch(r'\d{4}-\d{2}-\d{2}', en[:10]) else a
    except ValueError:
        return None
    lo, hi = max(a, CUTOFF), min(max(a, z), 1440 + CUTOFF)
    return (lo, hi) if lo <= hi else None


# ── set-password ────────────────────────────────────────────────────────────────
def cmd_set_password(api: Api, args) -> None:
    """Change this account's password (the first admin must, before anything else).
    The new password is read from --new-file and replaces RMP_PASSWORD_FILE's content when that is set."""
    cur = os.environ.get('RMP_PASSWORD') or pathlib.Path(os.environ['RMP_PASSWORD_FILE']).read_text().strip()
    new = pathlib.Path(args.new_file).read_text().strip()
    api.call('PUT', '/auth/me/password', {'current_password': cur, 'new_password': new})
    if os.environ.get('RMP_PASSWORD_FILE'):
        pathlib.Path(os.environ['RMP_PASSWORD_FILE']).write_text(new + '\n')
    print('password changed')


# ── share / check ───────────────────────────────────────────────────────────────
def cmd_share(api: Api, args) -> None:
    t = find_trip(api, args.trip)
    tok = unwrap(api.call('POST', f"/trips/{t['id']}/share-link", {
        'share_map': True, 'share_bookings': True, 'share_packing': True, 'share_budget': False,
        # The crew brief (contacts, car, fuel plan and each row's people) only on request: it carries phone numbers.
        'share_collab': bool(getattr(args, 'brief', False))}), 'token')
    feed = api.call('POST', f"/trips/{t['id']}/feed/token")
    print(json.dumps({'trip_id': t['id'], 'share_url': f'{api.base}/shared/{tok}', 'calendar_feed': feed.get('feed_url')}, ensure_ascii=False))


def misfiled_bookings(b: dict) -> list[dict]:
    """Dated bookings (not stays) whose day isn't their date: TREK's booking form used to file a new booking under
    the day selected in the planner instead of its own date."""
    date_of = {d['id']: d.get('date') for d in b.get('days', [])}
    id_of = {d.get('date'): d['id'] for d in b.get('days', [])}
    out = []
    for r in b.get('reservations', []):
        rt = str(r.get('reservation_time') or '')
        when = rt[:10]
        if r.get('accommodation_id') is not None or r.get('type') == 'hotel':
            continue
        if not re.fullmatch(r'\d{4}-\d{2}-\d{2}', when):
            # No dated start: its day link stays as it is, but a dated end is still filed (Panel FT3 R5, Sol).
            et = str(r.get('reservation_end_time') or '')
            if re.fullmatch(r'\d{4}-\d{2}-\d{2}', et[:10]):
                want = rally_day_of(et, id_of)
                if want is not None and r.get('end_day_id') != want or want is None and r.get('end_day_id') is not None:
                    r['_rally_day'], r['_rally_end_day'], r['_clear_end'] = r.get('day_id'), want, want is None
                    out.append(r)
            continue
        r['_rally_day'] = rally_day_of(rt, id_of)
        et = str(r.get('reservation_end_time') or '')
        end_dated = bool(re.fullmatch(r'\d{4}-\d{2}-\d{2}', et[:10]))
        r['_rally_end_day'] = rally_day_of(et, id_of) if end_dated else None
        # An end dated outside the trip belongs to no day either: a stale end link is cleared too (Panel FT3 R3, Sol).
        r['_clear_end'] = end_dated and r['_rally_end_day'] is None and r.get('end_day_id') is not None
        # A booking dated before or after the trip (an entry paid weeks ahead) belongs to no day: it keeps its date,
        # and one the server snapped to an edge day is taken off it (Panel FT3 R1, Sol; R2, Astra).
        end_off = r['_rally_end_day'] is not None and r.get('end_day_id') != r['_rally_end_day']
        if r['_rally_day'] is None:
            if r.get('day_id') is not None or r['_clear_end'] or end_off:
                out.append(r)
            continue
        start_bad = r.get('day_id') is not None and r['day_id'] != r['_rally_day'] and date_of.get(r['day_id']) is not None
        # A booking inside the trip that sits on no day (a 01:30 pickup the night after the last day, filed before RMP
        # stopped snapping dates) is filed under its rally day (Panel FT3 R3, Opus R3-2).
        start_bad = start_bad or r.get('day_id') is None
        # Each dated end on its own, a missing link to an in-trip end included (Panel FT3 R4, Sol).
        end_bad = end_off
        if start_bad or end_bad or r['_clear_end']:
            out.append(r)
    return out


def rally_day_of(rt: str, id_of: dict) -> int | None:
    """The day a dated booking belongs to: its date, or the date before when timed 00:00-03:59 (a rally night)."""
    import datetime as _dt
    when = rt[:10]
    t = mins(rt[11:16]) if len(rt) >= 16 else None
    if t is not None and t < CUTOFF:
        prev = (_dt.date.fromisoformat(when) - _dt.timedelta(days=1)).isoformat()
        if prev in id_of:
            return id_of[prev]
    return id_of.get(when)


def refile_bookings(api: Api, tid: int, bad: list[dict]) -> None:
    """File each booking under its rally day (a 00:30 pickup under the evening before) and its end day."""
    for r in bad:
        api.call('PUT', f"/trips/{tid}/reservations/{r['id']}",
                 {'reservation_time': r['reservation_time'], 'reservation_end_time': r.get('reservation_end_time'),
                  'day_id': r['_rally_day'],
                  **({'end_day_id': r['_rally_end_day']} if r.get('_rally_end_day') else {'end_day_id': None} if r.get('_clear_end') else {})})


def cmd_check(api: Api, args) -> None:
    t = find_trip(api, args.trip)
    b = api.call('GET', f"/trips/{t['id']}/bundle")
    bad = misfiled_bookings(b)
    if bad and args.fix:
        refile_bookings(api, t['id'], bad)
        b = api.call('GET', f"/trips/{t['id']}/bundle")
        print(f'  fixed {len(bad)} booking(s) filed on the wrong day')
        bad = misfiled_bookings(b)
    # A day note in TREK's own day field (plans imported before field test 3) prints but has no editor in the app:
    # --fix moves it into untimed note rows the chief can edit, once (Panel FT2 R3, Sol).
    legacy = [d for d in b['days'] if str(d.get('notes') or '').strip()]
    if legacy and args.fix:
        for d in legacy:
            # Only an untimed copy counts as already there: a timed row with the same words is another row (Sol).
            have = {str(n.get('text') or '') for n in d.get('notes_items', []) if mins(n.get('time')) is None}
            for part in note_parts(str(d['notes'])):
                if part not in have:
                    api.call('POST', f"/trips/{t['id']}/days/{d['id']}/notes", {'text': part, 'time': None})
            api.call('PUT', f"/trips/{t['id']}/days/{d['id']}", {'notes': ''})
        print(f'  moved {len(legacy)} day note(s) into editable rows')
        b = api.call('GET', f"/trips/{t['id']}/bundle")
        legacy = [d for d in b['days'] if str(d.get('notes') or '').strip()]
    # A place-less row that names its people in a "[A, B]" tag (imports before Panel FT2 round 6): --fix makes them
    # the note's own people when every name is a person on the plan, a group of the plan given with --plan, or
    # "All Team"; the tag then leaves the text. Anything else is reported and left as it is.
    tags, tag_left = people_tags(b, json.loads(pathlib.Path(args.plan).read_text()) if getattr(args, 'plan', None) else None)
    if tags and args.fix:
        for did, n, text, ids in tags:
            api.call('PUT', f"/trips/{t['id']}/days/{did}/notes/{n['id']}", {'text': text, 'rmp_people': ids})
        print(f'  gave {len(tags)} row(s) their people from a "[…]" tag')
        tags = []
    print(f"{t['title']} (#{t['id']}) {t.get('start_date')} → {t.get('end_date')}")
    for d in sorted(b['days'], key=lambda d: d['day_number']):
        a = d.get('assignments', [])
        n = d.get('notes_items', [])
        auto = sum(1 for x in n if str(x.get('text', '')).startswith(AUTO))
        print(f"  {d['date']} {d.get('title') or '':28} stops {len(a):3}  notes {len(n):3}  ⚙ {auto}")
    print(f"  people {len(b.get('members', []))}  venues {len(b.get('places', []))}  bookings {len(b.get('reservations', []))}"
          f"  travelers {sum(len(r.get('travelers', [])) for r in b.get('reservations', []))}"
          f"  participants {sum(len(a.get('participants', [])) for d in b['days'] for a in d.get('assignments', []))}"
          f"  checklist {len(b.get('todoItems', []))}  packing {len(b.get('packingItems', []))}")
    for d in legacy:
        print(f"  DAY NOTE: {d['date']} has a day note the app can't edit (rmp check --fix moves it into a row)")
    for did, n, text, ids in tags:
        print(f"  PEOPLE TAG: {text!r} names its people in its text (rmp check --fix makes them the row's people)")
    for did, n, unknown in tag_left:
        print(f"  PEOPLE TAG: {str(n.get('text'))[:60]!r} names {', '.join(unknown)}: not a person on the plan"
              f" (pass --plan with the event's plan JSON for its groups, or pick the people in the row's editor)")
    for r in bad:
        print(f"  WRONG DAY: booking #{r['id']} {r.get('title')!r} is dated {str(r['reservation_time'])[:10]}"
              f" but filed under another day (rmp check --fix)")


# ── shift ───────────────────────────────────────────────────────────────────────
def cmd_shift(api: Api, args) -> None:
    """Move a car's controls by its start offset: event plans carry first-car times, car 717 starts 10 minutes
    later. Shifts the rows of one day (from --from on, and/or those matching --match) by N minutes; ⚙ rows are
    left to `fill` (re-run it after). Prints what moved; --dry-run changes nothing (field test 3, F2)."""
    t = find_trip(api, args.trip)
    b = api.call('GET', f"/trips/{t['id']}/bundle")
    day = next((d for d in b['days'] if d.get('date') == args.date), None)
    if not day:
        sys.exit(f'rmp shift: no day {args.date} in {t["title"]}')
    start = rally(mins(args.from_)) if args.from_ else None
    # A leg's rows only: CRC/NARC re-seed the start order at every restart, so each leg has its own offset (field
    # test 4, F3): shift DATE +18 --until 13:00, then DATE +16 --from 13:00 --until 18:00 …
    until = rally(mins(args.until)) if getattr(args, 'until', None) else None
    match = re.compile(args.match, re.I) if args.match else None
    moved = []
    # --legs "+18 13:00 +16 18:00 +15": each leg's offset, the leg chosen by the row's ORIGINAL time, all in one pass,
    # so a row is never moved twice by consecutive shifts (Panel FT3 R1, Astra).
    legs = None
    if getattr(args, 'legs', None):
        tok = args.legs.split()
        if len(tok) % 2 == 0 or not all(re.fullmatch(r'[+-]?\d+', x) for x in tok[::2]) or not all(mins(x) is not None for x in tok[1::2]):
            sys.exit('rmp shift: --legs is "OFFSET HH:MM OFFSET HH:MM … OFFSET", e.g. "+18 13:00 +16 18:00 +15"')
        legs = ([int(x) for x in tok[::2]], [rally(mins(x)) for x in tok[1::2]])
    elif args.minutes is None:
        sys.exit('rmp shift: give MINUTES or --legs')

    def offset(t0, text):
        if t0 is None or str(text).startswith(AUTO):
            return None
        if start is not None and rally(t0) < start:
            return None
        if until is not None and rally(t0) >= until:
            return None
        if match and not match.search(str(text)):
            return None
        if legs:
            return legs[0][sum(1 for bnd in legs[1] if rally(t0) >= bnd)]
        return args.minutes

    def pick(t0, text):
        return offset(t0, text) is not None
    # A shift must keep each row on its rally day: 03:55 + 10 is 04:05, the next morning's day (Panel FT2 R4, Astra).
    # Checked for every row before anything is written; one that would cross 04:00 stops the whole shift.
    crossing = []
    for a in day.get('assignments', []):
        for tt in (mins(a.get('assignment_time')), mins(a.get('assignment_end_time'))):
            m = offset(mins(a.get('assignment_time')), a.get('notes') or (a.get('place') or {}).get('name', ''))
            if tt is not None and m is not None and rally(tt) + m != rally((tt + m) % 1440):
                crossing.append(f"{hhmm(tt)} {str(a.get('notes') or '')[:40]}")
    for n in day.get('notes_items', []):
        tt = mins(n.get('time'))
        m = offset(tt, n.get('text'))
        if m is not None and rally(tt) + m != rally((tt + m) % 1440):
            crossing.append(f"{hhmm(tt)} {str(n.get('text') or '')[:40]}")
    if crossing:
        sys.exit('rmp shift: these rows would cross 04:00 into another rally day; nothing was changed: ' + '; '.join(crossing)
                 + '\nNarrow the shift with --from / --match, or move them by hand.')
    for a in day.get('assignments', []):
        t0, e0 = mins(a.get('assignment_time')), mins(a.get('assignment_end_time'))
        text = a.get('notes') or (a.get('place') or {}).get('name', '')
        m = offset(t0, text)
        if m is not None:
            body = {'place_time': hhmm(t0 + m), 'end_time': hhmm(e0 + m) if e0 is not None else None}
            moved.append((hhmm(t0), body['place_time'], text[:60]))
            if not args.dry_run:
                api.call('PUT', f"/trips/{t['id']}/assignments/{a['id']}/time", body)
    for n in day.get('notes_items', []):
        t0 = mins(n.get('time'))
        m = offset(t0, n.get('text'))
        if m is not None:
            new = re.sub(r'^\s*\d{1,2}:\d{2}', hhmm(t0 + m), n['time'], count=1)
            moved.append((hhmm(t0), hhmm(t0 + m), str(n.get('text'))[:60]))
            if not args.dry_run:
                api.call('PUT', f"/trips/{t['id']}/days/{day['id']}/notes/{n['id']}", {'text': n['text'], 'time': new})
    for old, new, text in sorted(moved, key=lambda m: rally(mins(m[0]))):
        print(f'  {old} → {new}  {text}')
    print(json.dumps({'trip_id': t['id'], 'date': args.date, 'minutes': args.minutes if not legs else args.legs, 'moved': len(moved),
                      'dry_run': bool(args.dry_run)}, ensure_ascii=False))


def main() -> None:
    ap = argparse.ArgumentParser(prog='rmp', description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest='cmd', required=True)
    s = sub.add_parser('bootstrap'); s.add_argument('--prune-categories', action='store_true', help="delete TREK's default categories")
    s = sub.add_parser('import'); s.add_argument('plan'); s.add_argument('--replace', action='store_true')
    s = sub.add_parser('branch'); s.add_argument('trip'); s.add_argument('--car', required=True); s.add_argument('--title')
    s.add_argument('--owner', help="crew chief's account e-mail: hand the new car plan to them")
    s = sub.add_parser('handover'); s.add_argument('trip'); s.add_argument('email')
    s = sub.add_parser('merge-guest', help="as the plan's owner: merge their guest into their account"); s.add_argument('trip')
    s = sub.add_parser('fill'); s.add_argument('trip'); s.add_argument('--rules')
    s.add_argument('--allow-partial', action='store_true', help='apply even if some drive-time lookups failed')
    s.add_argument('--side-trips', action='store_true', help="take side trips (a stop sharing no one with its neighbours) off the day's route; use on the first fill, a chief's later choice is kept by leaving it off")
    s = sub.add_parser('share'); s.add_argument('trip'); s.add_argument('--brief', action='store_true', help='also share the crew brief: contacts, car, fuel plan, people per row')
    s = sub.add_parser('shift'); s.add_argument('trip'); s.add_argument('date', help='YYYY-MM-DD')
    s.add_argument('minutes', type=int, nargs='?', help='+10 for a car that starts 10 minutes after the first car')
    s.add_argument('--legs', help='one offset per leg, split at restart times: "+18 13:00 +16 18:00 +15" (rows picked by their original time)')
    s.add_argument('--from', dest='from_', help='only rows at or after HH:MM (rally-day order)')
    s.add_argument('--until', help='only rows before HH:MM (rally-day order): one leg of a rally that re-seeds at restarts')
    s.add_argument('--match', help='only rows whose text matches this pattern, e.g. "MTC|TC|SS|Service"')
    s.add_argument('--dry-run', action='store_true')
    s = sub.add_parser('set-password'); s.add_argument('--new-file', required=True)
    s = sub.add_parser('track', help="a stage venue's own line on the map: the organiser's GPX/KML, or a road line through points")
    s.add_argument('trip'); s.add_argument('venue'); g = s.add_mutually_exclusive_group()
    g.add_argument('--file'); g.add_argument('--via', help='"lat,lng lat,lng …": start, via points, finish'); g.add_argument('--clear', action='store_true')
    s.add_argument('--remove-source', action='store_true', help='with --from-venue: delete the old venue once the line is stored, if no row, stay or booking uses it')
    g.add_argument('--from-venue', dest='from_venue', help="copy the line of a venue made by the app's Import file (its name, or its id when several share a name) onto this stage")
    s.add_argument('--dry-run', action='store_true')
    s = sub.add_parser('check'); s.add_argument('trip'); s.add_argument('--fix', action='store_true', help='refile bookings dated on another day, move legacy day notes into rows, turn "[…]" people tags into row people')
    s.add_argument('--plan', help="the event's plan JSON: resolves its group names (\"Tow crew\") in people tags")
    s = sub.add_parser('validate', help='check a plan JSON without an instance'); s.add_argument('plan')
    args = ap.parse_args()
    if args.cmd == 'validate':
        validate_plan(json.loads(pathlib.Path(args.plan).read_text()))
        print('plan OK')
        return
    api = Api()
    api.login()
    {'bootstrap': cmd_bootstrap, 'import': cmd_import, 'branch': cmd_branch, 'fill': cmd_fill,
     'share': cmd_share, 'shift': cmd_shift, 'merge-guest': cmd_merge_guest, 'check': cmd_check, 'track': cmd_track, 'set-password': cmd_set_password, 'handover': cmd_handover}[args.cmd](api, args)


if __name__ == '__main__':
    main()
