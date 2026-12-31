#!/usr/bin/env python3
"""rmp: the agent and admin CLI for an RMP instance (REST API, standard library only).

    rmp bootstrap                       apply RMP's admin defaults (addons, categories, defaults, permissions, backups)
    rmp import PLAN.json [--replace]    create an event trip from a reviewed plan JSON (agent/plan.schema.json)
    rmp branch TRIP --car 262 [--title T] [--owner EMAIL]  copy an event trip into a car plan, keeping people,
                                        participants and travelers; --owner hands it to the crew chief
    rmp fill TRIP [--rules F]           add or refresh ⚙ assumption rows (wake, meals, drive legs, bed, check-in/out)
    rmp handover TRIP EMAIL             make a crew chief's account the car plan's owner (adds them as a member first)
    rmp share TRIP [--brief|--no-brief] create the read-only share link and calendar feed, print both URLs;
                                        --brief adds the crew brief (contacts, fuel plan, who is on each row),
                                        --no-brief takes it off; an existing link keeps its other settings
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
import datetime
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
# The server's own router (P7): set by use_router() when /api/auth/app-config says rmp_router (RMP_ROUTER_URL on the
# server); route questions then go to its /api/rmp/osrm proxy (Valhalla, answered in OSRM's shape) as the browser's do.
_ROUTER: 'Api | None' = None


def use_router(api: 'Api') -> bool:
    """Route through the server when it advertises its own router; else the public OSRM hosts, as before."""
    global _ROUTER
    cfg = api.call('GET', '/auth/app-config', ok404=True) or {}
    _ROUTER = api if cfg.get('rmp_router') else None
    return _ROUTER is not None


def _route_request(coords: str, query: str) -> urllib.request.Request:
    """An OSRM-shaped driving route request: to the server's proxy (signed in) when it has one, else public OSRM."""
    if _ROUTER is not None:
        headers = {'User-Agent': UA, 'X-Requested-With': 'XMLHttpRequest'}
        if _ROUTER.token:
            headers['Authorization'] = 'Bearer ' + _ROUTER.token
        return urllib.request.Request(f"{_ROUTER.base}/api/rmp/osrm/route/v1/driving/{coords}?{query}", headers=headers)
    return urllib.request.Request(f"{OSRM}/{coords}?{query}", headers={'User-Agent': UA})


def _route_open(req: urllib.request.Request, timeout: float):
    return (_ROUTER.op if _ROUTER is not None else urllib.request.build_opener()).open(req, timeout=timeout)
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
            except (urllib.error.URLError, TimeoutError, ConnectionError, OSError) as e:
                # The server is not there (tunnel down, wrong RMP_URL): one line, not a traceback (P7 R1, Opus 8).
                reason = getattr(e, 'reason', None) or e
                raise SystemExit(f"rmp: can't reach {self.base} ({reason}). Is the server up and RMP_URL right?")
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


def booking_end_zones(api, tid) -> dict[tuple[int, str], str]:
    """Each rental hand-over's zone as the server resolved it for the calendar (DTSTART;TZID=… on UID
    trek-pickup-<id> / trek-dropoff-<id>), keyed (id, 'pickup'|'dropoff'): the editors save a rental's ends with coordinates
    only (timezone null), and the export knows their zones (P9 R3, Sol 3 / Opus 3). Empty when the export can't be read."""
    try:
        ics = api.call('GET', f'/trips/{tid}/export.ics', raw=True)
    except SystemExit:
        return {}
    if not isinstance(ics, str):
        return {}
    ics = ics.replace('\r\n ', '').replace('\n ', '')
    out = {}
    for ev in ics.split('BEGIN:VEVENT')[1:]:
        u = re.search(r'^UID:trek-(pickup|dropoff)-(\d+)@', ev, re.M)
        z = re.search(r'^DTSTART;TZID=([^:\r\n]+):', ev, re.M)
        if u and z:
            out[(int(u.group(2)), u.group(1))] = z.group(1)
    return out


_ABBR = {'EST': -5, 'EDT': -4, 'CST': -6, 'CDT': -5, 'MST': -7, 'MDT': -6, 'PST': -8, 'PDT': -7, 'AKST': -9, 'AKDT': -8}


def explicit_offsets(text: str | None) -> list[int]:
    """The fixed offsets (minutes) a row writes itself ("01:30 (CDT) to 02:30 (CST)": [-300, -360]); the app's
    rmpExplicitOffsets does the same, and the calendar exports such a row in UTC."""
    found = re.findall(r'\((EST|EDT|CST|CDT|MST|MDT|PST|PDT|AKST|AKDT)\)|\d{1,2}:\d{2}\s*(EST|EDT|CST|CDT|MST|MDT|PST|PDT|AKST|AKDT)\b', str(text or ''))
    return [_ABBR[a or b] * 60 for a, b in found]


def clock_tags(text: str | None) -> list[tuple[int, int]]:
    """The abbreviations written right after a clock, as (minutes, offset): "00:50 to 01:10 (CST)" is [(70, -360)]; such a
    tag belongs to that clock only (rmpClockTags in the app; Panel FT3 R10, Astra)."""
    return [(int(h) * 60 + int(m), _ABBR[a] * 60) for h, m, a in
            re.findall(r'\b(\d{1,2}):(\d{2})\s*\(?(EST|EDT|CST|CDT|MST|MDT|PST|PDT|AKST|AKDT)\b\)?', str(text or ''))]


def written_offset_for(text: str | None, clock_min: int, which: str) -> int | None:
    """The offset a row writes for one of its clocks (rmpWrittenOffsetFor): the tag after that clock; else, with no tag
    after any clock, the first (start) or the last of two (end) written tags; else None."""
    tagged = clock_tags(text)
    own = [o for c, o in tagged if c == clock_min % 1440]
    if own:
        return own[0]
    if tagged:
        return None
    offs = explicit_offsets(text)
    if which == 'start':
        return offs[0] if offs else None
    return offs[-1] if len(offs) > 1 else None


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
        # P9 R5 (Sol 3): the schema's required keys are checked here, before import or --replace writes anything
        for k in ('title', 'check_in_date', 'check_out_date'):
            if not bk.get(k):
                errs.append(f"bookings[{i}] {bk.get('title') or ''!r}: {k} is missing (required)")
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


# The Fuel note's grammar, as the Fuel and Car notes and the printout read it (overlay/client/src/rmp/fuel.ts).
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
    # Oldest first, so the copy's note ids keep the source's order and the Crew Book picks the same Car and Fuel
    # notes on the branch as on the source (Panel v1 R2 Astra 3).
    for n in sorted(snotes, key=lambda n: int(n.get('id') or 0)):
        content = n.get('content') or ''
        if re.match(r'^\s*car\b', n.get('title') or '', re.I):
            content = car_note_for(content, args.car)
        api.call('POST', f'/trips/{nid}/collab/notes', {'title': n['title'], 'content': content})
    # fill's memory note (field test 5, B5) now too: a note posted later notifies the crew once.
    mem_title = fill_memory_title()
    if mem_title and not memory_note(snotes, mem_title):
        api.call('POST', f'/trips/{nid}/collab/notes', {'title': mem_title, 'content': memory_text(set())})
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
        if _ROUTER is None:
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
    """Driving (seconds, metres) from a to b via the server's router (use_router) or public OSRM. None = no route
    exists. Raises RoutingError when the service can't be reached after retries, so callers never mistake an outage
    for "no leg needed"."""
    last = None
    for attempt in range(4):
        try:
            with _route_open(_route_request(f"{a['lng']},{a['lat']};{b['lng']},{b['lat']}", 'overview=false'), 20) as r:
                j = json.loads(r.read())
            if j.get('code') == 'NoRoute':
                return None
            route = (j.get('routes') or [None])[0]
            if j.get('code') != 'Ok' or not route:
                raise RoutingError(j.get('code') or 'no routes')
            return route['duration'], route['distance']
        except urllib.error.HTTPError as e:
            last = e
            if e.code == 429:
                # The proxy's per-user allowance (120 questions a minute): wait what it says, once per attempt (P7 R1, Opus 5).
                try: wait = min(60.0, float(e.headers.get('Retry-After') or 30))
                except ValueError: wait = 30.0
                time.sleep(wait)
            else:
                time.sleep(1.5 * (attempt + 1))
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
    """A road line through start, via points and finish (the server's router or public OSRM, one request), for a stage
    whose organiser publishes the roads but no GPX: the chief or the agent traces it from the stage map's road names."""
    with _route_open(_route_request(';'.join(f'{p[1]},{p[0]}' for p in points), 'overview=full&geometries=geojson'), 30) as r:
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


def _stage_key(s: str) -> str:
    """A stage name to compare by: lower case, without a trailing "(SS1–SS4)" and a run numeral ("Reverse II", "Bataram 2")."""
    s = re.sub(r'\s+', ' ', s.split('·')[0]).strip().lower()
    while True:
        t = re.sub(r'\s*\([^()]*\)\s*$', '', s)
        t = re.sub(r'\s+(?:run |pass )?(?:[ivx]{1,4}|\d)$', '', t).strip()
        if t == s:
            return s
        s = t


def fuel_stage_runs(notes: list[dict], name: str) -> list[float]:
    """The Fuel note's lengths, in km, of every run of the stage this venue is ("Stage: SS1 Rocky Ridge, 10.4" in miles,
    or "…, 4.26 km"): one venue "Nehalem Divide Reverse (SS1–SS4)" is the stage of "SS1 Nehalem Divide Reverse I" to
    "SS4 … IV" (P5 R1, Neon 11). The bundle carries no collab notes; the caller reads them (field test 4, B3)."""
    key = _stage_key(name)
    exact, loose = [], []
    for n in notes:
        if str(n.get('title') or '').lower().startswith('fuel'):
            for line in str(n.get('content') or '').splitlines():
                m = re.match(r'\s*(?:stage|ss)\s*:\s*(.+?),\s*~?\s*([\d.]+)\s*(km|mi|miles?)?\b', line, re.I)
                if not m or not key:
                    continue
                label = _stage_key(re.sub(r'^\s*SS\s?\d+[a-z]?(?:\s?/\s?\d+[a-z]?)*(?!\w)[\s:.·-]*', '', m.group(1), flags=re.I))
                v = float(m.group(2))
                v = v if (m.group(3) or '').lower() == 'km' else v * 1.609344
                if label == key:
                    exact.append(v)
                elif re.search(rf'(?<!\w){re.escape(key)}(?!\w)', label) or key in m.group(1).lower():
                    loose.append(v)
    # "Nehalem Divide" is not "Nehalem Divide Reverse" when the note names both.
    return exact or loose


def fuel_stage_km(notes: list[dict], name: str) -> float | None:
    """The Fuel note's length, in km, of one run of this venue's stage (the first one listed), or None."""
    runs = fuel_stage_runs(notes, name)
    return runs[0] if runs else None


def track_reversed(pin: list, pts: list) -> tuple | None:
    """(start km, end km) from the venue pin when the line's end is clearly nearer the pin than its start, else None."""
    if len(pts) < 2:
        return None
    a, z = track_km([pin, pts[0][:2]]), track_km([pin, pts[-1][:2]])
    return (a, z) if a > 0.5 and z < a / 2 else None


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
    elif getattr(args, 'reverse', False) and p.get('route_geometry'):
        # --reverse alone: turn the stored line round (a line saved finish → start; rmp check names it; P6 R1, Opus N2).
        pts = json.loads(p['route_geometry'])
    else:
        sys.exit('rmp track: give --file, --via, --from-venue, --clear, or --reverse alone to turn the stored line round')
    if getattr(args, 'reverse', False):
        pts = list(reversed(pts))
    km = track_km(pts)
    out = {'venue': p['name'], 'points': len(pts), 'km': round(km, 2), 'miles': round(km / 1.609344, 2)}
    if p.get('lat') is not None and p.get('lng') is not None:
        # A line far from its venue is the wrong stage or a file with latitude and longitude swapped (Panel FT3 R2, Opus).
        near = min(track_km([[float(p['lat']), float(p['lng'])], q[:2]]) for q in pts)
        if near > 10:
            out['warning_far'] = f"the line's nearest point is {near:.0f} km from {p['name']}: the wrong stage, or latitude and longitude swapped?"
        # The venue pin is the stage start: a line whose far end sits at the pin runs finish → start (P5 R3, Fable F5).
        rev = track_reversed([float(p['lat']), float(p['lng'])], pts)
        if rev:
            out['warning_direction'] = f"the line ends {rev[1]:.1f} km from the {p['name']} pin and starts {rev[0]:.1f} km from it: " \
                "it runs toward the venue pin, finish → start. Reversed? Run it again with --reverse"
    notes = unwrap(api.call('GET', f"/trips/{t['id']}/collab/notes", ok404=True) or {}, 'notes') or []
    runs = fuel_stage_runs(notes, p['name'])
    fuel = runs[0] if runs else None
    if fuel:
        out['fuel_note_km'] = round(fuel, 2)
        # A stage run more than once ("SS1 … I" to "SS4 … IV") is one line on the map: compare one run (P5 R1, Neon 11).
        each = ''
        if len(runs) > 1:
            out['fuel_note_runs'] = len(runs)
            each = f" (one run; {len(runs)} runs match"
            each += ')' if all(abs(r - fuel) <= 0.01 for r in runs) else \
                f", of different lengths: {', '.join(f'{r:.2f}' for r in runs)} km)"
        if abs(fuel - km) > max(0.3, 0.05 * fuel):
            out['warning'] = f"the Fuel note says {fuel:.2f} km ({fuel / 1.609344:.2f} mi) for this stage{each}; the track is {km:.2f} km"
        elif each:
            out['fuel_note'] = f"matches the Fuel note{each}"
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


# A row that is the crew's own check-out (fill-rules.json bookings.check_out_match overrides it).
CHECK_OUT_MATCH = (r'check.?out|\bkey(s| ?cards?)? (to|back|in(to)?)\b|\b(return(s|ed|ing)?|drop(s|ped|ping)?( off)?|hand(s|ed|ing)? '
                   r'(in|back)) (the |our |room |all )*key( ?cards?|s)?\b')

# own_power_match's {car} when the trip title names no car: no number matches, since "Ram 2500 leaves" can't be told from
# the rally car leaving (Panel FT3 R9, Opus R9-3); "drive the (rally) car" still does. `rmp branch --car` names the car.
OWN_NO_CAR = r'(?!x)x'

# fill's memory of the ⚙ rows it proposed (field test 5, B5): a collab note fill owns, on the server next to the plan,
# so it survives between runs and machines, and the chief can read and edit it. Not shared: the crew brief carries only
# the Contacts, Car and Fuel notes.
MEMORY_HEAD = ("Rows `rmp fill` proposed on its last run: date, time, row, the ids of its people. A ⚙ row deleted from the "
               "plan stays deleted while fill would propose exactly that row again; a change in the plan that changes the row "
               "(another time, text or people) proposes it again. Delete a line here to let fill add that row back. "
               "Under the \"last fill: too tight\" line at the end: the drive legs fill's last run found too tight, which `rmp check` repeats "
               "(fill replaces that part when its report changes). fill rewrites this note.")
# The too-tight report fill keeps under this line of its memory note, for `rmp check` (P5 R2, Opus N3): check can't
# work out drive times itself (it needs routing), so it repeats what the last fill found. Not memory rows.
TIGHT_HEAD = '# last fill: too tight'


def fill_memory_title(rules_path=None) -> str | None:
    try:
        return json.loads(pathlib.Path(rules_path or HERE / 'fill-rules.json').read_text()).get('memory', {}).get('note_title')
    except (OSError, ValueError):
        return None


def memory_note(notes: list, title: str | None) -> dict | None:
    return next((n for n in notes if title and str(n.get('title') or '').strip() == title), None)


def memory_lines(content: str | None) -> set[str]:
    rows_part = str(content or '').split('\n' + TIGHT_HEAD)[0]
    return {ln.strip() for ln in rows_part.splitlines() if re.match(r'^\d{4}-\d{2}-\d{2} \d{2}:\d{2} ', ln.strip())}


def memory_report(content: str | None) -> tuple[str, list[str]] | None:
    """(when, lines) of the too-tight report the last fill stored in its memory note; None when there is none."""
    head, _, rest = str(content or '').partition('\n' + TIGHT_HEAD)
    if not _:
        return None
    first, _, body = rest.partition('\n')
    when = re.sub(r'^\W*(since\s*)?', '', first).strip()
    return when, [ln.strip()[2:].strip() for ln in body.splitlines() if ln.strip().startswith('- ')]


def report_lines(tight: list[str], failures: list[str], checks: list[str] | None = None) -> list[str]:
    out = [' '.join(t.split()) for t in tight]
    if failures:
        out.append(f"(routing failed for {len(failures)} leg(s): those legs weren't checked)")
    # fill's CHECK lines too (a bed by a hotel on a night with no room), so `check` repeats them until the next fill
    # (P5 R5, Fable F2: printed once by fill, gone the next time the chief ran check).
    out += [f"CHECK: {' '.join(c.split())}" for c in (checks or [])]
    return out or ['none']


# Airports RRC flies through, by IATA code, with their zones: the same table as overlay/shared/src/rmp/rally.ts
# AIRPORT_ZONE (test_fill.py checks the two agree). `check` reads "MQT" as an airport only when it is here (P5 R5, Neon 3).
AIRPORT_ZONE = {c: z for z, codes in {
    'America/New_York': 'ATL BOS BWI CLT CVG CLE CMH DCA IAD FLL JFK LGA EWR MCO MIA PHL PIT RDU TPA BDL ALB BUF ROC SYR PWM BGR BTV MHT ORF RIC JAX CHS SAV GSP TYS CHA',
    'America/Detroit': 'DTW GRR MQT CMX TVC LAN FNT MBS PLN APN CIU ESC AZO',
    'America/Indiana/Indianapolis': 'IND',
    'America/Toronto': 'YYZ YOW YUL YQB YTZ YXU YQT',
    'America/Halifax': 'YHZ',
    'America/Chicago': 'ORD MDW MSP MKE STL MCI DFW DAL IAH HOU AUS SAT MSY MEM BNA OMA DSM GRB ATW MSN RST DLH CID TUL OKC LIT IMT IWD RHI CWA EAU LSE',
    'America/Winnipeg': 'YWG',
    'America/Denver': 'DEN SLC ABQ COS BZN BIL JAC GJT ASE EGE',
    'America/Boise': 'BOI',
    'America/Phoenix': 'PHX TUS',
    'America/Edmonton': 'YYC YEG',
    'America/Los_Angeles': 'LAX SFO OAK SJC SAN SMF SEA PDX GEG LAS RNO BUR ONT SNA PSP EUG MFR RDM',
    'America/Vancouver': 'YVR YLW YYJ',
    'America/Anchorage': 'ANC FAI',
    'Pacific/Honolulu': 'HNL OGG',
}.items() for c in codes.split()}
AIRPORTS = frozenset(AIRPORT_ZONE)

# The ends of a flight-like booking: an explicit arrow first; else the word "to" in any case ("MQT to MSP", "MQT TO MSP").
# Airport codes stay uppercase (P6 R2, Astra 1). Anything else splits at an arrow only.
AIRPORT_PAIR = re.compile(r'\b([A-Z]{3})\b[^→\n]*?(→|->|\b[Tt][Oo]\b)[^→\n]*?\b([A-Z]{3})\b')
ARROW_SPLIT = re.compile(r'^(.*?)(?:→|->)(.*)$', re.S)
WORD_SPLIT = re.compile(r'^(.*?)\b[Tt][Oo]\b(.*)$', re.S)
# A zone written for a clock: an abbreviation in brackets or after a clock (case-sensitive, as rally.ts: "est." and "Mt" are
# not zones), a name in brackets or as "<name> time" (any case), an IANA name.
_ZONE_WRITTEN = re.compile(r'\((?:[^()]*,\s*)?(?i:eastern|central|mountain|pacific|alaska)\)|\b(?i:eastern|central|mountain|pacific|alaska) time\b'
                           r'|\((?:[^()]*,\s*)?(?:ET|EST|EDT|CT|CST|CDT|MT|MST|MDT|PT|PST|PDT|AKT|AKST|AKDT)\)|\d{1,2}:\d{2}\s*(?:ET|EST|EDT|CT|CST|CDT|MT|MST|MDT|PT|PST|PDT|AKT|AKST|AKDT)\b'
                           r'|\b(?:America|Europe|Pacific|Asia|Australia|Africa|Atlantic)/[A-Za-z_]+')
_ZONE_NAMES = {'e': 'America/New_York', 'c': 'America/Chicago', 'm': 'America/Denver', 'p': 'America/Los_Angeles', 'a': 'America/Anchorage'}


def zones_at(text: str) -> list[tuple[int, str]]:
    """The zones a text writes, with where ([index, zone]), in text order (rally.ts zonesAt)."""
    out = []
    for m in _ZONE_WRITTEN.finditer(text or ''):
        w = m.group(0).strip('()')
        key = w.rsplit(',', 1)[-1].strip()            # "(MSP, Central)" → "Central"; "08:30 CT" → "CT"
        key = re.sub(r'^\d{1,2}:\d{2}\s*', '', key)    # the clock before an abbreviation
        if '/' in key:
            z = key
        elif key.lower().startswith(('ak', 'alaska')):
            z = 'America/Anchorage'
        else:
            z = _ZONE_NAMES.get(key[:1].lower())
        if z:
            out.append((m.start(), z))
    return out


def airports_at(text: str) -> list[tuple[int, str]]:
    return [(m.start(), AIRPORT_ZONE[m.group(1)]) for m in re.finditer(r'\b([A-Z]{3})\b', text or '') if m.group(1) in AIRPORT_ZONE]


_ARRIVAL_CLAUSE = re.compile(r'\b(arr(?:ives?|ival|iving|\.)?|lands?|landing)\b', re.I)


def same_zone(a: str | None, b: str | None) -> bool:
    """Whether two zones keep the same clock all year (America/Detroit and America/New_York are both Eastern)."""
    if not a or not b:
        return False
    if a == b:
        return True
    import zoneinfo
    try:
        za, zb = zoneinfo.ZoneInfo(a), zoneinfo.ZoneInfo(b)
    except (KeyError, zoneinfo.ZoneInfoNotFoundError):
        return False
    return all(za.utcoffset(d) == zb.utcoffset(d) for d in (datetime.datetime(2026, 1, 15, 12), datetime.datetime(2026, 7, 15, 12)))


def _clause_around(text: str, pos: int) -> tuple[int, int]:
    open_, close = text.rfind('(', 0, pos + 1), text.find(')', pos)
    if open_ >= 0 and close > pos and ')' not in text[open_:pos]:
        return open_, close + 1
    start = max(text.rfind(',', 0, pos), text.rfind('·', 0, pos), text.rfind(';', 0, pos), -1) + 1
    ends = [i for i in (text.find(',', pos), text.find('·', pos), text.find(';', pos)) if i > pos]
    return start, (min(ends) if ends else len(text))


def _end_evidence(text: str) -> str | None:
    zs, aps = zones_at(text), airports_at(text)
    return zs[0][1] if zs else (aps[0][1] if aps else None)


def flight_ends(title: str, location: str) -> tuple[bool, bool]:
    """Whether a flight-like booking's departure and arrival each have a zone basis (a zone written for THAT end or a
    known airport named for it), by the rule rally.ts bookingEnds uses (P7, Astra 1, Sol 1): ends split at an arrow, else
    at "to"; a field without a separator lends its evidence to the end whose airport it names; without a separator an
    arrival clause ("arrives", "lands", "arr.") starts the arrival's text, else the second distinct airport does; a zone
    and an airport in the same zone (or two names of one zone) describe one end; a repeated origin code is the departure."""
    def split(s):
        m = ARROW_SPLIT.match(s or '') or WORD_SPLIT.match(s or '')
        return [m.group(1), m.group(2)] if m else None
    fields = [title or '', location or '']
    separated = [split(f) for f in fields]
    # An arrival clause splits its own field like a separator (P7, Astra 1a); the other field lends by the code it names.
    clauses = [(lambda m: [f[:m.start()], f[m.start():]] if m else None)(_ARRIVAL_CLAUSE.search(f)) for f in fields]
    # Each field split on its own (arrow, else arrival clause) before the sides are combined: an arrow in the location
    # must not stop the title's clause from being read (P7 R1, Astra 1; rally.ts bookingEnds does the same).
    splits = [separated[k] or clauses[k] for k in range(len(fields))]
    if any(splits):
        side_text = lambda i: ' '.join(x[i] for x in splits if x)
        a, b = _end_evidence(side_text(0)), _end_evidence(side_text(1))
        for k, f in enumerate(fields):
            if splits[k]:
                continue
            for m in re.finditer(r'\b([A-Z]{3})\b', f):
                side = next((i for i in (0, 1) if re.search(rf'\b{m.group(1)}\b', side_text(i))), None)
                if side is None:
                    continue
                c0, c1 = _clause_around(f, m.start())
                zs = zones_at(f[c0:c1])
                tag = zs[0][1] if zs else None
                z = tag or AIRPORT_ZONE.get(m.group(1))
                if not z:
                    continue
                if side == 0:
                    a = tag or a or z
                else:
                    b = tag or b or z
        return a is not None, b is not None
    text = ' '.join(fields)
    codes = [m for m in re.finditer(r'\b([A-Z]{3})\b', text) if m.group(1) in AIRPORT_ZONE]
    distinct, seen = [], set()
    for m in codes:
        if m.group(1) not in seen:
            seen.add(m.group(1)); distinct.append(m)
    if len(distinct) > 1:
        cut = distinct[1].start()
        a, b = _end_evidence(text[:cut]), _end_evidence(text[cut:])
        if a is not None or b is not None:
            return a is not None, b is not None
    tokens = sorted(zones_at(text) + ([(distinct[0].start(), AIRPORT_ZONE[distinct[0].group(1)])] if distinct else []))
    ends: list[str] = []
    for _, z in tokens:
        if not any(same_zone(e, z) for e in ends):
            ends.append(z)
    return bool(ends), len(ends) >= 2


def airport_pair(text: str) -> bool:
    """Two airport codes the app knows either side of → or "to": a flight by itself. Two three-letter words are not
    ("Tow RRC → MTC"; P6 R1, Astra 2). The same rule as rally.ts rmpAirportPair."""
    return any(m.group(1) in AIRPORTS and m.group(3) in AIRPORTS for m in AIRPORT_PAIR.finditer(text))


TYPED_TRANSPORT = frozenset(['flight', 'train', 'bus', 'ferry', 'car'])


def endpoint_ends(r: dict) -> tuple[bool | None, bool | None]:
    """A typed Flight or Rental's own ends (the app's rmpStructuredZones): True where its from/to endpoint carries a
    zone (its airport's, or coordinates to look one up), None where the booking has no such field."""
    eps = sorted(r.get('endpoints') or [], key=lambda e: e.get('sequence') or 0)
    def known(e):
        return bool(e and (e.get('timezone') or (e.get('lat') is not None and e.get('lng') is not None)))
    frm = next((e for e in eps if e.get('role') == 'from'), eps[0] if len(eps) > 1 else None)
    to = next((e for e in eps if e.get('role') == 'to'), eps[-1] if len(eps) > 1 else None)
    meta = r.get('metadata') or {}
    if isinstance(meta, str):
        try: meta = json.loads(meta)
        except ValueError: meta = {}
    dep = True if known(frm) or meta.get('departure_timezone') else None
    arr = True if known(to) or meta.get('arrival_timezone') else None
    return dep, arr


def linked_place_is_origin(title: str, location: str, place_name: str | None) -> bool:
    """The app's rmpLinkedPlaceIsOrigin (P7 R1, Sol 3): the linked venue names the departure's airport code (and not the
    arrival's), or a distinctive word of its name is on the departure side only. Such a venue says nothing about the arrival."""
    name = (place_name or '').strip()
    if not name:
        return False
    codes = lambda t: [x for x in re.findall(r'\b([A-Z]{3})\b', t) if x in AIRPORT_ZONE]
    # Each field on its own (P7 R2, Sol 3): a field with an arrow, "to" or an arrival clause gives its two sides; a field
    # with none belongs to the side whose airport it names (the departure's when it repeats the origin), else to neither.
    fields = [title or '', location or '']

    def split(f: str):
        m = ARROW_SPLIT.search(f) or WORD_SPLIT.search(f)
        if m:
            return (m.group(1), m.group(2))
        c = _ARRIVAL_CLAUSE.search(f)
        return (f[:c.start()], f[c.start():]) if c else None
    splits = [split(f) for f in fields]
    if not any(splits):
        dep, arr = ' '.join(fields), ''
    else:
        dep = ' '.join(x[0] if x else '' for x in splits)
        arr = ' '.join(x[1] if x else '' for x in splits)
        for f, x in zip(fields, splits):
            if x:
                continue
            fc = codes(f)
            on_dep, on_arr = any(c in codes(dep) for c in fc), any(c in codes(arr) for c in fc)
            if on_dep and not on_arr:
                dep += ' ' + f
            elif on_arr and not on_dep:
                arr += ' ' + f
    dep_c, arr_c, name_c = codes(dep), codes(arr), codes(name)
    if name_c:
        return any(x in dep_c for x in name_c) and not any(x in arr_c for x in name_c)
    words = [w.lower() for w in re.split(r'[^A-Za-z]+', name) if len(w) >= 5]
    has = lambda t, w: re.search(rf'\b{w}', t, re.I) is not None
    return any(has(dep, w) for w in words) and not any(has(arr, w) for w in words)


def leg_order_problems(r: dict) -> list[str]:
    """P8 R1 (Opus 2): a multi-leg Flight whose legs are out of time order by their civil dates and airport zones: a leg that
    departs before the previous one lands, or lands before it departs. Only ends with a civil date of their own (dep_date /
    arr_date, as the app saves them) are judged."""
    import datetime as _dt
    from zoneinfo import ZoneInfo
    try:
        meta = r.get('metadata') or {}
        for _ in range(2):
            if isinstance(meta, str):
                meta = json.loads(meta or '{}')
        legs = meta.get('legs') if isinstance(meta, dict) else None
    except Exception:
        return []
    if str(r.get('type') or '').lower() != 'flight' or not isinstance(legs, list) or len(legs) < 2:
        return []

    def at(date, time, code):
        z = AIRPORT_ZONE.get(str(code or '').upper())
        if not (date and time and z and re.fullmatch(r'\d{4}-\d{2}-\d{2}', str(date)) and re.match(r'\d{2}:\d{2}', str(time))):
            return None
        return _dt.datetime.fromisoformat(f"{date}T{str(time)[:5]}").replace(tzinfo=ZoneInfo(z))
    out = []
    for i, leg in enumerate(legs):
        dep, arr = at(leg.get('dep_date'), leg.get('dep_time'), leg.get('from')), at(leg.get('arr_date'), leg.get('arr_time'), leg.get('to'))
        if dep and arr and arr < dep:
            out.append(f"leg {i + 1} lands before it departs ({leg.get('from')} {leg.get('dep_date')} {leg.get('dep_time')} → {leg.get('to')} {leg.get('arr_date')} {leg.get('arr_time')}): fix its arrival day")
        if i and dep:
            prev = legs[i - 1]
            parr = at(prev.get('arr_date'), prev.get('arr_time'), prev.get('to'))
            if parr and dep < parr:
                out.append(f"leg {i + 1} departs before leg {i} lands ({leg.get('from')} {leg.get('dep_date')} {leg.get('dep_time')}): fix the connection's departure day")
    return out


def duplicate_track_venues(b: dict) -> list[str]:
    """P9 R3 (Opus 5): a leftover workaround venue (an imported "… track" place no day uses) that still carries a line at the
    pin of a stage that now has its own: the map draws both. Name it so the chief can delete it."""
    pl = [p for p in b.get('places', []) if p.get('lat') is not None and p.get('lng') is not None]
    used = {a.get('place_id') for d in b.get('days', []) for a in d.get('assignments', [])}
    at = lambda p, q: abs(float(p['lat']) - float(q['lat'])) < 1e-7 and abs(float(p['lng']) - float(q['lng'])) < 1e-7
    out = []
    for p in pl:
        if not (p.get('route_geometry') and p['id'] in used):
            continue
        for q in pl:
            if q['id'] != p['id'] and q['id'] not in used and q.get('route_geometry') and at(p, q):
                out.append(f"'{q['name']}' (#{q['id']}) is used by no day and duplicates the line of '{p['name']}' (#{p['id']}), which has its own: delete #{q['id']} (the map draws both)")
    return out


def fixed_leg_ids(r: dict, id_of: dict) -> dict | None:
    """P9 R4 (Opus 6): the booking's metadata with each leg end's filing id set by the 04:00 rule from its civil date and
    clock (what leg_filing_problems checks), or None when nothing changes. `check --fix` writes it: an agent's or API's
    flight saved with dates and no ids could not be repaired by an unchanged Update, which keeps the stored schedule."""
    meta = r.get('metadata') or {}
    try:
        for _ in range(2):
            if isinstance(meta, str):
                meta = json.loads(meta or '{}')
    except ValueError:
        return None
    legs = meta.get('legs') if isinstance(meta, dict) else None
    if str(r.get('type') or '').lower() != 'flight' or not isinstance(legs, list) or len(legs) < 2:
        return None
    changed, out = False, []
    for leg in legs:
        leg = dict(leg)
        for side in ('dep', 'arr'):
            date, time = str(leg.get(f'{side}_date') or ''), str(leg.get(f'{side}_time') or '')
            if re.fullmatch(r'\d{4}-\d{2}-\d{2}', date) and re.match(r'\d{2}:\d{2}', time):
                want = rally_day_of(f"{date}T{time[:5]}", id_of)
                if leg.get(f'{side}_day_id') != want:
                    leg[f'{side}_day_id'] = want
                    changed = True
        out.append(leg)
    return {**meta, 'legs': out} if changed else None


def rental_order_problem(r: dict, zones: dict | None = None) -> str | None:
    """P9 R2 (Sol 3, Opus 1): a Rental car returned before its pickup, by instants: each clock in its endpoint's zone when
    both are known (the app's rmpRentalOrderProblem); otherwise by the wall clocks, flagged only past the widest gap the
    zones could explain (3 h), so a 10:59 PT pickup and an 11:45 MT return need the zones to be caught."""
    import datetime as _dt
    from zoneinfo import ZoneInfo
    if str(r.get('type') or '').lower() != 'car':
        return None
    st, en = str(r.get('reservation_time') or ''), str(r.get('reservation_end_time') or '')
    pat = r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}'
    if not (re.match(pat, st) and re.match(pat, en)):
        return None
    eps = r.get('endpoints') or []
    zf = next((e.get('timezone') for e in eps if e.get('role') == 'from' and e.get('timezone')), None)
    zt = next((e.get('timezone') for e in eps if e.get('role') == 'to' and e.get('timezone')), None)
    # Coordinate-only ends (as the editors save them): the zones the calendar export resolved (booking_end_zones).
    zf = zf or (zones or {}).get((r.get('id'), 'pickup'))
    zt = zt or (zones or {}).get((r.get('id'), 'dropoff'))
    a, b = _dt.datetime.fromisoformat(st[:16]), _dt.datetime.fromisoformat(en[:16])
    try:
        if zf or zt:
            a, b = a.replace(tzinfo=ZoneInfo(zf or zt)), b.replace(tzinfo=ZoneInfo(zt or zf))
            bad = b < a
        else:
            bad = (b - a) < _dt.timedelta(hours=-3)
    except Exception:
        return None
    if not bad:
        return None
    # With the zones, each clock in its own and the return in the pickup's (P9 R4, Opus 7): "10:59 PST → 11:45 MST (= 10:45 PST)".
    if a.tzinfo is not None:
        when = f"{st[:10]} {a.strftime('%H:%M %Z')} → {en[:10]} {b.strftime('%H:%M %Z')} (= {b.astimezone(a.tzinfo).strftime('%H:%M %Z')})"
    else:
        when = f"{st[:16]} → {en[:16]}"
    return f"returned before its pickup ({when}): fix the return day (a return after midnight is on the next day)"


def leg_filing_problems(r: dict, id_of: dict, trip: int | str = 'TRIP') -> list[str]:
    """P9 R1 (Sol 3, Neon 2): a multi-leg Flight's legs filed off the 04:00 rule the server files the booking's ends by: each
    leg end with a civil date and clock (dep_date/dep_time, arr_date/arr_time) belongs on its rally day (rally_day_of),
    and an end the plan has no day for (Tuesday 09:00 after the last day) on none. The last leg's arrival therefore
    agrees with the booking's end_day_id once the server has filed it."""
    try:
        meta = r.get('metadata') or {}
        for _ in range(2):
            if isinstance(meta, str):
                meta = json.loads(meta or '{}')
        legs = meta.get('legs') if isinstance(meta, dict) else None
    except Exception:
        return []
    if str(r.get('type') or '').lower() != 'flight' or not isinstance(legs, list) or len(legs) < 2:
        return []
    out = []
    for i, leg in enumerate(legs):
        for side, word in (('dep', 'departure'), ('arr', 'arrival')):
            date, time = str(leg.get(f'{side}_date') or ''), str(leg.get(f'{side}_time') or '')
            if not (re.fullmatch(r'\d{4}-\d{2}-\d{2}', date) and re.match(r'\d{2}:\d{2}', time)):
                continue
            want, have = rally_day_of(f"{date}T{time[:5]}", id_of), leg.get(f'{side}_day_id')
            if have != want:
                out.append(f"leg {i + 1} {word} {date} {time[:5]} is filed on day {have}, the 04:00 rule says {want if want is not None else 'no day'}: rmp check {trip} --fix writes it")
    return out


def is_transport_text(match: re.Pattern, text: str) -> bool:
    """Whether an Other booking's text reads as a flight, train, bus or ferry: fill-rules transport_match (a word, or an
    airline code and number) or a pair of known airports."""
    return bool(match.search(text)) or airport_pair(text)


_CLOCK_ZONE = re.compile(r'\b(\d{1,2}):(\d{2})\s*\(?\b(AKST|AKDT|AKT|EST|EDT|ET|CST|CDT|CT|MST|MDT|MT|PST|PDT|PT)\b\)?')
_ZONE_OF = {'E': 'America/New_York', 'C': 'America/Chicago', 'M': 'America/Denver', 'P': 'America/Los_Angeles', 'A': 'America/Anchorage'}
# Zone names in any case; abbreviations only in capitals, as rally.ts ("est." and "Mt" are not zones; P6 R2, Neon 1).
_ANY_ZONE = re.compile(r'\((?:[^()]*,\s*)?(?i:eastern|central|mountain|pacific|alaska)\)|\b(?i:eastern|central|mountain|pacific|alaska) time\b|\b(?:E|C|M|P|AK)[SD]?T\b|\b(?:America|Europe|Pacific|Asia|Australia|Africa|Atlantic)/[A-Za-z_]+')


def clock_conflict(text: str, date: str | None, minutes: int | None) -> str | None:
    """A row whose text gives one moment in several zones ("20:30 ET / 18:30 MT / 17:30 PT") but whose own time is none
    of those clocks: "timed 21:30, written 20:30 ET / 18:30 MT / 17:30 PT", else None (shared rally.ts rmpClockConflict)."""
    if not date or minutes is None:
        return None
    pairs = _CLOCK_ZONE.findall(text or '')
    if len(pairs) < 2 or len(_ANY_ZONE.findall(text or '')) != len(pairs):
        return None
    import zoneinfo
    insts = set()
    for h, m, z in pairs:
        try:
            tz = zoneinfo.ZoneInfo(_ZONE_OF[z[0]])
        except (KeyError, zoneinfo.ZoneInfoNotFoundError):
            return None
        off = tz.utcoffset(datetime.datetime(*[int(x) for x in date.split('-')], 12)) or datetime.timedelta()
        insts.add((int(h) * 60 + int(m) - int(off.total_seconds() // 60)) % 1440)
    if len(insts) != 1:
        return None
    norm = minutes % 1440
    if any(int(h) * 60 + int(m) == norm for h, m, _ in pairs):
        return None
    return f"timed {norm // 60:02d}:{norm % 60:02d}, written {' / '.join(f'{int(h):02d}:{m} {z}' for h, m, z in pairs)}"


# P7 R2 (Sol 6): a ⚙ meal for someone with no stay that night, though a row that day names them, says so on the row.
PRESENCE_FLAG = ' ⚠ {name}: no stay booked that night, check the row that names them'
_PRESENCE_FLAG_RE = re.compile(r' ⚠ [^⚠]*: no stay booked that night, check the row that names them$')


def memory_line(date: str | None, t: str, text: str, ids) -> str:
    bare = text[len(AUTO) + 1:] if text.startswith(AUTO) else text
    # The presence flag is not part of the row's identity: a meal the chief deleted stays dismissed, flagged or not.
    bare = _PRESENCE_FLAG_RE.sub('', bare)
    # Stripped as memory_lines strips what it reads: a row for nobody ended in "| " and never matched (Panel FT3 R10, Opus R10-3).
    return f"{date} {t} {bare} | {','.join(str(i) for i in sorted(ids))}".strip()


def memory_parts(line: str) -> tuple[str, str, str]:
    """(date, time, row text) of a memory line."""
    return line[:10], line[11:16], re.sub(r'\s*\|[\d,\s]*$', '', line[17:]).strip()


def memory_text(lines, report: tuple[str, list[str]] | None = None) -> str:
    order = lambda ln: (ln[:10], rally(mins(ln[11:16])) or 0, ln[17:])
    text = MEMORY_HEAD + '\n\n' + '\n'.join(sorted(lines, key=order)) + '\n'
    if report:
        text += f"\n{TIGHT_HEAD} · since {report[0]}\n" + ''.join(f'- {ln}\n' for ln in report[1])
    return text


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
    ppl = rules.get('people', {})
    remote_re = re.compile(ppl.get('remote_match', r'$^'), re.I)

    def rows(d):
        out = []
        for a in d.get('assignments', []):
            p = a.get('place') or places.get(a['place_id']) or {}
            out.append({'t': mins(a.get('assignment_time') or p.get('place_time')), 'end': mins(a.get('assignment_end_time')),
                        'text': a.get('notes') or '', 'place': p, 'kind': 'stop', 'id': a.get('id'),
                        # A stop places its people even if its text mentions a call ("call ahead for ice"): only a
                        # place-less row can be a call (Panel FT3 R10, Opus R10-4).
                        'route_excluded': bool(a.get('route_excluded')), 'remote': False,
                        'who': {x['user_id'] for x in a.get('participants') or []}})
        for n in d.get('notes_items', []):
            if str(n.get('text', '')).startswith(AUTO):
                continue  # our own earlier rows: replaced below, never used as input
            out.append({'t': mins(n.get('time')), 'text': n.get('text') or '', 'place': None, 'kind': 'note', 'who': note_people(n),
                        'remote': bool(remote_re.search(n.get('text') or ''))})
        return sorted([r for r in out if r['t'] is not None], key=lambda r: rally(r['t']))

    def has(rs, pattern):
        return any(re.search(pattern, r['text'], re.I) for r in rs)

    wake_at: dict[int, int] = {}
    failures: list[str] = []
    tight: list[str] = []  # legs the plan doesn't leave time to drive
    checks: list[str] = []  # things fill did as the rows say, which the chief should look at
    presence: dict = {}  # day id → {person id: name} with no stay that night though a row that day names them (Sol 6)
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
        w = written_offset_for(r.get('text') or r.get('notes'), t, 'start')
        if len(valid) > 1:
            return w if w is not None and w in valid else max(valid)
        return valid[0] if valid else zone_offset(zone, date, t)

    def end_utc(x, date):
        """A stop's end as real minutes (UTC-based, like row_offset), or None: its clock's first instant after the start,
        with the end's written abbreviation when the row writes two ("01:50 CDT to 01:35 CST"), as the feed exports
        it (Panel FT3 R9, Sol: the service ended at 07:35Z, not at 01:50)."""
        zx = zones.get(x.get('id'))
        if x.get('end') is None or not zx:
            return None
        s = rally(x['t']) - row_offset(x, zx, date, rally(x['t']))
        written = written_offset_for(x.get('text') or x.get('notes'), rally(x['end']), 'end')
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
    # ── People, nights and wake-ups (field test 5, B3 and B6) ──
    wake_re = re.compile(rules['wake']['match'], re.I)
    bed_re = re.compile(rules['bed']['match'], re.I)
    depart_any = re.compile(rules['drive_legs'].get('skip_after_match', r'$^'), re.I)
    arrival_re = re.compile(ppl.get('arrival_match', r'$^'), re.I)
    night_gap = rules['wake'].get('night_gap_minutes', 240)
    day_idx = {d['id']: i for i, d in enumerate(days)}
    day_rows = {d['id']: rows(d) for d in days}

    def team_of(rs_):
        # The people a day's rows place somewhere: a call or a row "by phone" doesn't (field test 5, B6).
        return set().union(*(r['who'] for r in rs_ if not r.get('remote'))) if rs_ else set()
    team_day = {did: team_of(rs_) for did, rs_ in day_rows.items()}
    # A day with a row for nobody in particular (an everyone row) has no fixed team: its wake-up and bed stay everyone's
    # (Panel FT3 R7, Opus R7-4). On other days they name their people (P5 R1, Opus F5; Neon 3b, Sol 4).
    everyone_day = {did: any(not r['who'] and not r.get('remote') for r in rs_) for did, rs_ in day_rows.items()}
    bf_by_all = rally(mins(ppl.get('breakfast_by')) or 720)
    later_people: dict[int, set] = {}  # people with rows on a later day
    _seen: set = set()
    for d in reversed(days):
        later_people[d['id']] = set(_seen)
        _seen |= team_day[d['id']]

    # Where each person starts the trip (their first stop): back there on a later day, they are home.
    home_of: dict[int, tuple[int, dict]] = {}
    for i_, d in enumerate(days):
        for r in day_rows[d['id']]:
            if r['kind'] == 'stop' and not r.get('remote'):
                for person in r['who']:
                    home_of.setdefault(person, (i_, r['place']))

    def early_starts(rs_):
        """{person: rally minute} of an after-midnight row (still the evening's plan day) that a person reaches after
        night_gap minutes without rows of theirs: they sleep first and leave early ("Leave for PDX 03:15"). A stop, or a
        departure row; never a wake or bed row."""
        out: dict[int, int] = {}
        team_ = team_of(rs_)
        for k, r in enumerate(rs_):
            t = rally(r['t'])
            if t < 1440 or r.get('remote') or wake_re.search(r['text']) or bed_re.search(r['text']):
                continue
            if r['kind'] != 'stop' and not depart_any.search(r['text']):
                continue
            for person in sorted(r['who'] or (team_ if depart_any.search(r['text']) else set())):
                if person in out:
                    continue
                before = [max(rally(q['t']), rally(q['end']) if q.get('end') is not None and rally(q['end']) >= rally(q['t']) else 0)
                          for q in rs_[:k] if person in q['who'] and not q.get('remote')
                          and not wake_re.search(q['text']) and not bed_re.search(q['text'])]
                if not before or t - max(before) >= night_gap:
                    out[person] = t
        return out
    early_at = {did: early_starts(rs_) for did, rs_ in day_rows.items()}
    early_wake_rows = {did: [r for r in rs_ if rally(r['t']) >= 1440 and wake_re.search(r['text'])] for did, rs_ in day_rows.items()}

    def up_early(did) -> set:
        """People already up when day did's morning starts: an early start, or a written wake-up after midnight, the day before."""
        i_ = day_idx[did]
        if i_ == 0:
            return set()
        pd = days[i_ - 1]['id']
        out = set(early_at[pd])
        for r in early_wake_rows[pd]:
            out |= r['who'] or team_day[pd]
        return out

    # Each day's wake-up in rally minutes; under CUTOFF it is before 04:00 that morning, which the 04:00 rule files on
    # the plan day before (field test 5, B3: a 03:00 wake-up on Monday's day reads as Tuesday 03:00).
    for i, d in enumerate(days):
        rs = day_rows[d['id']]
        if not rs:
            continue
        morning = [r for r in rs if rally(r['t']) < 1440 and wake_re.search(r['text'])]
        if morning:
            wake_at[d['id']] = rally(morning[0]['t'])
            continue
        up = up_early(d['id'])
        # The first row of someone who still needs waking: the flyers who left at 03:15 are up already.
        cand = [r for r in rs if r['t'] >= CUTOFF and (not r['who'] or not r['who'] <= up)]
        first = cand[0] if cand else next((r for r in rs if r['t'] >= CUTOFF), rs[0])
        w = max(0, first['t'] - rules['wake']['minutes_before_first'])
        tgt = d['id']
        if w < CUTOFF <= first['t']:
            if i > 0:
                tgt = days[i - 1]['id']
            else:
                w = CUTOFF  # the trip's first morning: not on a day before the plan
        wake_at[d['id']] = w
        if not cand and up:
            continue  # everyone on that day's rows is up already
        if i == 0 and first['t'] >= rules['wake'].get('first_day_after', 720):
            continue  # the trip starts in the afternoon (packing at the shop at 16:30): nobody needs waking (P5 R1, Sol)
        text = rules['wake']['text']
        plan[tgt].append((w % 1440, text))
        left = team_day[d['id']] - up
        if left and not everyone_day[d['id']]:
            # The wake-up names its people, as meals do (P5 R1, Opus F5): the day's team that still needs waking and is
            # there in the morning; someone whose first row is in the afternoon (Crew 3 at Friday's 16:00 walk-around)
            # isn't woken by the flyers' 04:00 wake-up.
            by_ = max(bf_by_all, rally(first['t']))
            morning_ = {p for p in left if min((rally(r['t']) for r in rs if p in r['who'] and not r.get('remote')), default=0) <= by_}
            who_of[(tgt, text, hhmm(w % 1440))] = morning_ or left
        elif up & team_day[d['id']] and left:
            who_of[(tgt, text, hhmm(w % 1440))] = left
        else:
            sets_ = {frozenset(r['who']) for r in rs}
            # Every row that day is for the same group (a row with nobody named is everyone's): wake is theirs
            # (Panel FT3 R6, Sol; R7, Opus R7-4).
            if len(sets_) == 1 and next(iter(sets_)):
                who_of[(tgt, text) if tgt == d['id'] else (tgt, text, hhmm(w % 1440))] = set(next(iter(sets_)))
    # An early start's wake-up, on the same plan day before it, unless the plan already wakes them (field test 5, B3).
    for d in days:
        groups_: dict[int, set] = {}
        for person, t_ in early_at[d['id']].items():
            groups_.setdefault(t_, set()).add(person)
        for t_, people_ in sorted(groups_.items()):
            woke = set()
            for r in early_wake_rows[d['id']]:
                if rally(r['t']) <= t_:
                    woke |= r['who'] or team_day[d['id']]
            people_ = people_ - woke
            if not people_:
                continue
            w = (t_ - rules['wake']['minutes_before_first']) % 1440
            plan[d['id']].append((w, rules['wake']['text']))
            key_ = (d['id'], rules['wake']['text'], hhmm(w))
            who_of[key_] = who_of.get(key_, set()) | people_
    # Who slept at one of the plan's stays the night before a day (they get breakfast there even if they "arrive").
    lodged_before: dict[int, set] = {d['id']: set() for d in days}
    stay_pts: dict[int, list] = {}  # each person's hotels (lat, lng), for the no-room-tonight check
    for acc_ in b.get('accommodations', []):
        trav = set()
        for r_ in b.get('reservations', []):
            try:
                if r_.get('accommodation_id') not in (None, '') and int(float(r_['accommodation_id'])) == acc_.get('id'):
                    trav |= {t_['user_id'] for t_ in r_.get('travelers') or []}
            except (TypeError, ValueError):
                pass
        s_, e_ = day_idx.get(acc_.get('start_day_id')), day_idx.get(acc_.get('end_day_id'))
        if s_ is not None and e_ is not None:
            for j in range(s_ + 1, e_ + 1):
                lodged_before[days[j]['id']] |= trav
        la_, ln_ = acc_.get('place_lat'), acc_.get('place_lng')
        if la_ is not None and ln_ is not None:
            for t_ in trav:
                stay_pts.setdefault(t_, []).append((float(la_), float(ln_)))

    # A place-less row alone doesn't put someone there for a meal or bed (P5 R2, Sol 4: "Saturday brief at the hotel"
    # on Friday evening named Crew 3, whose room starts Saturday, and gave him a Friday dinner and a 22:15 bed). On a day
    # with venue rows, a person is there if a venue row names them, or one of the plan's stays has them that night. A day
    # with no venue row at all keeps its place-less rows' people (nothing else says where anyone is). Calls ("by phone")
    # place nobody either way; rows naming nobody are everyone's, as before.
    venue_team = {did: set().union(*(r['who'] for r in rs_ if r['kind'] == 'stop')) for did, rs_ in day_rows.items()}
    has_venue = {did: any(r['kind'] == 'stop' for r in rs_) for did, rs_ in day_rows.items()}

    def placed(did, before: bool, after: bool) -> set:
        """The people of day did's team its rows place: before / after say which night's stay counts (the night before
        the day, for breakfast; the night after, for dinner and bed)."""
        if not has_venue[did]:
            return set(team_day[did])
        i_ = day_idx[did]
        stays = (lodged_before[did] if before else set()) | \
                (lodged_before[days[i_ + 1]['id']] if after and i_ + 1 < len(days) else set())
        return team_day[did] & (venue_team[did] | stays)

    # Flights, trains, buses and ferries on a day: (start, end, people; empty = everyone), in its rally minutes. A booking
    # of such a type, an Other booking that reads as one ("DL 4150 MQT 06:00 → MSP 06:25"; the flight type stays
    # hidden), or a row naming a flight and its time ("At MQT for DL 4150 06:00") (field test 5, B4).
    _dl = rules['drive_legs']
    t_types = {x.lower() for x in _dl.get('transport_types', [])}
    t_match = re.compile(_dl.get('transport_match', r'$^'))
    f_row = re.compile(_dl.get('flight_row_match', r'$^'))

    def transport_of(d, rs) -> list[tuple[int, int, set]]:
        transport: list[tuple[int, int, set]] = []
        for bk in b.get('reservations', []):
            typ = str(bk.get('type') or '').lower()
            if typ in t_types or (typ == 'other' and is_transport_text(t_match, f"{bk.get('title') or ''}\n{bk.get('location') or ''}")):
                iv = booking_span_on(bk, d.get('date'))
                if iv:
                    transport.append((iv[0], iv[1], {x['user_id'] for x in bk.get('travelers') or []}))
        for r in rs:
            m_ = f_row.search(r['text'])
            tf = next((g for g in m_.groups() if g and re.fullmatch(r'\d{1,2}:\d{2}', g)), None) if m_ else None
            if tf and mins(tf) is not None:
                # The named time nearest the row: "6:00 flight" on the 03:15 row is the next morning's 06:00.
                tr = min((rally(mins(tf)) + k for k in (-1440, 0, 1440)), key=lambda v: abs(v - rally(r['t'])))
                transport.append((tr, tr, set(r['who'])))
        return transport

    def marks_towing(marks, t: int, who: set) -> bool:
        state = False
        for at, on, mw in marks:
            if at <= t and (not mw or not who or mw & who):
                state = on
        return state

    comp_text = re.compile(_dl.get('skip_text', r'$^'), re.I)
    comp_cats = {c.lower() for c in _dl.get('skip_categories', [])}

    def competitive(r) -> bool:
        cat = str(r['place'].get('category_name') or (r['place'].get('category') or {}).get('name') or '').lower()
        return cat in comp_cats or bool(comp_text.search(r['text']))
    day_marks: dict[int, list] = {}  # each day's tow marks, for the night legs below

    for d in days:
        rs = day_rows[d['id']]
        if not rs:
            continue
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
        W = wake_at[d['id']]  # rally minutes; under CUTOFF: before 04:00 that morning
        team = team_day[d['id']]
        up = up_early(d['id'])
        # Where each person is that day: their first and last rows that place them (not a call; field test 5, B6).
        pres: dict[int, tuple[int, int]] = {}
        for r in rs:
            if r.get('remote'):
                continue
            for person in r['who']:
                f_, l_ = pres.get(person, (None, None))
                t_ = rally(r['t'])
                pres[person] = (t_ if f_ is None else min(f_, t_), t_ if l_ is None else max(l_, t_))
        bf_by = rally(mins(ppl.get('breakfast_by')) or 720)

        def meal_people(meal, base):
            """The people of base this meal is for (field test 5, B6): there by then, not home yet; breakfast not for
            people already up from an early start, nor for people who arrive from elsewhere for their first row."""
            out = set()
            # Breakfast: a stay the night before counts; dinner (from 15:00): the night after; lunch: either.
            if not meal.get('time'):
                there = placed(d['id'], True, False)
            elif rally(mins(meal['time'])) >= 15 * 60:
                there = placed(d['id'], False, True)
            else:
                there = placed(d['id'], True, True)
            for person in base:
                if person not in pres or person not in there:
                    continue
                f_, l_ = pres[person]
                if meal.get('time'):
                    t_, w_ = rally(mins(meal['time'])), meal.get('window_minutes', 60)
                    if f_ > t_ + w_:
                        continue  # not with the team yet (Marcus's first row is at 16:30: no lunch)
                    if person not in later_people[d['id']] and l_ < t_ and person in home_of and home_of[person][0] < day_idx[d['id']]:
                        last_stop = next((r for r in reversed(rs) if r['kind'] == 'stop' and person in r['who'] and not r.get('remote')), None)
                        km_home = km_between(last_stop['place'], home_of[person][1]) if last_stop else None
                        if km_home is not None and km_home <= 1:
                            continue  # their last day, back where they started the trip, before this meal: home
                else:
                    if person in up or f_ > bf_by:
                        continue
                    firsts = [r for r in rs if person in r['who'] and not r.get('remote') and rally(r['t']) == f_]
                    if any(arrival_re.search(r['text']) for r in firsts) and person not in lodged_before[d['id']]:
                        continue  # they come from home and eat there ("Crew 3 arrives from Vancouver WA")
                out.add(person)
            return out

        def dep_for(need):
            """When these people first leave that morning: a departure row, a stop elsewhere, or the start of a drive
            to a stop far away (the tow crew's 07:00 "Tow home" row; field test 5, B6)."""
            rel = [r for r in rs if not r['who'] or not need or r['who'] & need]
            cands = [x for x in [first_leave(rel, W, depart_re)] if x is not None]
            cands += [s0 for s0, e0, w_ in drives if s0 >= W and (not w_ or not need or w_ & need)]
            return min(cands) if cands else None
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
            # Every ⚙ meal names its people: the ones there and not fed by a row of their own. Nobody: no meal
            # (field test 5, B6: Monday's dinner had no people). A day with nobody named keeps one for everyone.
            need = meal_people(meal, meal_who if meal_rows else team) if team else set()
            if team and not need:
                continue
            who_arg = need if (meal_rows or need != team) else None
            # "On the road" only when everyone it is for is on that drive. When the drivers drive while the crew are
            # at the cabins, the crew's meal is an ordinary one (field test 3, B4).
            need_drives = [(s0, e0) for s0, e0, who in drives if not who or not need or who >= need]
            first_dep = dep_for(need) if not meal.get('time') else None

            def add_meal(at_, text_):
                plan[d['id']].append((at_, text_))
                if need:
                    who_of[(d['id'], text_)] = need
            at = mins(meal['time']) if meal.get('time') else max(CUTOFF, W + meal.get('after_wake', 30))
            if at is not None and not meal.get('time') and first_dep is not None and rally(at) > first_dep - 45:
                # Breakfast after the wake-up but before these people's first departure, never after it.
                bt = max(W, CUTOFF, first_dep - 30)
                if bt <= first_dep:
                    add_meal(bt % 1440, meal['text'])
                continue
            # Not "on the road" while anyone on that drive is between two of their time-card rows (Panel FT3 R6, Sol).
            on_card_now = at is not None and any(s0 <= rally(at) <= e0 for s0, e0, w in busy if w and len(w) == 1 and next(iter(w)) in team
                                                 and (s0, e0, w) in comp_spans)
            if at is not None and not on_card_now and any(s0 < rally(at) < e0 for s0, e0 in need_drives):
                add_meal(at, meal.get('on_road_text', meal['text'] + ' on the road'))
                continue
            if at is not None:
                # A meal moves to the nearest free slot in its window, or is left out: a rally day's rows (parc,
                # service, a tow, a booked flight) are the plan, and a meal on top of one is noise.
                w, step = meal.get('window_minutes', 60), gap['step']
                tries = sorted({rally(at) + k for k in range(-w, w + 1, step)}, key=lambda t: abs(t - rally(at)))
                # Breakfast may come before the day's first row, from the wake-up on (Panel FT2 R3, Opus N4).
                lo = min(span[0], max(W, CUTOFF)) if not meal.get('time') else span[0]
                # Lunch and dinner happen after the day's last row too (an arrival at 16:00 still needs dinner;
                # field test 4, B5: four travel days had none), until the evening.
                # Not on the trip's last day: home by then, the plan ends with the arrival.
                last_day = d['id'] == days[-1]['id']
                hi = max(span[1], rally(at) + w) if meal.get('time') and not last_day else span[1]
                slot = next((t for t in tries if lo <= t <= hi and free(t, who_arg)
                             and not any(s0 < t < e0 for s0, e0 in need_drives)), None)
                if slot is None:
                    # No time suits everyone who still needs it: each person eats when they are free, one row per
                    # time with its people (Panel FT3 R3, Astra: the free half of a split crew got no dinner).
                    by_slot: dict[int, set] = {}
                    for person in sorted(need) if len(need) > 1 else []:
                        ps = next((t for t in tries if lo <= t <= hi and free(t, {person})
                                   and not any(s0 < t < e0 for s0, e0 in need_drives)), None)
                        if ps is not None:
                            by_slot.setdefault(ps, set()).add(person)
                    for ps, people in sorted(by_slot.items()):
                        plan[d['id']].append((ps % 1440, meal['text']))
                        who_of[(d['id'], meal['text'], hhmm(ps % 1440))] = people
                    continue
                at = slot % 1440
            if (min(span[0], max(W, CUTOFF)) if not meal.get('time') else span[0]) <= rally(at) <= \
                    (max(span[1], rally(mins(meal['time'])) + meal.get('window_minutes', 60)) if meal.get('time') and d['id'] != days[-1]['id'] else span[1]):
                add_meal(at, meal['text'])
        if rules['drive_legs']['enabled']:
            # A stop written as a call doesn't place its people, so it starts or ends no drive (field test 5, B6).
            stops = [r for r in rs if r['kind'] == 'stop' and r['place'].get('lat') is not None and not r.get('remote')]
            transport = transport_of(d, rs)  # flights, trains, buses and ferries that day (field test 5, B4)
            skip_from = re.compile(rules['drive_legs'].get('skip_after_match', r'$^'), re.I)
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
            # People who board a flight (or train, bus, ferry) aren't towing from then on (field test 5, B4: "2724 min
            # towing" for two people flying home). Only for named travelers.
            tow_marks += [(s0, False, pp) for s0, e0, pp in transport if pp]
            tow_marks.sort(key=lambda m: m[0])  # stable: same-minute marks keep their order
            tow_carry = tow_marks
            day_marks[d['id']] = tow_marks

            def towing_at(t: int, who: set) -> bool:
                return marks_towing(tow_marks, t, who)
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
                # The people a flight (train, bus, ferry) takes between the two stops don't drive this leg: no row and no
                # report for them (field test 5, B4: "MQT 05:00 → PDX 10:30: the drive takes 2197 min").
                x0, y0 = rally(x['t']), rally(y['t'])
                # A flight with nobody on it says nothing about named people: it takes only a leg whose rows name nobody
                # (P6 R3, Fable F1; the map's rmpFlightBreaks reads it the same way).
                leg_who = (x.get('who') or set()) | (y.get('who') or set())
                flying = set()
                for s0, e0, pp in transport:
                    if s0 < y0 and (e0 > x0 or s0 >= x0):
                        flying |= pp or (crew if not leg_who else set())
                crew = crew - flying
                if not crew:
                    continue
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
    # ── Night legs across 04:00 (P5 R1, Opus F2) ──
    # The leg loop above stays within one plan day. A person's last stop of a day after midnight (00:00-03:59, "Leave
    # for PDX 03:15" +1) and their first stop of the next plan day ("PDX 04:00") are one drive, worked in real minutes
    # on the day's dated clocks. It is reported like a same-day leg when the plan doesn't leave time for it. No ⚙ row
    # is added for it: a departure in the night is the plan's to write.
    if rules['drive_legs']['enabled']:
        skip_from_n = re.compile(_dl.get('skip_after_match', r'$^'), re.I)
        tow_re_n = re.compile(_dl.get('tow_match', r'$^'), re.I)
        night_stops = lambda rs_: [r for r in rs_ if r['kind'] == 'stop' and r['place'].get('lat') is not None and not r.get('remote')]
        for i, d in enumerate(days[:-1]):
            d2, date = days[i + 1], d.get('date')
            s1, s2 = night_stops(day_rows[d['id']]), night_stops(day_rows[days[i + 1]['id']])
            if not s1 or not s2:
                continue
            nlegs: dict[tuple, tuple] = {}  # one leg per (from, to) stop, with all its people: never reported twice
            for person in sorted(set().union(*(r['who'] for r in s1))):
                x = next((r for r in reversed(s1) if person in r['who']), None)
                if x is None or rally(x['t']) < 1440:
                    continue  # their day ends before midnight: a night's sleep, not a drive
                y = None
                for q in s2:
                    if not q['who'] and competitive(q):
                        break  # an unassigned control first: the time card governs (as same-day legs)
                    if person in q['who']:
                        y = q
                        break
                if y is not None:
                    nlegs.setdefault((id(x), id(y)), (x, y, set()))[2].add(person)
            for x, y, crew in nlegs.values():
                if x['place'].get('id') == y['place'].get('id') or competitive(x) or competitive(y):
                    continue
                x0, y0 = rally(x['t']), rally(y['t']) + 1440  # both in day d's rally minutes
                trans = transport_of(d, day_rows[d['id']]) + [(a + 1440, e + 1440, pp) for a, e, pp in transport_of(d2, day_rows[d2['id']])]
                leg_who = (x.get('who') or set()) | (y.get('who') or set())
                flying = set()
                for a, e, pp in trans:
                    if a < y0 and (e > x0 or a >= x0):
                        flying |= pp or (crew if not leg_who else set())  # F1: see the same-day legs
                crew = crew - flying
                if not crew:
                    continue
                between = [(r, rally(r['t'])) for r in day_rows[d['id']] if rally(r['t']) >= x0] + \
                          [(r, rally(r['t']) + 1440) for r in day_rows[d2['id']] if rally(r['t']) <= rally(y['t']) and r is not y]
                stated = [(r, t_) for r, t_ in between if skip_from_n.search(r['text']) and (not r['who'] or r['who'] & crew)]
                try:
                    leg = drive(x['place'], y['place'])
                except RoutingError as e:
                    failures.append(str(e))
                    continue
                if not leg or leg[0] < _dl['min_minutes'] * 60:
                    continue
                marks = day_marks.get(d['id'], []) + [(a + 1440, on, w_) for a, on, w_ in day_marks.get(d2['id'], []) if a >= 0]
                towing = marks_towing(marks, y0 - 1, crew)
                if towing:
                    # The trailer goes with whoever tows it next: the tow crew's "Tow home" at 07:00 says the flyers who
                    # left at 03:15 in the rental weren't towing ("car on the trailer" named everyone at pack-down).
                    nxt_tow = next((r for r in day_rows[d2['id']] if tow_re_n.search(re.sub(r'\s*\[[^\]]*\]\s*$', '', r['text']))), None)
                    if nxt_tow is not None and nxt_tow['who'] and not (nxt_tow['who'] & crew):
                        towing = False
                factor = _dl.get('tow_factor', 1.0) if towing else 1.0
                minutes = round(leg[0] * factor / 60)
                zx = zones.get(x.get('id')) or zones.get(y.get('id'))
                zy = zones.get(y.get('id')) or zones.get(x.get('id'))
                arr = y0 - row_offset(y, zy, date, y0)
                if stated:
                    dep_row, dep_t = stated[-1]
                    dep = dep_t - row_offset(dep_row, zx, date, dep_t)
                    what = f"{dep_row['text'][:40]!r}"
                else:
                    eu = end_utc(x, date)
                    has_end = x.get('end') is not None and rally(x['end']) >= x0
                    dep_t = rally(x['end']) if has_end else x0
                    dep = eu if eu is not None else dep_t - row_offset(x, zx, date, dep_t)
                    what = f"{x['place'].get('name', '')}{' (end)' if has_end else ''}"
                room = arr - dep
                if minutes > room:
                    when = f"{date} {hhmm(dep_t)} +1" if dep_t < 1440 + CUTOFF else f"{d2.get('date')} {hhmm(dep_t)}"
                    tight.append(f"{when} {what} → {d2.get('date')} {hhmm(y['t'])} {y['place'].get('name', '')}: the drive takes "
                                 f"{minutes} min{' towing' if factor != 1.0 else ''}, the plan leaves {room}")
    for i, d in enumerate(days):
        rs = rows(d)
        if not rs or i + 1 >= len(days):
            continue
        # A bed row covers its people; one with nobody on it covers everyone (as meal rows do).
        bed_rows = [r for r in rs if bed_re.search(r['text'])]
        if any(not r['who'] for r in bed_rows):
            continue
        covered = set().union(*(r['who'] for r in bed_rows)) if bed_rows else set()
        team = team_day[d['id']]
        hours = rules['bed']['hours_before_next_wake'] * 60
        groups = []  # (people, bed in this day's rally minutes, their wake-up in this day's rally minutes, explicit people)
        # People up after midnight on this plan day (an early start, or a written wake-up then): bed before that wake-up
        # (field test 5, B3: "Bed (up at 03:00)" landed at 03:45, after the 03:15 departure).
        ewake: dict[int, int] = {}
        for r in early_wake_rows[d['id']]:
            for person in (r['who'] or team):
                ewake[person] = min(ewake.get(person, 10 ** 6), rally(r['t']))
        for person, t_ in early_at[d['id']].items():
            if person not in ewake or ewake[person] > t_:
                ewake[person] = t_ - rules['wake']['minutes_before_first']
        by_wake: dict[int, set] = {}
        for person, wt in ewake.items():
            if person not in covered:
                by_wake.setdefault(wt, set()).add(person)
        for wt, people_ in sorted(by_wake.items()):
            groups.append((people_, wt - hours, wt, True))
        nxt = days[i + 1]['id']
        if nxt in wake_at:
            # Everyone else: bed before the next day's wake-up, if they are on the next day's rows at all. Only people
            # with a row that day or a stay that night: someone who first appears on a later day isn't put to bed here
            # (P5 R1, Neon 3b, Sol 4).
            # Not someone whose only row that day is place-less, with no stay that night (P5 R2, Sol 4).
            q = ((placed(d['id'], False, True) | lodged_before[nxt]) if team else team) - set(ewake) - covered
            if team_day[nxt]:
                q &= team_day[nxt]
            if q or not team:
                bed = wake_at[nxt] - hours
                # It names them unless the day has an everyone row (Opus R7-4).
                groups.append((q, bed + 1440 if bed < CUTOFF else bed, 1440 + wake_at[nxt], q != team or bool(q) and not everyone_day[d['id']]))
        for people_, bed_r, wake_r, explicit in groups:
            rel = [r for r in rs if (not r['who'] or not people_ or r['who'] & people_) and rally(r['t']) < wake_r]
            last = max((rally(r['t']) for r in rel), default=bed_r - 1)
            # After their ⚙ meals too: not "Bed 19:15" beside "Dinner 19:15" (field test 5 replay).
            for t_, text_ in plan[d['id']]:
                mp = who_of.get((d['id'], text_, hhmm(t_)), who_of.get((d['id'], text_), set()))
                if any(text_.startswith(m['text']) for m in rules['meals']) and rally(t_) < wake_r and (not mp or not people_ or mp & people_):
                    last = max(last, rally(t_))
            text = rules['bed']['text']
            if bed_r <= last:
                bed_r = last + rules['bed']['after_last_minutes']
                # Later than the rule wants: say when they are up, not the rule (field test 4, B5). Not a count of hours:
                # across a clock change the night is an hour longer or shorter (Panel FT3 R1, Astra).
                text = f"Bed (up at {hhmm(wake_r % 1440)})"
            if bed_r >= wake_r:
                continue  # no night left before they are up: no bed row
            # Someone with a room on other nights but none tonight is put to bed because a row that day names them:
            # say so, as it is likely the row (a walk-around naming the local crew member who arrives Saturday) that is
            # wrong (P5 R4, Sol 6, Neon 6, Opus), and leave THEIR bed to the chief: no ⚙ bed by a hotel they have no room
            # at (P6 R1, Sol 7). The others on the row keep theirs.
            # Only someone whose rows that day are by one of their own hotels: at the event with no room that night.
            # The tow crew asleep at home in Boise before an early start is not (their rows are 700 km away).
            flagged: set = set()
            for person in sorted((people_ or team) - lodged_before.get(nxt, set())):
                pts = stay_pts.get(person) or []
                near = any(r_.get('place') and r_['place'].get('lat') is not None and person in (r_['who'] or set())
                           and any((lambda k_: k_ is not None and k_ < 60)(km_between(r_['place'], {'lat': q_[0], 'lng': q_[1]})) for q_ in pts) for r_ in rs)
                if not near:
                    continue
                who_ = next((m.get('display_name') or m.get('name') or m.get('username') for m in b.get('members', []) if m.get('id') == person), person)
                # Name the row(s) that place them, so the chief knows what to change (P5 R5, Sol 5).
                named_ = [f"'{hhmm(r_['t'] % 1440) + ' ' if r_['t'] is not None else ''}{' '.join(str(r_['text']).split())[:40]}'" for r_ in rs if person in (r_['who'] or set())]
                checks.append(f"{d.get('date')} ⚙ {text} for {who_}: no stay booked that night, though they have a room on "
                              f"other nights; {'the row ' + ' and '.join(named_[:3]) + ' names' if named_ else 'a row that day names'} them; no ⚙ bed written for them. If they arrive later, take them off that row and run fill again")
                flagged.add(person)
                presence.setdefault(d['id'], {})[person] = who_
            if flagged:
                people_ = (people_ or set(team)) - flagged
                explicit = True
                if not people_:
                    continue  # everyone on the row is flagged: no bed row at all
            plan[d['id']].append((bed_r % 1440, text))
            if explicit:
                key_ = (d['id'], text, hhmm(bed_r % 1440))
                who_of[key_] = who_of.get(key_, set()) | people_
            else:
                sets_ = {frozenset(r['who']) for r in rs}
                if len(sets_) == 1 and next(iter(sets_)):
                    who_of[(d['id'], text)] = set(next(iter(sets_)))
    if rules['bookings']['enabled']:
        day_by_id = {d['id']: d for d in days}
        co_match = re.compile(rules['bookings'].get('check_out_match', CHECK_OUT_MATCH), re.I)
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

            def theirs(r, acc_who=acc_who):
                # A row for the stay's travelers (or for everyone); a stay without travelers is everyone's.
                return not r['who'] or not acc_who or bool(r['who'] & acc_who)
            co_clock = mins(acc.get('check_out'))
            # A check-out before 04:00 on the end date is the night before's plan day (field test 5, B3).
            co_day = acc['end_day_id']
            if co_clock is not None and co_clock < CUTOFF and day_idx.get(co_day, 0) > 0:
                co_day = days[day_idx[co_day] - 1]['id']
            # A check-in or check-out row covers the stay of its people only: the tow crew's "Wake up and check out"
            # is not the flyers' (field test 5, B6).
            if acc['start_day_id'] in day_by_id and any(re.search(r'check.?in', r['text'], re.I) and theirs(r) for r in rows(day_by_id[acc['start_day_id']])):
                acc = {**acc, 'check_in': None}
            # The crew's own check-out row ("Cabins: keys to the office", "Leave for PDX (key cards in the express box)")
            # counts too (field test 3, F16; P5 R1, Neon 3c).
            if any(co_match.search(r['text']) and theirs(r)
                   for dd in {acc['end_day_id'], co_day} if dd in day_by_id for r in rows(day_by_id[dd])):
                acc = {**acc, 'check_out': None}
            lodge_pt = {'lat': acc.get('place_lat'), 'lng': acc.get('place_lng')}

            def at_lodge(r, acc=acc, lodge_pt=lodge_pt):
                return r['kind'] == 'stop' and (r['place'].get('id') == acc.get('place_id') and acc.get('place_id') is not None
                                                or (km_between(r['place'], lodge_pt) if lodge_pt['lat'] is not None else 99) < 0.3)
            if acc.get('check_in') and acc['start_day_id'] in plan:
                ci = mins(acc['check_in'])
                # Not before the crew gets there: the first row at the lodging that day, if it is later (Opus N5).
                sd = day_by_id.get(acc['start_day_id'])
                there = [r['t'] for r in (rows(sd) if sd else []) if at_lodge(r) and theirs(r)]
                if there and ci is not None and rally(min(there, key=rally)) > rally(ci):
                    ci = min(there, key=rally)
                plan[acc['start_day_id']].append((ci, rules['bookings']['check_in'].format(name=name)))
                # By time too: three rooms at one hotel are three rows with their own people (field test 5).
                key_ = (acc['start_day_id'], rules['bookings']['check_in'].format(name=name), hhmm(ci))
                who_of[key_] = who_of.get(key_, set()) | acc_who
            if acc.get('check_out') and co_day in plan and co_clock is not None:
                ed = co_day
                wt = wake_at.get(ed, CUTOFF)
                co_r = co_clock + 1440 if co_clock < CUTOFF else co_clock  # in the plan day's rally minutes
                mine = [r for r in rows(day_by_id[ed]) if not r.get('remote') and theirs(r)]
                if acc.get('place_id') is None and acc.get('place_lat') is None:
                    # Where the stay is isn't known: out of the room before the day's first departure.
                    lv = first_leave(mine, wt, depart_any)
                    ell = None
                else:
                    # Out of the room before they leave it for good that day (field test 5, B6: Marcus's check-out
                    # at 09:48, two hours after he went to service): at their last row at the stay, else before their
                    # first row elsewhere or their first departure.
                    ell = next((r for r in reversed(mine) if at_lodge(r)), None)
                    since = rally(ell['t']) if ell else wt
                    leaving = [rally(r['t']) for r in mine if rally(r['t']) > since and (
                        depart_any.search(r['text']) or r['kind'] == 'stop' and not at_lodge(r) and (r['who'] or not acc_who))]
                    lv = min(leaving) if leaving else None
                    if ell is not None and (lv is not None or depart_any.search(ell['text'])):
                        # They leave the stay after that row: out of the room by then, 15 minutes before when the row is
                        # the departure itself ("Depart Sudbury towing").
                        lv = rally(ell['t']) + (0 if depart_any.search(ell['text']) else 15)
                if lv is not None and co_r > lv - 15:
                    co_r = max(wt, CUTOFF, lv - 15)
                plan[ed].append((co_r % 1440, rules['bookings']['check_out'].format(name=name)))
                key_ = (ed, rules['bookings']['check_out'].format(name=name), hhmm(co_r % 1440))
                who_of[key_] = who_of.get(key_, set()) | acc_who
    # A departure fill itself worked out ("Leave for Shop" at 07:50) bounds that day's breakfast and check-out too:
    # out of the room and fed before the car leaves (Panel FT2 R2).
    leave_prefix = rules['drive_legs']['text'].split('{')[0]
    co_prefix = rules['bookings']['check_out'].split('{')[0]
    breakfast = next((m['text'] for m in rules['meals'] if not m.get('time')), None)
    def gen_people(did, t, text):
        return who_of.get((did, text, hhmm(t)), who_of.get((did, text), set()))
    for d in days:
        items = plan[d['id']]
        w = max(wake_at.get(d['id'], CUTOFF), CUTOFF)
        leaves = sorted((rally(t), gen_people(d['id'], t, text)) for t, text in items if text.startswith(leave_prefix) and rally(t) >= w)
        if not leaves:
            continue
        for k, (t, text) in enumerate(items):
            if not (text.startswith(co_prefix) or breakfast and text.startswith(breakfast)):
                continue
            # Only a departure of the same people bounds it (the tow crew's leave doesn't move the flyers' breakfast).
            mine_ = gen_people(d['id'], t, text)
            gen = [lt for lt, lp in leaves if not mine_ or not lp or mine_ & lp]
            if not gen:
                continue
            if text.startswith(co_prefix) and rally(t) > gen[0] - 15:
                items[k] = (max(w, gen[0] - 15) % 1440, text)
            elif breakfast and text.startswith(breakfast) and rally(t) > gen[0] - 15:
                items[k] = (max(w, gen[0] - 30) % 1440, breakfast)  # before leaving, not "on the road"
    # The meal assumptions that rest on such a person being there carry the same diagnostic on the row itself (P7 R2,
    # Sol 6: the Friday dinner for someone whose first booked night is Saturday read as settled), with their people and
    # time as they were; the chief resolves the row that names them.
    meal_prefixes = tuple(m['text'] for m in rules['meals'])
    for did, flagged_ in presence.items():
        items = plan.get(did, [])
        for k, (t, text) in enumerate(items):
            mp = gen_people(did, t, text)
            hit = sorted(str(flagged_[p]) for p in flagged_ if p in mp or not mp)
            if not text.startswith(meal_prefixes) or not hit:
                continue
            new = text + PRESENCE_FLAG.format(name=' and '.join(hit))
            items[k] = (t, new)
            for key_ in [(did, text, hhmm(t)), (did, text)]:
                if key_ in who_of:
                    who_of[key_[:1] + (new,) + key_[2:]] = who_of[key_]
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
    # A row fill proposed last time that is no longer on the plan was deleted by the chief: not added again while it
    # is the same row (field test 5, B5). Kept rows, and rows edited out of ⚙, aren't in this count.
    mem_title = rules.get('memory', {}).get('note_title')
    date_of = {d['id']: d.get('date') for d in days}
    mem = memory_note(_notes, mem_title)
    remembered = memory_lines(mem.get('content') if mem else '')
    line_of = {k: memory_line(date_of.get(k[0]), k[1], k[2], people_for(k[0], k[2], k[1])) for k in wanted}
    # P8 R1 (Opus 10): an old ⚙ row and a new proposal on the same day at the same time (its text changed) or with the same
    # text (its time changed) are one row: it is rewritten in place and keeps its id, so a calendar subscriber keeps the
    # event instead of seeing it replaced. Such a row is on the plan, so it is no dismissal either.
    fresh = sorted(wanted - set(old_auto))
    rewrite: dict = {}
    for key, nid in old_auto.items():
        if key in wanted:
            continue
        same = next((k for k in fresh if k[0] == key[0] and (k[1] == key[1] or k[2] == key[2]) and k not in rewrite.values()), None)
        if same is not None:
            rewrite[key] = same
    dismissed = sorted(k for k in fresh if k not in rewrite.values() and line_of[k] in remembered)
    to_add = [k for k in fresh if k not in rewrite.values() and k not in dismissed]
    updated = 0
    gone: list[str] = []  # P9 R5 (Opus 2): each removed ⚙ row is named, not only counted
    for key, nid in old_auto.items():
        if key in wanted:
            kept += 1
            ids = people_for(key[0], key[2], key[1])
            if set(ids) != old_people.get(nid, set()):
                api.call('PUT', f'/trips/{tid}/days/{key[0]}/notes/{nid}', {'rmp_people': ids})
            continue
        if key in rewrite:
            same = rewrite[key]
            api.call('PUT', f'/trips/{tid}/days/{key[0]}/notes/{nid}', {'text': same[2], 'time': same[1], 'rmp_people': people_for(same[0], same[2], same[1])})
            updated += 1
            continue
        api.call('DELETE', f'/trips/{tid}/days/{key[0]}/notes/{nid}')
        removed += 1
        gone.append(f"{date_of.get(key[0])} {key[1]} {key[2][len(AUTO) + 1:] if key[2].startswith(AUTO) else key[2]}")
    for did, nid in dup_auto:
        api.call('DELETE', f'/trips/{tid}/days/{did}/notes/{nid}')
        removed += 1
        gone.append(f"{date_of.get(did)} duplicate ⚙ row #{nid}")
    for did, t, text in to_add:
        ids = people_for(did, text, t)
        api.call('POST', f'/trips/{tid}/days/{did}/notes', {'text': text, 'time': t, **({'rmp_people': ids} if ids else {})})
        added += 1
    if mem_title:
        # The too-tight report for `rmp check`, dated by the run that first reported it: an unchanged report keeps its
        # date, so a re-run that changes nothing writes nothing (P5 R2, Opus N3).
        rep = report_lines(tight, failures, checks)
        old_rep = memory_report(mem.get('content') if mem else None)
        if not old_rep or old_rep[1] != rep:
            old_rep = (datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%d %H:%M UTC'), rep)
        content = memory_text(set(line_of.values()), old_rep)
        if mem is None:
            api.call('POST', f'/trips/{tid}/collab/notes', {'title': mem_title, 'content': content})
        elif str(mem.get('content') or '') != content:
            api.call('PUT', f"/trips/{tid}/collab/notes/{mem['id']}", {'content': content})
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
    for line in checks:
        print(f'  CHECK: {line}', file=sys.stderr)
    if gone:
        print(f"  REMOVED: {len(gone)} ⚙ row(s) no longer on the plan (the plan's people, bookings or rules changed): "
              + '; '.join(gone[:20]) + (' …' if len(gone) > 20 else ''), file=sys.stderr)
    if dismissed:
        print(f"  DISMISSED: {len(dismissed)} ⚙ row(s) the chief deleted were not added again; delete their lines in the "
              f"{mem_title!r} note to bring them back: " + '; '.join(f"{date_of.get(did)} {t} {text[2:]}" for did, t, text in dismissed[:12]), file=sys.stderr)
    print(json.dumps({'trip_id': tid, 'kept': kept, 'updated': updated, 'removed': removed, 'added': added, 'dismissed': len(dismissed), 'side_trips_off_route': side, 'days': len(days), 'routing_failures': len(failures), 'too_tight': tight, 'check': checks}, ensure_ascii=False))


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
    # The crew brief (contacts, car, fuel plan and each row's people) only on request: it carries phone numbers. Without
    # --brief or --no-brief an existing link keeps its setting: re-running share for the URLs must not take the brief
    # away from the crew (P5 R3, Opus R3-2).
    brief = getattr(args, 'brief', None)
    cur = api.call('GET', f"/trips/{t['id']}/share-link", ok404=True) or {}
    cur = cur if isinstance(cur, dict) else {}
    if brief is None:
        brief = bool(cur.get('share_collab'))
    # An existing link keeps every setting the chief chose (a client's "travel and lodging only" link stays that; P5 R4,
    # Opus R4-4); a new link shares the map, bookings and lists, never costs.
    body = {'share_map': True, 'share_bookings': True, 'share_packing': True, 'share_budget': False,
            'share_travel_only': False, 'share_hide_images': False}
    if cur.get('token'):
        body.update({k: bool(cur[k]) for k in body if k in cur})
    body['share_collab'] = bool(brief)
    tok = unwrap(api.call('POST', f"/trips/{t['id']}/share-link", body), 'token')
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
                    r['_bad_start'], r['_bad_end'] = False, True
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
                r['_bad_start'], r['_bad_end'] = r.get('day_id') is not None, bool(r['_clear_end'] or end_off)
                out.append(r)
            continue
        start_bad = r.get('day_id') is not None and r['day_id'] != r['_rally_day'] and date_of.get(r['day_id']) is not None
        # A booking inside the trip that sits on no day (a 01:30 pickup the night after the last day, filed before RMP
        # stopped snapping dates) is filed under its rally day (Panel FT3 R3, Opus R3-2).
        start_bad = start_bad or r.get('day_id') is None
        # Each dated end on its own, a missing link to an in-trip end included (Panel FT3 R4, Sol).
        end_bad = end_off
        if start_bad or end_bad or r['_clear_end']:
            r['_bad_start'], r['_bad_end'] = bool(start_bad), bool(end_bad or r['_clear_end'])
            out.append(r)
    return out


def wrong_day_line(r: dict, b: dict) -> str:
    """`check`'s WRONG DAY line for a misfiled booking, naming the end that is filed wrong and where it belongs (P7 R2,
    Opus 5 / Sol 5: a misfiled return was reported with the pickup's date)."""
    date_of = {d['id']: d.get('date') for d in b.get('days', [])}
    filed = lambda i: date_of.get(i) or 'no day'
    belongs = lambda i: f"rally day {date_of.get(i)}" if i is not None else 'no day of the plan'
    parts = []
    if r.get('_bad_start', True):
        parts.append(f"starts {str(r.get('reservation_time') or '')[:16].replace('T', ' ')} ({belongs(r.get('_rally_day'))}) but is filed under {filed(r.get('day_id'))}")
    if r.get('_bad_end'):
        parts.append(f"{'and ' if parts else ''}ends {str(r.get('reservation_end_time') or '')[:16].replace('T', ' ')} ({belongs(r.get('_rally_end_day'))}) but is filed under {filed(r.get('end_day_id'))}")
    return f"WRONG DAY: booking #{r['id']} {r.get('title')!r} " + ' '.join(parts) + ' (rmp check --fix)'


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


def crew_map_estimates(api: Api, trip_id: int) -> dict:
    """Drives the crew link's map shows as dashed estimates, per day id: legs with no saved road (Panel v1 R2, Opus F1).
    Empty when the trip has no share link or the link has no map."""
    try:
        cur = api.call('GET', f"/trips/{trip_id}/share-link", ok404=True)
        tok = cur.get('token') if isinstance(cur, dict) else None
        if not isinstance(tok, str) or not tok:
            return {}
        shared = api.call('GET', f"/shared/{tok}", ok404=True)
    except SystemExit:
        return {}
    legs = shared.get('rmp_roads') if isinstance(shared, dict) else None
    # The whole answer has the expected shape, or nothing is reported: never a partial count (Panel v1 R3).
    if not isinstance(legs, list) or not all(
            isinstance(l, dict) and isinstance(l.get('routed'), bool) and isinstance(l.get('day'), int) and not isinstance(l.get('day'), bool)
            and isinstance(l.get('path'), list) for l in legs):
        return {}
    out: dict = {}
    for leg in legs:
        if not leg['routed']:
            out[leg['day']] = out.get(leg['day'], 0) + 1
    return out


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
    estimates = crew_map_estimates(api, t['id'])
    for d in sorted(b['days'], key=lambda d: d['day_number']):
        a = d.get('assignments', [])
        n = d.get('notes_items', [])
        auto = sum(1 for x in n if str(x.get('text', '')).startswith(AUTO))
        print(f"  {d['date']} {d.get('title') or '':28} stops {len(a):3}  notes {len(n):3}  ⚙ {auto}")
        if estimates.get(d['id']):
            k = estimates[d['id']]
            print(f"    crew map: {k} drive{'s' if k != 1 else ''} not routed yet (dashed); open this day on the planner's map to save {'them' if k != 1 else 'it'}")
    # The crew: the owner and the plan's guests, as the app counts them; an admin or agent that set the plan up is not
    # a person on it (P5 R3, Opus R3-8, Neon).
    crew = [m for m in b.get('members', []) if m.get('is_guest') or str(m.get('username') or '').startswith('guest-') or m.get('id') == t.get('user_id')]
    print(f"  people {len(crew)}  venues {len(b.get('places', []))}  bookings {len(b.get('reservations', []))}"
          f"  travelers {sum(len(r.get('travelers', [])) for r in b.get('reservations', []))}"
          f"  participants {sum(len(a.get('participants', [])) for d in b['days'] for a in d.get('assignments', []))}"
          f"  checklist {len(b.get('todoItems', []))}  packing {len(b.get('packingItems', []))}")
    # A flight whose ends name no zone: the calendar reads its start where its travelers are and gives no arrival time
    # (P5 R3, Opus R3-1). Say so, so the chief writes the zones or airports.
    try: _rules = json.loads(pathlib.Path(DEFAULT_RULES).read_text())
    except (OSError, ValueError): _rules = {}
    _tm = re.compile((_rules.get('drive_legs') or {}).get('transport_match', r'$^'))
    # Each end on its own side of the arrow, as the server reads it (shared rmpBookingZoneSides): a zone word, or a KNOWN
    # airport code; "MQT (ET) → Mystery" names none for its arrival, and "UIN" is not an airport the app knows (P5 R4–R5, Neon 3).
    # A plan that names people somewhere (row participants or booking travelers) tells "nobody" from "everyone".
    _named = any(a.get('participants') for d in b.get('days', []) for a in d.get('assignments', [])) or any(x.get('travelers') for x in b.get('reservations', []))
    _rental_zones = booking_end_zones(api, t['id']) if any(str(x.get('type') or '').lower() == 'car' for x in b.get('reservations', [])) else {}
    for r in b.get('reservations', []):
        if r.get('accommodation_id') is not None:
            continue
        text = f"{r.get('title') or ''} {r.get('location') or ''}"
        typed = str(r.get('type') or '').lower() in TYPED_TRANSPORT
        if not typed and not is_transport_text(_tm, text):
            continue
        # A flight nobody is on takes no one off a drive and breaks no path (P6 R3, Fable F1): say so where the plan
        # names people elsewhere; a plan with nobody named anywhere means everyone, and keeps its silence.
        if _named and (str(r.get('type') or '').lower() in ('flight', 'car') or is_transport_text(_tm, text)):
            if not r.get('travelers'):
                # A Rental car too (P8 R1, Opus 7): the app's drives, map and zones treat a typed booking with nobody on it
                # as nobody's (rally.ts rmpRouteWho).
                who_does = 'drives it' if str(r.get('type') or '').lower() == 'car' else 'flies'
                print(f"  ⚠ people: '{(r.get('title') or '')[:50]}' has no travelers: the plan can't tell who {who_does} (its drives and the map treat it as nobody's)")
        for msg in leg_order_problems(r):
            print(f"  ⚠ legs: '{(r.get('title') or '')[:50]}' {msg}")
        _ids = {d.get('date'): d['id'] for d in b.get('days', [])}
        _fixed = fixed_leg_ids(r, _ids) if getattr(args, 'fix', False) else None
        if _fixed is not None:
            api.call('PUT', f"/trips/{t['id']}/reservations/{r['id']}", {'metadata': _fixed})
            print(f"  fixed the leg filing days of '{(r.get('title') or '')[:50]}' (04:00 rule)")
            r = {**r, 'metadata': _fixed}
        for msg in leg_filing_problems(r, _ids, t['id']):  # the real trip id in the hint (P9 R5, Opus 4)
            print(f"  ⚠ legs: '{(r.get('title') or '')[:50]}' {msg}")
        _ro = rental_order_problem(r, _rental_zones)
        if _ro:
            print(f"  ⚠ rental: '{(r.get('title') or '')[:50]}' {_ro}")
        # Each end's zone basis by the shared rule (flight_ends = rally.ts bookingEnds): a zone written for it, a known
        # airport named for it, or the booking's linked place (P6 R2, Sol 2: "MSP 13:10 (CT), arrival ABE 15:30" has none
        # for its arrival, whatever the separator). A typed Flight/Rental's own endpoint zones come first (P7).
        dep, arr = flight_ends(r.get('title') or '', r.get('location') or '')
        e_dep, e_arr = endpoint_ends(r)
        dep, arr = (e_dep if e_dep is not None else dep), (e_arr if e_arr is not None else arr)
        if r.get('place_id') is not None:
            # A linked venue is a zone basis for both ends, unless it is the flight's origin: then for the departure only
            # (P7 R1, Sol 3; the app's rmpLinkedPlaceIsOrigin).
            _pn = next((p.get('name') for p in b.get('places', []) if p.get('id') == r.get('place_id')), None)
            dep = True
            if not linked_place_is_origin(r.get('title') or '', r.get('location') or '', _pn):
                arr = True
        missing = [n for n, ok in (('departure', dep), ('arrival', arr)) if not ok]
        if missing:
            advice = "pick its airports (or pickup and return places) in the booking form" if typed else "write them, e.g. 'MQT (Eastern) → MSP (Central)', or make it a Flight booking"
            print(f"  ⚠ zones: '{(r.get('title') or '')[:50]}' names no zone or airport for its {' or '.join(missing)}: {advice}")
    # A stage line left on a separate imported venue at a stage's pin (the field-test-4 workaround): the map uses it only
    # while it is the one line at that pin; say how to move it onto the stage (P5 R5, Opus M-2).
    _pl = [p for p in b.get('places', []) if p.get('lat') is not None and p.get('lng') is not None]
    _at = lambda p, q: abs(float(p['lat']) - float(q['lat'])) < 1e-7 and abs(float(p['lng']) - float(q['lng'])) < 1e-7
    _base = lambda n: re.split(r'\s*[·|]\s*', str(n or ''))[0].strip().lower()
    _ss = lambda n: set(re.findall(r'\bSS\s?0*(\d+)', str(n or ''), re.I))
    for p in _pl:
        if p.get('route_geometry'):
            continue
        srcs = [q for q in _pl if q['id'] != p['id'] and q.get('route_geometry') and _at(p, q)]
        used = any(a.get('place_id') == p['id'] for d in b['days'] for a in d.get('assignments', []))
        if not (srcs and used):
            continue
        names = '; '.join(f"'{q['name']}' (#{q['id']})" for q in srcs)
        # The line that is this stage's: named for it (its base name, before " · "), or sharing its SS numbers. A pin two
        # stages share must never get a ready-to-run command that moves the OTHER stage's line (P6 R1, Opus N1, Sol 5).
        mine = [q for q in srcs if _base(q['name']).startswith(_base(p['name'])) or (_ss(p['name']) and _ss(q['name']) and _ss(p['name']) & _ss(q['name']))]
        if len(srcs) == 1 or len(mine) == 1:
            src = (mine or srcs)[0]
            print(f"  ⚠ track: '{p['name']}' has no line of its own; '{src['name']}' (#{src['id']}) at the same pin has one"
                  f"{' (used for its drives while it is the only one)' if len(srcs) == 1 else ' (two lines at one pin: drives run via the pin, marked est.)'}:"
                  f" rmp track TRIP '{p['name']}' --from-venue {src['id']} --remove-source")
        else:
            print(f"  ⚠ track: '{p['name']}' has no line of its own; {names} at the same pin have one, and none is clearly this stage's"
                  f" (drives run via the pin, marked est.): pick the one that is this stage's line and run rmp track TRIP '{p['name']}' --from-venue ID --remove-source")
    for msg in duplicate_track_venues(b):
        print(f"  ⚠ track: {msg}")
    # A stage line saved finish → start: its drives run via the pin until it is reversed (P6 R1, Opus N2).
    for p in _pl:
        try:
            pts = json.loads(p['route_geometry']) if p.get('route_geometry') else None
        except (TypeError, ValueError):
            pts = None
        rev = track_reversed([float(p['lat']), float(p['lng'])], pts) if pts else None
        if rev:
            print(f"  ⚠ track: '{p['name']}' runs finish → start (its line ends {rev[1]:.1f} km from the pin and starts {rev[0]:.1f} km away):"
                  f" open its sheet and press Reverse it, or rmp track TRIP '{p['name']}' --reverse; until then its drives run via the pin, marked est.")
    # Rows left off the day's drive ("Off route", TREK's route_excluded): side trips, or stale workarounds (P6 R1, Opus N5).
    _off = [(d.get('date'), a) for d in sorted(b['days'], key=lambda d: d['day_number']) for a in d.get('assignments', []) if a.get('route_excluded')]
    if _off:
        print(f"  off route: {len(_off)} row(s) kept on the day but left off the drive and its times: "
              + '; '.join(f"{dt} {(a.get('assignment_time') or (a.get('place') or {}).get('place_time') or '')[:5]} {(lambda t_: t_[:40] + ('…' if len(t_) > 40 else ''))(' '.join(str(a.get('notes') or (a.get('place') or {}).get('name') or '').split()))}".strip() for dt, a in _off[:8])
              + (' …' if len(_off) > 8 else '') + " (the row's sheet has the route toggle)")
    # A row timed with none of the clocks its text writes ("20:30 ET / 18:30 MT / 17:30 PT" retimed to 21:30): the calendar
    # gives it no alarm time until the time or the text is fixed (P6 R1, Sol 2).
    for d in sorted(b['days'], key=lambda d: d['day_number']):
        for a in d.get('assignments', []):
            c = clock_conflict(str(a.get('notes') or ''), d.get('date'), mins(a.get('assignment_time') or (a.get('place') or {}).get('place_time')))
            if c:
                print(f"  ⚠ clock: {d.get('date')} '{str(a.get('notes') or '')[:50]}' is {c}: fix the time or the text; the calendar carries no alarm time until they agree")
        for n in d.get('notes_items', []):
            c = clock_conflict(f"{n.get('text') or ''} {n.get('time') or ''}", d.get('date'), mins(n.get('time')))
            if c:
                print(f"  ⚠ clock: {d.get('date')} '{str(n.get('text') or '')[:50]}' is {c}: fix the time or the text; the calendar carries no alarm time until they agree")
    # ⚙ rows fill proposed and the chief deleted: fill doesn't add them again (field test 5, B5).
    mem_title = fill_memory_title()
    mem = memory_note(unwrap(api.call('GET', f"/trips/{t['id']}/collab/notes", ok404=True) or {}, 'notes') or [], mem_title)
    if mem:
        on_plan = {(d.get('date'), (x.get('time') or '')[:5], _PRESENCE_FLAG_RE.sub('', re.sub('^' + AUTO + ' ', '', str(x.get('text') or ''))).strip().lower())
                   for d in b['days'] for x in d.get('notes_items', [])}
        gone = [ln for ln in memory_lines(mem.get('content'))
                if (lambda dt, tm, tx: (dt, tm, tx.lower()))(*memory_parts(ln)) not in on_plan]
        if gone:  # nothing to say about none (P5 R4, Neon 7)
            print(f"  ⚙ dismissed {len(gone)}: row(s) fill proposed and the chief deleted; fill won't add them again"
                  f" (delete a line in the {mem_title!r} note to bring that row back)")
    # What the last fill reported about drive times: check can't route, so it repeats fill (P5 R2, Opus N3).
    rep = memory_report(mem.get('content')) if mem else None
    if rep is None:
        # ⚙ rows with no memory note are an older fill too, not "no fill yet" (P5 R3, Fable F8).
        auto_rows = any(str(x.get('text') or '').startswith(AUTO) for d in b['days'] for x in d.get('notes_items', []))
        print("  last fill reported: " + ("no report stored (filled by an older rmp fill; run rmp fill)"
                                          if (mem and memory_lines(mem.get('content'))) or auto_rows
                                          else "no fill yet (rmp fill checks the drive times)"))
    elif rep[1] == ['none']:
        print(f"  last fill reported (since {rep[0]}): no drive leg too tight")
    else:
        _tight = [ln for ln in rep[1] if not ln.startswith(('(', 'CHECK: '))]
        print(f"  last fill reported (since {rep[0]}): {len(_tight)} drive leg(s) too tight" + ('' if _tight else '; see CHECK below'))
        for ln in rep[1]:
            print(f"    {ln}" if ln.startswith(('(', 'CHECK: ')) else f"    TOO TIGHT: {ln}")
    for d in legacy:
        print(f"  DAY NOTE: {d['date']} has a day note the app can't edit (rmp check --fix moves it into a row)")
    for did, n, text, ids in tags:
        print(f"  PEOPLE TAG: {text!r} names its people in its text (rmp check --fix makes them the row's people)")
    for did, n, unknown in tag_left:
        print(f"  PEOPLE TAG: {str(n.get('text'))[:60]!r} names {', '.join(unknown)}: not a person on the plan"
              f" (pass --plan with the event's plan JSON for its groups, or pick the people in the row's editor)")
    for r in bad:
        print(f"  {wrong_day_line(r, b)}")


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
    moved_full: list[tuple[str, str, str]] = []  # (old, new, the row's whole text)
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
            moved_full.append((hhmm(t0), body['place_time'], str(a.get('notes') or '')))
            if not args.dry_run:
                api.call('PUT', f"/trips/{t['id']}/assignments/{a['id']}/time", body)
    for n in day.get('notes_items', []):
        t0 = mins(n.get('time'))
        m = offset(t0, n.get('text'))
        if m is not None:
            new = re.sub(r'^\s*\d{1,2}:\d{2}', hhmm(t0 + m), n['time'], count=1)
            moved.append((hhmm(t0), hhmm(t0 + m), str(n.get('text'))[:60]))
            moved_full.append((hhmm(t0), hhmm(t0 + m), str(n.get('text') or '')))
            if not args.dry_run:
                api.call('PUT', f"/trips/{t['id']}/days/{day['id']}/notes/{n['id']}", {'text': n['text'], 'time': new})
    for old, new, text in sorted(moved, key=lambda m: rally(mins(m[0]))):
        print(f'  {old} → {new}  {text}')
    # shift moves times, never words: a moved row whose text names a clock time or the first car ("TC0 MTC Out (first
    # car)") still says the first car's time. Listed for the chief to fix by hand (field test 5, F13).
    words = re.compile(r'(?<![\d.:])\d{1,2}:\d{2}(?![\d:])|\bfirst car\b|\bcar (no\.? ?|#)?1\b', re.I)
    stale = [(old, new, full) for old, new, full in moved_full if words.search(full)]
    for old, new, full in sorted(stale, key=lambda m: rally(mins(m[0]))):
        print(f'  CHECK TEXT: {new} (was {old}) {full[:80]!r}: its text names a time or the first car; shift did not change it')
    print(json.dumps({'trip_id': t['id'], 'date': args.date, 'minutes': args.minutes if not legs else args.legs, 'moved': len(moved),
                      'check_text': len(stale), 'dry_run': bool(args.dry_run)}, ensure_ascii=False))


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
    s = sub.add_parser('share'); s.add_argument('trip')
    s.add_argument('--brief', dest='brief', action='store_true', default=None, help='also share the crew brief: contacts, car, fuel plan, people per row')
    s.add_argument('--no-brief', dest='brief', action='store_false', help='stop sharing the crew brief (without either flag an existing link keeps its setting)')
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
    s.add_argument('--reverse', action='store_true', help='store the line the other way round (the organiser drew it finish → start); alone, reverses the line the venue already has')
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
    use_router(api)  # the server's own router when it has one (P7)
    {'bootstrap': cmd_bootstrap, 'import': cmd_import, 'branch': cmd_branch, 'fill': cmd_fill,
     'share': cmd_share, 'shift': cmd_shift, 'merge-guest': cmd_merge_guest, 'check': cmd_check, 'track': cmd_track, 'set-password': cmd_set_password, 'handover': cmd_handover}[args.cmd](api, args)


if __name__ == '__main__':
    main()
