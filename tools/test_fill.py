"""Offline checks of `rmp fill` (tools/rmp.py), no instance and no router: python3 tools/test_fill.py

Each case is a small trip bundle; drive times come from a fixed table, and the rows fill would add are compared.
Cases come from the field tests and the Panel (FT2): check-out and breakfast before a departure, meals on the
road, towing per people and across days, idempotency.
"""
import contextlib
import io
import json
import pathlib
import sys
from types import SimpleNamespace

sys.path.insert(0, str(pathlib.Path(__file__).parent))
import rmp  # noqa: E402

AUTO = rmp.AUTO


class Fake:
    """The REST calls fill makes, against one in-memory bundle."""

    def __init__(self, bundle):
        self.b = bundle
        self.added: list[dict] = []
        self.next_id = 1000

    def call(self, method, path, body=None, **_):
        if '/collab/notes' in path:
            # Collab notes live in the bundle dict ('_collab'), so a second Fake on the same bundle sees fill's memory.
            notes = self.b.setdefault('_collab', [])
            if method == 'GET':
                return {'notes': [dict(n) for n in notes]}
            self.writes = getattr(self, 'writes', 0) + 1
            if method == 'POST':
                self.next_id += 1
                notes.append({'id': self.next_id, 'title': body['title'], 'content': body.get('content', '')})
            elif method == 'PUT':
                nid = int(path.rsplit('/', 1)[1])
                next(n for n in notes if n['id'] == nid).update(body)
            return {}
        if method == 'GET':
            if path.endswith('/share-link'):
                # As the server answers a trip without a share link (rmp.py asks with ok404): nothing.
                return self.b.get('_share_link')
            if path.startswith('/shared/'):
                return self.b.get('_shared')
            if path.endswith('/export.ics'):
                return self.b.get('_ics', '')
            return self.b if path.endswith('/bundle') else [{'id': 1, 'title': 'Test'}]
        if method == 'PUT' and path.endswith('/time'):
            self.puts = getattr(self, 'puts', []) + [(path, body)]
            return
        if method == 'PUT' and path.endswith('/route'):
            aid = int(path.split('/assignments/')[1].split('/')[0])
            for dd in self.b['days']:
                for a in dd.get('assignments', []):
                    if a.get('id') == aid:
                        a['route_excluded'] = body['excluded']
            self.routed = getattr(self, 'routed', []) + [aid]
            return
        day_id = int(path.split('/days/')[1].split('/')[0]) if '/days/' in path else None
        day = next(d for d in self.b['days'] if d['id'] == day_id)
        self.writes = getattr(self, 'writes', 0) + 1
        if method == 'POST':
            self.next_id += 1
            day.setdefault('notes_items', []).append({'id': self.next_id, 'text': body['text'], 'time': body['time'],
                                                      **({'rmp_people': json.dumps(body['rmp_people'])} if body.get('rmp_people') else {})})
            self.added.append(body)
        if method == 'PUT' and '/notes/' in path:
            nid = int(path.rsplit('/', 1)[1])
            for n in day.get('notes_items', []):
                if n['id'] == nid:
                    n.update({k: (json.dumps(v) if k == 'rmp_people' else v) for k, v in body.items()})
        if method == 'DELETE':
            nid = int(path.rsplit('/', 1)[1])
            day['notes_items'] = [n for n in day['notes_items'] if n['id'] != nid]


def run(bundle, drives):
    rmp.drive = lambda a, b: drives.get((a['name'], b['name']))
    api = Fake(bundle)
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        rmp.cmd_fill(api, SimpleNamespace(trip='1', rules=None, allow_partial=False, side_trips=True))
    return api, json.loads(out.getvalue().strip().splitlines()[-1])


def auto_rows(bundle, day_id):
    d = next(d for d in bundle['days'] if d['id'] == day_id)
    return sorted(((n['time'], n['text'][2:]) for n in d.get('notes_items', []) if n['text'].startswith(AUTO)),
                  key=lambda r: rmp.rally(rmp.mins(r[0])))


_ids = iter(range(1, 10000))


def stop(t, place, notes, who=(1,)):
    return {'id': next(_ids), 'assignment_time': t, 'place_id': place['id'], 'place': place, 'notes': notes,
            'participants': [{'user_id': u} for u in who]}


lodge = {'id': 1, 'lat': 45.0, 'lng': -79.0, 'name': 'Lodge'}
shop = {'id': 2, 'lat': 46.0, 'lng': -79.0, 'name': 'Shop'}
bridge = {'id': 3, 'lat': 46.501, 'lng': -84.36, 'name': 'Bridge'}
motel = {'id': 4, 'lat': 46.50, 'lng': -84.35, 'name': 'Motel'}
home = {'id': 5, 'lat': 46.54, 'lng': -87.39, 'name': 'Home'}
hq = {'id': 6, 'lat': 45.06, 'lng': -77.85, 'name': 'HQ'}
hotel = {'id': 7, 'lat': 45.05, 'lng': -77.86, 'name': 'Hotel'}
service = {'id': 8, 'lat': 45.07, 'lng': -77.84, 'name': 'Service'}
fails = 0


def check(name, cond, detail=''):
    global fails
    if not cond:
        fails += 1
        print(f'FAIL {name}: {detail}')


# 1. A departure fill works out itself bounds check-out (Panel FT2 R2, Astra).
b = {'places': [lodge, shop], 'reservations': [],
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-11-23', 'notes_items': [],
               'assignments': [stop('07:00', lodge, 'Load van'), stop('10:00', shop, 'Shop appointment')]}],
     'accommodations': [{'place_name': 'Lodge', 'start_day_id': 1, 'end_day_id': 1, 'check_out': '11:00'}]}
api, res = run(b, {('Lodge', 'Shop'): (7200, 140000)})
rows = dict((x, t) for t, x in auto_rows(b, 1))
leave = next(t for x, t in rows.items() if x.startswith('Leave for Shop'))
check('check-out before generated departure', rows.get('Check out: Lodge', '99') < leave, rows)

# 1b. Sol's case (Panel FT2 R2): hotel 06:30, HQ 08:00 an hour away; breakfast and check-out before the 06:50 leave.
hq_far = {'id': 9, 'lat': 45.9, 'lng': -78.5, 'name': 'Far HQ'}
b = {'places': [lodge, hq_far], 'reservations': [],
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-11-20', 'notes_items': [],
               'assignments': [stop('06:30', lodge, 'Load the truck'), stop('08:00', hq_far, 'Drivers meeting')]}],
     'accommodations': [{'place_name': 'Lodge', 'start_day_id': 1, 'end_day_id': 1, 'check_out': '11:00'}]}
api, res = run(b, {('Lodge', 'Far HQ'): (3600, 90000)})
rows = dict((x, t) for t, x in auto_rows(b, 1))
leave = next(t for x, t in rows.items() if x.startswith('Leave for'))
check('check-out before inferred leave', rows.get('Check out: Lodge', '99') < leave, rows)
check('breakfast before inferred leave or left out, never on the road', rows.get('Breakfast', '00') < leave and 'Breakfast on the road' not in rows, rows)

# 1c. A timetable row with nobody on it doesn't end the crew's drive (Opus N2): lunch is on the road.
b = {'places': [lodge, service, hq], 'reservations': [], 'accommodations': [],
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-11-19', 'notes_items': [],
               'assignments': [stop('07:30', lodge, 'Crew departs towing'), stop('12:00', service, 'Service park opens', who=()),
                               stop('13:30', hq, 'Crew arrives at HQ')]}]}
api, res = run(b, {('Lodge', 'HQ'): (21600, 500000)})
rows = dict((x, t) for t, x in auto_rows(b, 1))
check('lunch on the road during the tow', 'Lunch on the road' in rows and 'Lunch' not in rows, rows)

# 1d. Split team (field test 3, B4): the drivers drive 16:30-19:30 while the crew are at the cabins, so dinner is
#     not "on the road"; and "park it" drops the trailer (B5).
cabins = {'id': 10, 'lat': 37.95, 'lng': -90.79, 'name': 'Cabins'}
columbia = {'id': 11, 'lat': 38.95, 'lng': -92.33, 'name': 'Columbia'}
b = {'places': [cabins, columbia, service], 'reservations': [], 'accommodations': [],
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-11-05', 'notes_items': [],
               'assignments': [stop('12:00', service, 'Move trailer to spot 7 and park it', who=(1,)),
                               stop('16:00', cabins, 'Crew check in', who=(1,)),
                               stop('16:30', columbia, 'Drivers leave Columbia', who=(2,)),
                               stop('19:30', cabins, 'Drivers arrive', who=(2,))]}]}
api, res = run(b, {('Columbia', 'Cabins'): (9000, 200000), ('Service', 'Cabins'): (900, 10000)})
rows = dict((x, t) for t, x in auto_rows(b, 1))
check('split team dinner not on the road', 'Dinner on the road' not in rows, rows)
check('park it drops the trailer', all('towing' not in x for x in rows), rows)

# 1e. A side trip leaves the route (field test 3, B6): the crew's Walmart → cabins with Ayla's STL run between.
walmart = {'id': 12, 'lat': 37.95, 'lng': -90.78, 'name': 'Walmart'}
stl = {'id': 13, 'lat': 38.75, 'lng': -90.37, 'name': 'STL'}
b = {'places': [walmart, stl, cabins], 'reservations': [], 'accommodations': [],
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-11-05', 'notes_items': [],
               'assignments': [stop('13:00', walmart, 'Groceries', who=(1,)), stop('14:00', stl, 'Pick up Ayla', who=(3,)),
                               stop('14:30', cabins, 'Crew check in', who=(1,))]}]}
api, res = run(b, {('Walmart', 'Cabins'): (300, 3000)})
check('side trip off the route', res.get('side_trips_off_route') == 1 and b['days'][0]['assignments'][1].get('route_excluded'), res)
api, res = run(b, {('Walmart', 'Cabins'): (300, 3000)})
check('side trip idempotent', res.get('side_trips_off_route') == 0, res)
# Without --side-trips (later fills), a chief's choice to put it back on the route is kept (Panel FT2 R3, Astra).
b['days'][0]['assignments'][1]['route_excluded'] = False
rmp.drive = lambda a, c: {('Walmart', 'Cabins'): (300, 3000)}.get((a['name'], c['name']))
api3 = Fake(b)
with contextlib.redirect_stdout(io.StringIO()):
    rmp.cmd_fill(api3, SimpleNamespace(trip='1', rules=None, allow_partial=False, side_trips=False))
check('chief route choice kept', not b['days'][0]['assignments'][1]['route_excluded'], b['days'][0]['assignments'][1])

# 1f. Breakfast after the wake-up when the first row is a hitch, not a departure (Panel FT2 R3, Opus N4).
b = {'places': [lodge], 'reservations': [], 'accommodations': [],
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-11-04', 'notes_items': [],
               'assignments': [stop('07:15', lodge, 'Hitch the trailer'), stop('08:00', lodge, 'Load the last bins')]}]}
api, res = run(b, {})
rows = dict((x, t) for t, x in auto_rows(b, 1))
check('breakfast proposed before the first row', 'Breakfast' in rows and rows['Breakfast'] < '07:15', rows)

# 2. Monday at the Soo: leaving the motel for the bridge (300 m away) is the departure; check-out and breakfast
#    come before it, not at the booking's 11:00 or after the crew has left (field test 2, B2).
b = {'places': [motel, bridge, home], 'reservations': [],
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-11-23', 'notes_items': [],
               'assignments': [stop('06:30', motel, 'Wake up'), stop('07:30', bridge, 'Cross the bridge'),
                               stop('11:00', home, 'Arrive at the shop')]}],
     'accommodations': [{'place_name': 'Motel', 'start_day_id': 1, 'end_day_id': 1, 'check_out': '11:00'}]}
api, res = run(b, {('Motel', 'Bridge'): (300, 1500), ('Bridge', 'Home'): (10800, 265000)})
rows = dict((x, t) for t, x in auto_rows(b, 1))
leave_b = min(t for x, t in rows.items() if x.startswith('Leave for'))
check('check-out before leaving', rows.get('Check out: Motel', '99') <= leave_b, rows)
check('breakfast before leaving', rows.get('Breakfast', '99') <= '07:00', rows)
check('lunch on the road', 'Lunch' not in rows, rows)

# 3. Towing: the crew hitched yesterday and drops at service; the drivers' hotel→HQ leg is not towed (B3).
b = {'places': [hotel, hq, service, lodge], 'reservations': [], 'accommodations': [],
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-11-19', 'notes_items': [],
               'assignments': [stop('08:00', lodge, 'Hitch the trailer, crew departs towing', who=(1,)),
                               stop('16:30', service, 'Open trailer to trailer parking', who=(1,)),
                               stop('18:00', hotel, 'Drivers check in', who=(2,)),
                               stop('19:00', hq, 'Team dinner', who=(1, 2))]},
              {'id': 2, 'day_number': 2, 'date': '2026-11-20', 'notes_items': [],
               'assignments': [stop('07:00', service, 'Load up for the trip home', who=(1,)),
                               stop('12:00', lodge, 'Arrive home', who=(1,))]}]}
api, res = run(b, {('Hotel', 'HQ'): (780, 11000), ('Service', 'Lodge'): (10800, 300000),
                   ('Lodge', 'Service'): (10800, 300000), ('Service', 'Hotel'): (600, 5000)})
d1 = [x for _, x in auto_rows(b, 1) if x.startswith('Leave')]
d2 = [x for _, x in auto_rows(b, 2) if x.startswith('Leave')]
check('drivers leg not towing', all('towing' not in x for x in d1 if 'HQ' in x), d1)
check('dropped trailer stays dropped next day', all('towing' not in x for x in d2), d2)

# 3b. Hitched and not dropped: the tow carries into the next day (B3, Monday's 165 mi tow home).
b = {'places': [lodge, motel, home], 'reservations': [], 'accommodations': [],
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-11-22', 'notes_items': [],
               'assignments': [stop('08:00', lodge, 'Crew departs towing', who=(1,)), stop('18:00', motel, 'Overnight', who=(1,))]},
              {'id': 2, 'day_number': 2, 'date': '2026-11-23', 'notes_items': [],
               'assignments': [stop('07:00', motel, 'Wake up', who=(1,)), stop('12:00', home, 'Arrive home', who=(1,))]}]}
api, res = run(b, {('Lodge', 'Motel'): (21600, 600000), ('Motel', 'Home'): (10800, 265000)})
d2 = [x for _, x in auto_rows(b, 2) if x.startswith('Leave')]
check('next-day tow carries', any('towing' in x for x in d2), d2)

# 4. Idempotent: a second run keeps every ⚙ row.
api2, res2 = run(b, {('Lodge', 'Motel'): (21600, 600000), ('Motel', 'Home'): (10800, 265000)})
check('idempotent', res2['added'] == 0 and res2['removed'] == 0, res2)

# ⚙ check-in not before the crew reaches the lodging (Panel FT2 R4, Opus N5).
b = {'places': [lodge, motel], 'reservations': [],
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-11-04', 'notes_items': [],
               'assignments': [stop('08:00', lodge, 'Crew departs towing'), stop('18:10', motel, 'Arrive Bloomington')]}],
     'accommodations': [{'place_name': 'Motel', 'place_id': motel['id'], 'start_day_id': 1, 'end_day_id': 1, 'check_in': '15:00'}]}
api, res = run(b, {('Lodge', 'Motel'): (36000, 900000)})
rows = dict((x, t) for t, x in auto_rows(b, 1))
check('check-in after arrival', rows.get('Check in: Motel') == '18:10', rows)

# "no trailer" is not towing (Panel FT2 R5, Sol): the Friday car run after the trailer is parked.
b = {'places': [service, hq], 'reservations': [], 'accommodations': [],
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-11-06', 'notes_items': [],
               'assignments': [stop('09:00', service, 'Hitch check, trailer stays at service'), stop('13:00', service, 'Drive 717 over, no trailer'),
                               stop('14:00', hq, 'Scrutineering')]}]}
api, res = run(b, {('Service', 'HQ'): (2400, 3000)})
legs = [x for _, x in auto_rows(b, 1) if x.startswith('Leave')]
check('no trailer is not towing', legs and all('towing' not in x for x in legs), legs)

# A "[Tow crew]" people suffix doesn't start towing (Panel FT2 R5, Opus).
b = {'places': [service, hq], 'reservations': [], 'accommodations': [],
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-11-06', 'notes_items': [{'id': 950, 'text': 'Crew briefing [Tow crew]', 'time': '08:00'}],
               'assignments': [stop('09:00', service, 'Recce check'), stop('12:00', hq, 'Lunch at HQ')]}]}
api, res = run(b, {('Service', 'HQ'): (2400, 3000)})
legs = [x for _, x in auto_rows(b, 1) if x.startswith('Leave')]
check('people suffix is not towing', legs and all('towing' not in x for x in legs), legs)

# rmp shift (Panel FT2 R4, Astra): a shift that would carry a row across 04:00 changes nothing; others move.
b = {'places': [lodge], 'reservations': [], 'accommodations': [],
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-11-05', 'notes_items': [{'id': 900, 'text': 'Pickup', 'time': '03:55'}],
               'assignments': [stop('10:30', lodge, 'MTC 1 out')]}]}
api = Fake(b)
try:
    with contextlib.redirect_stdout(io.StringIO()):
        rmp.cmd_shift(api, SimpleNamespace(trip='1', date='2026-11-05', minutes=10, from_=None, match=None, dry_run=False))
    check('shift across 04:00 refused', False, 'no refusal')
except SystemExit as e:
    check('shift across 04:00 refused', '04:00' in str(e) and not api.added, str(e))
with contextlib.redirect_stdout(io.StringIO()):
    rmp.cmd_shift(api, SimpleNamespace(trip='1', date='2026-11-05', minutes=10, from_=None, match='MTC', dry_run=False))
check('shift with --match moves the control', api.puts and api.puts[-1][1]['place_time'] == '10:40', getattr(api, 'puts', None))
# --until: one leg of a rally that re-seeds at the restart (field test 4, F3).
b = {'places': [lodge], 'reservations': [], 'accommodations': [],
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-10-31', 'notes_items': [],
               'assignments': [stop('07:48', lodge, 'MTC 0 out'), stop('14:10', lodge, 'MTC 5 out')]}]}
api = Fake(b)
with contextlib.redirect_stdout(io.StringIO()):
    rmp.cmd_shift(api, SimpleNamespace(trip='1', date='2026-10-31', minutes=18, from_=None, until='13:00', match=None, dry_run=False, legs=None))
check('shift --until moves only the leg before it', [p[1]['place_time'] for p in api.puts] == ['08:06'], api.puts)
# --legs: each row by its original time, once (Panel FT3 R1, Astra: a 12:50 row moved twice by two shifts).
b = {'places': [lodge], 'reservations': [], 'accommodations': [],
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-10-31', 'notes_items': [],
               'assignments': [stop('12:50', lodge, 'Refuel crew leaves'), stop('14:10', lodge, 'MTC 5 out'), stop('19:00', lodge, 'MTC 9 out')]}]}
api = Fake(b)
with contextlib.redirect_stdout(io.StringIO()):
    rmp.cmd_shift(api, SimpleNamespace(trip='1', date='2026-10-31', minutes=None, from_=None, until=None, match=None, dry_run=False, legs='+18 13:00 +16 18:00 +15'))
check('shift --legs moves each row once by its leg', [p[1]['place_time'] for p in api.puts] == ['13:08', '14:26', '19:15'], api.puts)

# Import, persisted: run cmd_import against a recording server and read back what it stored (Panel FT2 R5, Astra:
# "a persisted import assertion"). A place-less row keeps its whole text and gets its people as the note's people;
# a stage venue with a track stores the line.
class ImportFake:
    def __init__(self, days):
        self.days = [{'id': 100 + i, 'date': d} for i, d in enumerate(days)]
        self.notes, self.places, self.n = {}, {}, 500

    def call(self, method, path, body=None, **_):
        self.n += 1
        if method == 'GET' and path == '/trips':
            return {'trips': []}
        if method == 'POST' and path == '/trips':
            return {'trip': {'id': 1}}
        if method == 'GET' and path.endswith('/days'):
            return {'days': self.days}
        if method == 'GET' and path == '/categories':
            return {'categories': [{'id': 9, 'name': 'Stage/recce'}]}
        if method == 'POST' and path.endswith('/places'):
            self.places[self.n] = body
            return {'place': {'id': self.n}}
        if method == 'POST' and path.endswith('/guests'):
            return {'member': {'id': self.n, 'username': body['name']}}
        if method == 'POST' and path.endswith('/assignments'):
            return {'assignment': {'id': self.n}}
        if method == 'POST' and '/notes' in path and '/days/' in path:
            self.notes[self.n] = dict(body)
            return {'note': {'id': self.n}}
        if method == 'GET' and path.endswith('/bundle'):
            return {'days': [dict(d, assignments=[], notes_items=[]) for d in self.days], 'reservations': [], 'places': []}
        if method == 'GET' and path.endswith('/reservations'):
            return {'reservations': []}
        return {}


import tempfile
with tempfile.TemporaryDirectory() as td:
    gpx = pathlib.Path(td, 'ss1.gpx')
    gpx.write_text('<?xml version="1.0"?><gpx xmlns="http://www.topografix.com/GPX/1/1"><trk><trkseg>'
                   '<trkpt lat="37.90" lon="-90.80"><ele>300</ele></trkpt><trkpt lat="37.91" lon="-90.79"><ele>310</ele></trkpt>'
                   '<trkpt lat="37.93" lon="-90.78"/></trkseg></trk></gpx>')
    long_text = 'Tow crew leaves for the remote refuel; ' + 'x' * 455
    plan = {'event': {'title': 'Imp', 'start_date': '2026-11-06', 'end_date': '2026-11-07'},
            'days': [{'date': '2026-11-06'}], 'venues': [{'key': 'ss1', 'name': 'SS1 Ridge', 'lat': 37.9, 'lng': -90.8,
                                                         'type': 'Stage/recce', 'track': {'file': 'ss1.gpx'}}],
            'people': [{'key': k, 'name': f'Person {k} with a long name'} for k in 'abcd'], 'groups': {'Tow crew': ['a', 'b']},
            'rows': [{'date': '2026-11-06', 'time': '05:45', 'text': long_text, 'who': ['Tow crew', 'c', 'd']}]}
    pf = pathlib.Path(td, 'plan.json')
    pf.write_text(json.dumps(plan))
    api = ImportFake(['2026-11-06', '2026-11-07'])
    with contextlib.redirect_stdout(io.StringIO()):
        rmp.cmd_import(api, SimpleNamespace(plan=str(pf), replace=False))
    stored = [n for n in api.notes.values() if n.get('time') == '05:45']
    check('import stores a place-less row whole', len(stored) == 1 and stored[0]['text'] == long_text, stored)
    check('import gives a place-less row its people', len(stored) == 1 and len(stored[0].get('rmp_people') or []) == 4, stored)
    stage = next(iter(api.places.values()))
    pts = json.loads(stage.get('route_geometry') or '[]')
    check('import stores a stage track from GPX', len(pts) == 3 and pts[0] == [37.9, -90.8, 300.0], pts)

# Track files: GPX, KML and GeoJSON give the same line; the longest line wins.
kml = ('<kml xmlns="http://www.opengis.net/kml/2.2"><Document><Placemark><LineString><coordinates>'
       '-90.80,37.90,300 -90.79,37.91,310 -90.78,37.93</coordinates></LineString></Placemark>'
       '<Placemark><LineString><coordinates>-90.1,37.1 -90.2,37.2</coordinates></LineString></Placemark></Document></kml>')
check('KML track parsed', rmp.parse_track(kml)[:2] == [[37.9, -90.8, 300.0], [37.91, -90.79, 310.0]], rmp.parse_track(kml))
gj = json.dumps({'type': 'Feature', 'geometry': {'type': 'LineString', 'coordinates': [[-90.8, 37.9], [-90.79, 37.91]]}})
check('GeoJSON track parsed', rmp.parse_track(gj) == [[37.9, -90.8], [37.91, -90.79]], rmp.parse_track(gj))
check('track length', abs(rmp.track_km([[0, 0], [0, 1]]) - 111.19) < 0.1, rmp.track_km([[0, 0], [0, 1]]))

# check --fix: "[…]" people tags become the row's people when every name resolves; a group needs --plan.
tb = {'members': [{'id': 1, 'username': 'Marisa Kettunen · Crew chief'}, {'id': 2, 'username': 'Owen Pakkala'},
                  {'id': 3, 'username': 'Tessa Lindqvist'}],
      'days': [{'id': 10, 'notes_items': [
          {'id': 1, 'text': 'Call the hotel [Marisa Kettunen]', 'time': '09:00'},
          {'id': 2, 'text': 'Tow crew leaves [Tow crew]', 'time': '05:45'},
          {'id': 3, 'text': 'Briefing [All Team]', 'time': '07:00'},
          {'id': 4, 'text': 'Already done [Owen Pakkala]', 'time': '08:00', 'rmp_people': '[2]'}]}]}
found, left = rmp.people_tags(tb)
check('people tag by name resolves', any(n['id'] == 1 and t == 'Call the hotel' and ids == [1] for _, n, t, ids in found), found)
check('"All Team" tag resolves to everyone', any(n['id'] == 3 and ids == [1, 2, 3] for _, n, t, ids in found), found)
check('group tag left without --plan', [n['id'] for _, n, _ in left] == [2], left)
check('a row with people keeps them', not any(n['id'] == 4 for _, n, *_ in found + left))
found, left = rmp.people_tags(tb, {'people': [{'key': 'o', 'name': 'Owen Pakkala'}, {'key': 't', 'name': 'Tessa Lindqvist'}], 'groups': {'Tow crew': ['o', 't']}})
check('group tag resolves with --plan', any(n['id'] == 2 and ids == [2, 3] for _, n, t, ids in found) and not left, (found, left))

# Towing follows a place-less row's people (rmp_people), not just its words: "Hitch up [rmp_people: tow crew]"
# tows the tow crew's next leg and leaves the chief's own drive alone.
_b = {'days': [{'id': 1, 'day_number': 1, 'date': '2026-11-06', 'assignments': [
    stop('08:00', lodge, 'Load up', who=(2, 3)), stop('13:00', shop, 'Shop', who=(2, 3)),
    stop('14:00', hotel, 'Chief at hotel', who=(1,)), stop('19:00', hq, 'HQ', who=(1,))],
    'notes_items': [{'id': 900, 'text': 'Hitch the trailer', 'time': '07:50', 'rmp_people': '[2, 3]'}]}],
    'places': [lodge, shop, hotel, hq], 'members': [], 'reservations': [], 'accommodations': []}
api, res = run(_b, {('Lodge', 'Shop'): (3600, 50000), ('Hotel', 'HQ'): (3600, 50000)})
rows = auto_rows(_b, 1)
check('tow follows the note\'s people', any('towing' in t and 'Shop' in t for _, t in rows) and not any('towing' in t and 'HQ' in t for _, t in rows), rows)

# The planner's drive chips (overlay rmp/tow.ts) read towing with the same rules as fill (Panel FT2 R5, Sol).
import re as _re
tow_ts = (pathlib.Path(__file__).parent.parent / 'overlay/client/src/rmp/tow.ts').read_text()
rules = json.loads((pathlib.Path(__file__).parent / 'fill-rules.json').read_text())['drive_legs']
js = {k: _re.search(rf'^const {k} = /(.*)/i$', tow_ts, _re.M).group(1) for k in ('TOW', 'UNTOW', 'PARK')}
js['OWN'] = _re.search(r'^const OWN_SRC = String\.raw`(.*)`$', tow_ts, _re.M).group(1)
check('tow.ts TOW matches fill-rules', js['TOW'] == rules['tow_match'], (js['TOW'], rules['tow_match']))
check('tow.ts UNTOW matches fill-rules', js['UNTOW'] == rules['untow_match'], (js['UNTOW'], rules['untow_match']))
check('tow.ts PARK matches fill-rules', js['PARK'] == rules['park_match'], (js['PARK'], rules['park_match']))
check('tow.ts OWN matches fill-rules', js['OWN'] == rules['own_power_match'], (js['OWN'], rules['own_power_match']))

# Field test 4, B5: dinner on a travel day that ends early; a check-in row for the stay's travelers; a drive for its
# people; F1: a leg the plan leaves too little time for is reported.
b = {'places': [lodge, shop, motel], 'accommodations': [{'id': 7, 'place_name': 'Motel', 'place_id': motel['id'], 'start_day_id': 1, 'end_day_id': 2, 'check_in': '15:00'}],
     'reservations': [{'id': 70, 'accommodation_id': '7.0', 'travelers': [{'user_id': 2}, {'user_id': 3}]}],
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-10-27', 'notes_items': [],
               'assignments': [stop('08:00', lodge, 'Load up', who=(2, 3)), stop('09:00', shop, 'Shop', who=(2, 3)),
                               stop('16:00', motel, 'Arrive at the motel', who=(2, 3))]},
              {'id': 2, 'day_number': 2, 'date': '2026-10-28', 'notes_items': [],
               'assignments': [stop('09:00', motel, 'Leave the motel', who=(2, 3))]}]}
api, res = run(b, {('Lodge', 'Shop'): (5400, 90000), ('Shop', 'Motel'): (3600, 60000)})
rows = dict((x, t) for t, x in auto_rows(b, 1))
check('dinner on a travel day that ends at 16:00', 'Dinner' in rows, rows)
ci = [x for x in api.added if x['text'].endswith('Check in: Motel')]
check('check-in row has the stay\'s travelers', ci and ci[0].get('rmp_people') == [2, 3], ci)
lv = [x for x in api.added if 'Leave for Motel' in x['text']]
check('drive row has its people', lv and lv[0].get('rmp_people') == [2, 3], lv)
check('leg too short for the drive is reported', any('Lodge' in t and 'Shop' in t for t in res.get('too_tight', [])), res)

# A trailer left on a lot is parked (Panel FT3 R1, Opus R1-2); hitching at the yard still tows.
_un = _re.compile(rules['untow_match'], _re.I); _tw = _re.compile(rules['tow_match'], _re.I); _pk = _re.compile(rules['park_match'], _re.I); _ow = _re.compile(rules['own_power_match'].replace('{car}', '141'), _re.I)
def _state(t):  # the order fill and the chips use
    return False if _un.search(t) else True if _tw.search(t) else False if (_pk.search(t) or _ow.search(t)) else None
for phrase in ['Arrive Domaine Le Riviera; trailer on the side lot, unload', 'Arrive Sudbury, trailer in the back lot, hitch lock on', 'Arrive Trois-Rivières; trailer by the light pole',
               'Drive 717 over, no trailer', 'Unhitch at service']:
    check(f'parked: {phrase}', _state(phrase) is False, phrase)
for phrase in ['Hitch the trailer, crew departs towing', 'Hitch trailer in the hotel lot, depart', 'Pick up the trailer at the storage yard, depart towing',
               "Tech, slot 10:20: 141 on Andrew's trailer", 'Depart Marquette towing',
               'Load 141 onto the trailer, depart', 'Leave the shop with the trailer', 'Truck and trailer leave', 'Hook up the trailer',
               'Trailer hooked up, lights checked', 'Drive the truck and trailer to the lodge', 'Drive the rally car onto the trailer, then depart towing', 'F-250 leaves for La Malbaie towing 141', 'Hitch up; Ram 2500 leaves for service towing 141',
               'Tow rig 250 leaves HQ with the trailer', '2500 departs with the trailer', 'Drive 141 onto the trailer, strap down', 'Drive the car onto the trailer', 'F-250 and trailer to La Malbaie', 'Go to service with the trailer', 'Arrive with the trailer', '141 on their trailer', 'Couple the trailer', 'Depart Kent with F-250 and trailer', "990 on the Burkes' trailer"]:
    check(f'towing: {phrase}', _state(phrase) is True, phrase)
for phrase in ['Park the truck and trailer at the hotel', 'Leave the truck and trailer at service; crew walk to HQ',
               'Leaving the truck and trailer at service', 'Leaves the truck and trailer at the hotel',
               '141 leaves HQ for the ceremonial start', 'Drive the rally car to parc ferme']:
    check(f'parked: {phrase}', _state(phrase) is False, phrase)
for phrase in ['141 unloaded beside the trailer: walk-around', 'Trailer inventory printed', 'Border: trailer inventory (2 copies)',
               'Wash the truck and trailer', 'Border: truck and trailer papers ready', 'Brakes and trailer tyres checked',
               'Unload tools with the trailer ramps', 'Dinner with the trailer crew', 'Passports for all four and the truck and trailer registrations',
               'F-250 leaves the shop', 'Ram 2500 leaves for service', 'Drive 90 min to the lodge', '250 leaves at 06:00']:  # not car 141: still towing (Opus R8-1)
    check(f'no change: {phrase}', _state(phrase) is None, phrase)
# With no car number in the title, no number ends the tow; "drive the rally car" still does (Opus R9-3).
check('tow.ts uses the same no-car fallback as fill', ('String.raw`' + rmp.OWN_NO_CAR + '`') in tow_ts)
_ow0 = _re.compile(rules['own_power_match'].replace('{car}', rmp.OWN_NO_CAR), _re.I)
for phrase, want in [('717 leaves HQ', False), ('Ram 2500 leaves for service', False), ('F-250 leaves the shop', False), ('Drive 90 min to Mattawa', False), ('Drive the rally car to parc ferme', True)]:
    check(f'own power without a car number: {phrase}', bool(_ow0.search(phrase)) is want, phrase)

# A dinner row for the refuel crew covers them only; the service crew still gets dinner, for its people (Sol, Astra).
b = {'places': [service, hq], 'reservations': [], 'accommodations': [],
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-10-31', 'notes_items': [{'id': 950, 'text': 'Dinner at Bataram refuel', 'time': '18:00', 'rmp_people': '[2]'}],
               'assignments': [stop('08:00', service, 'Service open', who=(2, 3)), stop('21:00', service, 'Service closes', who=(2, 3)),
                               stop('09:00', hq, 'Recce', who=(4,))]},
              {'id': 2, 'day_number': 2, 'date': '2026-11-01', 'notes_items': [], 'assignments': [stop('08:00', service, 'Service open', who=(2, 3))]}]}
api, res = run(b, {})
din = [x for x in api.added if x['text'].endswith(' Dinner')]
check('dinner for those the dinner row does not cover', din and sorted(din[0].get('rmp_people') or []) == [3, 4], din)

# Across a zone line the plan's time is real minutes (Panel FT3 R1, Sol): 08:00 Chicago to 09:20 Detroit is 20 min.
_x, _y = stop('08:00', lodge, 'Leave the shop', who=(2,)), stop('09:20', shop, 'Arrive', who=(2,))
b = {'places': [lodge, shop], 'reservations': [], 'accommodations': [],
     '_ics': f"BEGIN:VEVENT\r\nUID:trek-assign-{_x['id']}@trek\r\nDTSTART;TZID=America/Chicago:20261101T080000\r\nEND:VEVENT\r\n"
             f"BEGIN:VEVENT\r\nUID:trek-assign-{_y['id']}@trek\r\nDTSTART;TZID=America/Detroit:20261101T092000\r\nEND:VEVENT\r\n",
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-11-01', 'notes_items': [], 'assignments': [_x, _y]},
              {'id': 2, 'day_number': 2, 'date': '2026-11-02', 'notes_items': [], 'assignments': []}]}
api, res = run(b, {('Lodge', 'Shop'): (2400, 40000)})
check('cross-zone leg too tight is reported', any('leaves 20' in t for t in res.get('too_tight', [])), res.get('too_tight'))

# rmp track --from-venue: the old venue goes only when the stage now holds exactly that line (Panel FT3 R2, Astra).
class TrackFake:
    def __init__(self, store):
        self.places = [{'id': 1, 'name': 'Bataram', 'route_geometry': json.dumps([[1.0, 2.0], [1.1, 2.1]])},
                       {'id': 2, 'name': 'Track Segment 1', 'route_geometry': json.dumps([[47.6, -70.2, 0], [47.61, -70.21, 300], [47.62, -70.22, 0], [47.63, -70.23, 0]])}]
        self.store, self.deleted = store, []
    def call(self, method, path, body=None, **_):
        if method == 'GET' and path.endswith('/bundle'):
            return {'places': self.places, 'days': []}
        if method == 'GET' and '/collab/notes' in path:
            return {'notes': []}
        if method == 'GET':
            return [{'id': 1, 'title': 'Test'}]
        if method == 'PUT' and self.store:
            next(x for x in self.places if path.endswith(f"/places/{x['id']}"))['route_geometry'] = body['route_geometry']
        if method == 'DELETE':
            self.deleted.append(path)
for store in (False, True):
    api = TrackFake(store)
    try:
        with contextlib.redirect_stdout(io.StringIO()):
            rmp.cmd_track(api, SimpleNamespace(trip='1', venue='Bataram', clear=False, file=None, via=None, from_venue='2', dry_run=False, remove_source=True))
        ok = store
    except SystemExit:
        ok = not store
    check(f'track transfer {"stores and removes the source" if store else "on a stale read removes nothing"}',
          ok and (bool(api.deleted) == store), (store, api.deleted))
check('moved line loses its mostly-zero elevation', json.loads(TrackFake(True).places[1]['route_geometry']) and
      rmp.drop_flat_elevation(json.loads(TrackFake(True).places[1]['route_geometry']))[0] == [47.6, -70.2])

# Across the clock change: 23:30 Toronto on 31 Oct to 02:30 next morning is 240 real minutes (Panel FT3 R2, Astra).
check('night across fall-back counts 240 min', (rmp.rally(150) - 1410) + rmp.zone_offset('America/Toronto', '2026-10-31', 1410) - rmp.zone_offset('America/Toronto', '2026-10-31', rmp.rally(150)) == 240,
      (rmp.zone_offset('America/Toronto', '2026-10-31', 1410), rmp.zone_offset('America/Toronto', '2026-10-31', rmp.rally(150))))

# The free half of a split crew eats while the other half is busy (Panel FT3 R2, Astra).
b = {'places': [service, hq], 'reservations': [], 'accommodations': [],
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-10-31', 'notes_items': [{'id': 960, 'text': 'Dinner at the refuel', 'time': '19:00', 'rmp_people': '[3]'}],
               'assignments': [stop('08:00', service, 'Service open', who=(2, 3)), stop('16:00', hq, 'Refuel crew on duty', who=(3,)) | {'assignment_end_time': '21:00'},
                               stop('21:30', service, 'Service closes', who=(2, 3))]},
              {'id': 2, 'day_number': 2, 'date': '2026-11-01', 'notes_items': [], 'assignments': [stop('08:00', service, 'Service open', who=(2, 3))]}]}
api, res = run(b, {})
din = [x for x in api.added if x['text'].endswith(' Dinner')]
check('dinner for the free half while the others are busy', din and din[0].get('rmp_people') == [2], din)

# Someone else's departure doesn't state this leg (Panel FT3 R2, Sol).
_a, _b = stop('17:00', lodge, 'At the shop', who=(1,)), stop('20:00', motel, 'Arrive lodge', who=(1,))
b = {'places': [lodge, motel], 'reservations': [], 'accommodations': [],
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-10-30', 'notes_items': [{'id': 970, 'text': 'Depart for the airport', 'time': '19:00', 'rmp_people': '[2]'}],
               'assignments': [_a, _b]},
              {'id': 2, 'day_number': 2, 'date': '2026-10-31', 'notes_items': [], 'assignments': []}]}
api, res = run(b, {('Lodge', 'Motel'): (3600, 60000)})
check("another crew's departure leaves this leg its own Leave row", any('Leave for Motel' in x['text'] for x in api.added), api.added)

# One end's zone unknown (a stop a booking replaced): it takes the other end's, never UTC (Panel FT3 R2, Opus R2-2).
_x, _y = stop('08:00', lodge, 'At the shop', who=(2,)), stop('10:00', shop, 'Arrive', who=(2,))
b = {'places': [lodge, shop], 'reservations': [], 'accommodations': [],
     '_ics': f"BEGIN:VEVENT\r\nUID:trek-assign-{_x['id']}@trek\r\nDTSTART;TZID=America/Toronto:20261101T080000\r\nEND:VEVENT\r\n",
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-11-01', 'notes_items': [], 'assignments': [_x, _y]},
              {'id': 2, 'day_number': 2, 'date': '2026-11-02', 'notes_items': [], 'assignments': []}]}
api, res = run(b, {('Lodge', 'Shop'): (3600, 60000)})
lv = [x for x in api.added if 'Leave for Shop' in x['text']]
check('unknown zone at one end counts as the same zone', lv and lv[0]['time'] == '08:50' and not res.get('too_tight'), (lv, res.get('too_tight')))
# A stop with an end time is left when it ends.
_x = stop('10:25', lodge, 'Diesel and driver swap', who=(2,)) | {'assignment_end_time': '10:55'}
b = {'places': [lodge, shop], 'reservations': [], 'accommodations': [],
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-10-27', 'notes_items': [], 'assignments': [_x, stop('16:30', shop, 'Arrive Kanata', who=(2,))]},
              {'id': 2, 'day_number': 2, 'date': '2026-10-28', 'notes_items': [], 'assignments': []}]}
api, res = run(b, {('Lodge', 'Shop'): (18000, 400000)})
lv = [x for x in api.added if 'Leave for Shop' in x['text']]
check('leave a stop with an end time when it ends', lv and lv[0]['time'] == '10:55', lv)
api, res = run(b, {('Lodge', 'Shop'): (3600, 60000)})
lv = [x for x in api.added if 'Leave for Shop' in x['text']]
check('a stop that ended hours before the drive is not left at its end (Opus R5-2)', lv and lv[0]['time'] == '15:20', lv)

# No dinner row at all, one person busy through the window (or on a booking): the free one still eats (Astra R3).
b = {'places': [service, hq], 'accommodations': [],
     'reservations': [{'id': 80, 'title': 'Refuel crew at Bataram', 'type': 'other', 'reservation_time': '2026-10-31T16:00', 'reservation_end_time': '2026-10-31T21:00', 'travelers': [{'user_id': 3}]}],
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-10-31', 'notes_items': [],
               'assignments': [stop('08:00', service, 'Service open', who=(2, 3)), stop('21:30', service, 'Service closes', who=(2, 3))]},
              {'id': 2, 'day_number': 2, 'date': '2026-11-01', 'notes_items': [], 'assignments': [stop('08:00', service, 'Service open', who=(2, 3))]}]}
api, res = run(b, {})
din = [x for x in api.added if x['text'].endswith(' Dinner')]
check('dinner for the free person while the other is on a booking', din and any(x.get('rmp_people') == [2] for x in din), din)

# check --fix: a booking moved to a date before the trip loses both stale day links (Panel FT3 R3, Sol).
_b = {'days': [{'id': 1, 'date': '2026-10-26'}, {'id': 2, 'date': '2026-10-31'}],
      'reservations': [{'id': 5, 'type': 'other', 'reservation_time': '2026-10-20T09:00', 'reservation_end_time': '2026-10-20T10:00', 'day_id': 2, 'end_day_id': 2},
                       {'id': 6, 'type': 'other', 'reservation_time': '2026-10-20T09:00', 'reservation_end_time': '2026-10-20T10:00', 'day_id': None, 'end_day_id': 2},
                       {'id': 7, 'type': 'other', 'reservation_time': '2026-10-31T00:30', 'day_id': 2}]}
bad = {r['id']: r for r in rmp.misfiled_bookings(_b)}
_b2 = {'days': [{'id': 1, 'date': '2026-11-03'}], 'reservations': [{'id': 12, 'type': 'other', 'reservation_time': '2026-11-04T01:30', 'day_id': None}]}
check('in-trip booking on no day is filed', [r['_rally_day'] for r in rmp.misfiled_bookings(_b2)] == [1], rmp.misfiled_bookings(_b2))
check('off-trip booking with stale start and end links is repaired', 5 in bad and 6 in bad and bad[6]['_clear_end'], sorted(bad))
# P9 R1 (Sol 3, Neon 2): a connection's legs follow the server's 04:00 filing: Tue 03:15 on Monday's night, Tue 09:00 on no day.
_lfids = {'2026-11-08': 8, '2026-11-09': 9}
_lf = lambda arr_day, arr_time: {'type': 'flight', 'metadata': {'legs': [
    {'from': 'MQT', 'to': 'MSP', 'dep_date': '2026-11-09', 'dep_time': '22:00', 'dep_day_id': 9, 'arr_date': '2026-11-09', 'arr_time': '23:10', 'arr_day_id': 9},
    {'from': 'MSP', 'to': 'PDX', 'dep_date': '2026-11-10', 'dep_time': '00:50', 'dep_day_id': 9, 'arr_date': '2026-11-10', 'arr_time': arr_time, 'arr_day_id': arr_day}]}}
check('leg filing: Tue 03:15 on Monday, Tue 09:00 on no day', rmp.leg_filing_problems(_lf(9, '03:15'), _lfids) == [] and rmp.leg_filing_problems(_lf(None, '09:00'), _lfids) == [],
      (rmp.leg_filing_problems(_lf(9, '03:15'), _lfids), rmp.leg_filing_problems(_lf(None, '09:00'), _lfids)))
check('leg filing: Tue 09:00 left on Monday is flagged', len(rmp.leg_filing_problems(_lf(9, '09:00'), _lfids)) == 1 and 'no day' in rmp.leg_filing_problems(_lf(9, '09:00'), _lfids)[0],
      rmp.leg_filing_problems(_lf(9, '09:00'), _lfids))
# P9 R2 (Sol 3, Opus 1): a Rental returned before its pickup, by instants in each end's zone.
_car = lambda st, en, zf=None, zt=None: {'type': 'car', 'reservation_time': st, 'reservation_end_time': en, 'endpoints': [{'role': 'from', 'timezone': zf}, {'role': 'to', 'timezone': zt}]}
check('rental order: 10:59 PT → 11:45 MT the same day is flagged with zones', rmp.rental_order_problem(_car('2026-11-09T10:59', '2026-11-09T11:45', 'America/Los_Angeles', 'America/Boise')) is not None)
check('rental order: 10:59 PT → 12:30 MT passes', rmp.rental_order_problem(_car('2026-11-09T10:59', '2026-11-09T12:30', 'America/Los_Angeles', 'America/Boise')) is None)
check('rental order: Mon 21:00 → Mon 03:30 is flagged without zones', rmp.rental_order_problem(_car('2026-11-09T21:00', '2026-11-09T03:30')) is not None)
check('rental order: Mon 21:00 → Tue 03:30 passes; a partial record is not judged', rmp.rental_order_problem(_car('2026-11-09T21:00', '2026-11-10T03:30')) is None and rmp.rental_order_problem(_car('2026-11-09T21:00', '03:30')) is None)
# P9 R3 (Sol 3, Opus 3): coordinate-only ends (timezone null, as the editors save them) take the export's zones.
_car0 = dict(_car('2026-11-09T10:59', '2026-11-09T11:45'), id=77)
check('rental order: zone-less ends are judged by the export zones', rmp.rental_order_problem(_car0) is None
      and rmp.rental_order_problem(_car0, {(77, 'pickup'): 'America/Los_Angeles', (77, 'dropoff'): 'America/Boise'}) is not None)
class _Ics:
    def call(self, m, p, b=None, raw=False, **_):
        return ('BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:trek-pickup-77@trek\r\nDTSTART;TZID=America/Los_Angeles:20261109T105900\r\nEND:VEVENT\r\n'
                'BEGIN:VEVENT\r\nUID:trek-dropoff-77@trek\r\nDTSTART;TZID=America/Boise:20261109T114500\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n')
check('rental zones read from the export', rmp.booking_end_zones(_Ics(), 1) == {(77, 'pickup'): 'America/Los_Angeles', (77, 'dropoff'): 'America/Boise'}, rmp.booking_end_zones(_Ics(), 1))
# P9 R3 (Opus 5): a leftover workaround track venue at a stage pin that has its own line is named.
_tb = {'places': [{'id': 5, 'name': 'Bataram', 'lat': 47.1, 'lng': -70.2, 'route_geometry': '[[47.1,-70.2]]'}, {'id': 68, 'name': 'Bataram track · SS5/12 (organiser KMZ)', 'lat': 47.1, 'lng': -70.2, 'route_geometry': '[[47.1,-70.2]]'}],
       'days': [{'assignments': [{'place_id': 5}]}]}
# P9 R4 (Opus 6): check --fix writes the leg filing ids its warning computes; (Opus 7) the rental line names the zones.
_fx = rmp.fixed_leg_ids(_lf(9, '09:00'), _lfids)
check('fixed_leg_ids: a Tue 09:00 leg end left on Monday is set to no day', _fx is not None and _fx['legs'][1]['arr_day_id'] is None and _fx['legs'][1]['dep_day_id'] == 9, _fx)
check('fixed_leg_ids: nothing to fix', rmp.fixed_leg_ids(_lf(None, '09:00'), _lfids) is None)
check('rental line names its zones', '(= 10:45 PST)' in (rmp.rental_order_problem(_car('2026-11-09T10:59', '2026-11-09T11:45', 'America/Los_Angeles', 'America/Boise')) or ''),
      rmp.rental_order_problem(_car('2026-11-09T10:59', '2026-11-09T11:45', 'America/Los_Angeles', 'America/Boise')))
check('duplicate workaround track venue named', len(rmp.duplicate_track_venues(_tb)) == 1 and '#68' in rmp.duplicate_track_venues(_tb)[0], rmp.duplicate_track_venues(_tb))
check('no duplicate when the venue is the only line', rmp.duplicate_track_venues({**_tb, 'places': [dict(_tb['places'][0], route_geometry=None), _tb['places'][1]]}) == [])
class _Put:
    def __init__(self): self.puts = []
    def call(self, m, p, b=None, **_): self.puts.append(b)
_p = _Put(); rmp.refile_bookings(_p, 1, [bad[5], bad[6]])
check('refile clears both links', all(x['day_id'] is None and x.get('end_day_id', 'x') is None for x in _p.puts), _p.puts)
# P7 R2 (Opus 5, Sol 5): check names the end that is filed wrong, with its own date.
_bw = {'days': [{'id': 1, 'date': '2026-11-06'}, {'id': 3, 'date': '2026-11-08'}, {'id': 4, 'date': '2026-11-09'}],
       'reservations': [{'id': 12, 'type': 'car', 'title': 'Hertz', 'reservation_time': '2026-11-06T10:30', 'reservation_end_time': '2026-11-09T03:15', 'day_id': 1, 'end_day_id': 4}]}
_wl = rmp.wrong_day_line(rmp.misfiled_bookings(_bw)[0], _bw)
check('WRONG DAY names the misfiled return, not the pickup date', 'ends 2026-11-09 03:15 (rally day 2026-11-08) but is filed under 2026-11-09' in _wl and 'starts' not in _wl, _wl)

# Arriving 02:10 CST on the fall-back night after 30 min + 10 buffer is leaving 01:30, flagged (Panel FT3 R3, Sol).
_x, _y = stop('00:50', lodge, 'Late service', who=(2,)), stop('02:10', shop, 'Arrive', who=(2,))
b = {'places': [lodge, shop], 'reservations': [], 'accommodations': [],
     '_ics': f"BEGIN:VEVENT\r\nUID:trek-assign-{_x['id']}@trek\r\nDTSTART;TZID=America/Chicago:20261101T005000\r\nEND:VEVENT\r\n"
             f"BEGIN:VEVENT\r\nUID:trek-assign-{_y['id']}@trek\r\nDTSTART;TZID=America/Chicago:20261101T021000\r\nEND:VEVENT\r\n",
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-10-31', 'notes_items': [], 'assignments': [_x, _y]},
              {'id': 2, 'day_number': 2, 'date': '2026-11-01', 'notes_items': [], 'assignments': []}]}
api, res = run(b, {('Lodge', 'Shop'): (1800, 30000)})
lv = [x for x in api.added if 'Leave for Shop' in x['text']]
check('fall-back departure in the repeated hour is not written, and is reported as the second 01:30', not lv and any('second 01:30' in t for t in res.get('too_tight', [])), (lv, res.get('too_tight')))

# Person 2's appointment between person 1's two stops doesn't hide person 1's drive (Panel FT3 R3, Sol).
b = {'places': [lodge, shop, motel], 'reservations': [], 'accommodations': [],
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-10-30', 'notes_items': [],
               'assignments': [stop('16:00', lodge, 'At the shop', who=(1,)), stop('18:00', shop, 'Dentist', who=(2,)), stop('20:00', motel, 'Arrive lodge', who=(1,))]},
              {'id': 2, 'day_number': 2, 'date': '2026-10-31', 'notes_items': [], 'assignments': []}]}
api, res = run(b, {('Lodge', 'Motel'): (3600, 60000)})
check("each crew's own next stop makes the leg", any('Leave for Motel' in x['text'] and x.get('rmp_people') == [1] for x in api.added), api.added)

# A row partway through a leg that leaves the trailer behind counts for that leg (Panel FT3 R3, Opus R3-1).
b = {'places': [lodge, motel], 'reservations': [], 'accommodations': [],
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-10-30', 'notes_items': [{'id': 980, 'text': 'Crew truck only; the trailer stays at service', 'time': '20:40'}],
               'assignments': [stop('08:00', lodge, 'Depart towing', who=(1,)), stop('19:30', lodge, 'Ceremonial start', who=(1,)), stop('21:00', motel, 'Riviera', who=(1,))]},
              {'id': 2, 'day_number': 2, 'date': '2026-10-31', 'notes_items': [], 'assignments': []}]}
api, res = run(b, {('Lodge', 'Motel'): (660, 6000)})
legs = [x['text'] for x in api.added if 'Leave for Motel' in x['text']]
check('trailer left behind mid-leg: not towing', legs and all('towing' not in t for t in legs), legs)

# From a shared stop each person goes on to their own next stop (Panel FT3 R4, Astra).
b = {'places': [lodge, shop, motel], 'reservations': [], 'accommodations': [],
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-10-30', 'notes_items': [],
               'assignments': [stop('16:00', lodge, 'At the lodge', who=(1, 2)), stop('18:00', shop, 'Shop', who=(2,)), stop('20:00', motel, 'Motel', who=(1,))]},
              {'id': 2, 'day_number': 2, 'date': '2026-10-31', 'notes_items': [], 'assignments': []}]}
api, res = run(b, {('Lodge', 'Shop'): (2400, 30000), ('Lodge', 'Motel'): (3600, 50000)})
got = {x['text'].split(' (')[0][2:]: x.get('rmp_people') for x in api.added if 'Leave for' in x['text']}
check('split from a shared stop: both legs, each with its person', got.get('Leave for Shop') == [2] and got.get('Leave for Motel') == [1], got)
# The same drive at two times for two crews keeps each crew's people (Panel FT3 R4, Astra).
b = {'places': [lodge, shop], 'reservations': [], 'accommodations': [],
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-10-30', 'notes_items': [],
               'assignments': [stop('08:00', lodge, 'Lodge', who=(1,)), stop('10:00', shop, 'Shop', who=(1,)),
                               stop('14:00', lodge, 'Lodge', who=(2,)), stop('16:00', shop, 'Shop', who=(2,))]},
              {'id': 2, 'day_number': 2, 'date': '2026-10-31', 'notes_items': [], 'assignments': []}]}
api, res = run(b, {('Lodge', 'Shop'): (2400, 30000)})
got = sorted((x['time'], x.get('rmp_people')) for x in api.added if 'Leave for Shop' in x['text'])
check('repeated drive keeps each run its own people', got == [('09:10', [1]), ('15:10', [2])], got)

# An October start with a November end that lost its end link gets it back; the start stays on no day (Sol R4).
_b3 = {'days': [{'id': 1, 'date': '2026-10-31'}, {'id': 2, 'date': '2026-11-01'}],
       'reservations': [{'id': 8, 'type': 'other', 'reservation_time': '2026-10-20T09:00', 'reservation_end_time': '2026-11-01T10:00', 'day_id': None, 'end_day_id': None}]}
bad = rmp.misfiled_bookings(_b3)
_p = _Put(); rmp.refile_bookings(_p, 1, bad)
check('dated end in the trip with no link is filed; start stays off the plan', _p.puts and _p.puts[0]['day_id'] is None and _p.puts[0].get('end_day_id') == 2, _p.puts)

# No ⚙ meal for the drivers between their competitive controls, even when a crew-only booking spans the day
# (Panel FT3 R4, Opus R4-1).
b = {'places': [service, hq], 'accommodations': [],
     'reservations': [{'id': 90, 'title': 'Service space', 'type': 'parking', 'reservation_time': '2026-10-30T06:30', 'reservation_end_time': '2026-11-01T15:00', 'travelers': [{'user_id': 3}]}],
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-10-31', 'notes_items': [],
               'assignments': [stop('07:48', service, 'MTC 0 out', who=(1,)), stop('11:58', hq, 'TC5 SS5 start', who=(1,)), stop('13:12', service, 'Service 2 in', who=(1,)),
                               stop('13:42', service, 'Service 2 out', who=(1,)), stop('18:04', hq, 'SS11 start', who=(1,)), stop('19:26', hq, 'TC12 refuel', who=(1,)),
                               stop('20:50', service, 'Drivers eat in Service 4 (dinner)', who=(1,)), stop('07:00', service, 'Service crew in', who=(3,))]},
              {'id': 2, 'day_number': 2, 'date': '2026-11-01', 'notes_items': [], 'assignments': [stop('08:00', service, 'Service', who=(1, 3))]}]}
api, res = run(b, {})
meals = [(x['time'], x['text'][2:], x.get('rmp_people')) for x in api.added if x['text'][2:] in ('Lunch', 'Dinner')]
check('no ⚙ meal for drivers between controls', not any(p and 1 in p for _, _, p in meals) and not any(t in ('12:30', '18:30') and not p for t, _, p in meals), meals)

# A departure moved to the crew's later note is checked again (Panel FT3 R5, Astra).
b = {'places': [lodge, shop], 'reservations': [], 'accommodations': [],
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-10-30', 'notes_items': [{'id': 990, 'text': 'Radio check', 'time': '13:50', 'rmp_people': '[1]'}],
               'assignments': [stop('08:00', lodge, 'Lodge', who=(1,)), stop('14:00', shop, 'Shop', who=(1,))]},
              {'id': 2, 'day_number': 2, 'date': '2026-10-31', 'notes_items': [], 'assignments': []}]}
api, res = run(b, {('Lodge', 'Shop'): (3600, 50000)})
check('a crew row after the latest departure is reported, the departure kept on time', any(x['time'] == '12:50' for x in api.added if 'Leave for Shop' in x['text'])
      and any('13:50 is after the last time they can leave' in t for t in res.get('too_tight', [])), (api.added, res.get('too_tight')))
_x, _y = stop('23:30', lodge, 'Lodge', who=(1,)), stop('02:30', shop, 'Arrive', who=(1,))
b = {'places': [lodge, shop], 'reservations': [], 'accommodations': [],
     '_ics': f"BEGIN:VEVENT\r\nUID:trek-assign-{_x['id']}@trek\r\nDTSTART;TZID=America/Toronto:20261031T233000\r\nEND:VEVENT\r\n"
             f"BEGIN:VEVENT\r\nUID:trek-assign-{_y['id']}@trek\r\nDTSTART;TZID=America/Toronto:20261101T023000\r\nEND:VEVENT\r\n",
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-10-31', 'notes_items': [{'id': 991, 'text': 'Load the car', 'time': '01:25', 'rmp_people': '[1]'}],
               'assignments': [_x, _y]},
              {'id': 2, 'day_number': 2, 'date': '2026-11-01', 'notes_items': [], 'assignments': []}]}
api, res = run(b, {('Lodge', 'Shop'): (9000, 150000)})
check('a note on the road after the latest departure moves nothing (Opus R5-1)', any(x['time'] == '00:50' for x in api.added if 'Leave for Shop' in x['text'])
      and any('after the last time they can leave' in t for t in res.get('too_tight', [])), (api.added, res.get('too_tight')))

# After a shared competitive control the crew splits: each is busy through their own next control (Astra R5).
b = {'places': [service, hq], 'reservations': [], 'accommodations': [],
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-10-31', 'notes_items': [],
               'assignments': [stop('08:00', service, 'Service open', who=(1, 2)), stop('09:30', hq, 'SS1 start', who=(1, 2)), stop('10:00', hq, 'TC2', who=(2,)),
                               stop('15:00', hq, 'TC3', who=(1,)), stop('20:00', service, 'Service closes', who=(1, 2))]},
              {'id': 2, 'day_number': 2, 'date': '2026-11-01', 'notes_items': [], 'assignments': [stop('08:00', service, 'Service', who=(1, 2))]}]}
api, res = run(b, {})
lunch = [(x['time'], x.get('rmp_people')) for x in api.added if x['text'].endswith(' Lunch')]
check('no team lunch while one person is still competing; the free one eats', lunch and all(p == [2] for _, p in lunch), lunch)

# An unassigned control between two of a crew's stops is a barrier; an unassigned row is no one's departure (Sol R5).
b = {'places': [hq, lodge, service], 'reservations': [], 'accommodations': [],
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-10-31', 'notes_items': [],
               'assignments': [stop('09:00', hq, 'HQ', who=(1,)), stop('12:00', service, 'TC5', who=()), stop('18:00', lodge, 'Lodge', who=(1,)),
                               stop('19:00', service, 'Service park opens', who=()), stop('22:00', hq, 'HQ late', who=(2,))]},
              {'id': 2, 'day_number': 2, 'date': '2026-11-01', 'notes_items': [], 'assignments': []}]}
api, res = run(b, {('HQ', 'Lodge'): (3600, 50000), ('Service', 'HQ'): (3600, 50000)})
legs = [x['text'] for x in api.added if 'Leave for' in x['text']]
check('no leg across an unassigned control, none from an unassigned row', not legs, legs)
# A booking with an undated start and a dated end gets its end filed (Sol R5).
_b4 = {'days': [{'id': 1, 'date': '2026-10-31'}], 'reservations': [{'id': 13, 'type': 'other', 'reservation_time': '09:00', 'reservation_end_time': '2026-10-31T10:00', 'day_id': 1, 'end_day_id': None}]}
bad = rmp.misfiled_bookings(_b4)
_p = _Put(); rmp.refile_bookings(_p, 1, bad)
check('end-only booking gets its end day, start link kept', _p.puts and _p.puts[0]['day_id'] == 1 and _p.puts[0].get('end_day_id') == 1, _p.puts)

# Opus R5-1: lunch on the way doesn't hold a long tow back; a note before the latest departure still does.
b = {'places': [lodge, shop], 'reservations': [], 'accommodations': [],
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-10-27', 'notes_items': [{'id': 995, 'text': 'Lunch at Pembroke', 'time': '12:15', 'rmp_people': '[1]'},
                                                                              {'id': 996, 'text': 'Call the hotel', 'time': '11:00', 'rmp_people': '[1]'}],
               'assignments': [stop('10:25', lodge, 'Diesel and driver swap', who=(1,)) | {'assignment_end_time': '10:55'}, stop('16:30', shop, 'Arrive Kanata', who=(1,))]},
              {'id': 2, 'day_number': 2, 'date': '2026-10-28', 'notes_items': [], 'assignments': []}]}
api, res = run(b, {('Lodge', 'Shop'): (17340, 400000)})
lv = [x['time'] for x in api.added if 'Leave for Shop' in x['text']]
check('a long tow leaves after the call, not after lunch on the road', lv == ['11:00'], (lv, res.get('too_tight')))

# The service crew's TC-coded service rows don't cost them their lunch (Opus R5-4).
b = {'places': [service], 'reservations': [], 'accommodations': [],
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-10-31', 'notes_items': [],
               'assignments': [stop('08:00', service, 'TC3A Service A (crew)', who=(3,)), stop('15:00', service, 'TC3B Service A (crew)', who=(3,))]},
              {'id': 2, 'day_number': 2, 'date': '2026-11-01', 'notes_items': [], 'assignments': [stop('08:00', service, 'Service', who=(3,))]}]}
api, res = run(b, {})
check('crew with TC-coded service rows still get lunch', any(x['text'].endswith(' Lunch') for x in api.added), api.added)

# Golden replay of field test 4's finished car plan (Rallye de Charlevoix 2026, car 141; names replaced by roles):
# every ⚙ row fill writes, checked against tools/fixtures/charlevoix-car141.golden.json, so a fill rule change shows
# its effect on a real plan (Panel FT3 R5, Opus). Drive times: straight line × 1.25 at 80 km/h. To accept a reviewed
# change: RMP_GOLDEN_WRITE=1 python3 tools/test_fill.py
import copy, os as _os
_fx = pathlib.Path(__file__).parent / 'fixtures'
_plan = json.loads((_fx / 'charlevoix-car141.json').read_text())
def _drive(a, b_):
    km = rmp.track_km([[float(a['lat']), float(a['lng'])], [float(b_['lat']), float(b_['lng'])]]) * 1.25
    return (km / 80 * 3600, km * 1000) if km > 0.05 else None
rmp.drive = _drive
_g = copy.deepcopy(_plan)
api = Fake(_g)
with contextlib.redirect_stdout(io.StringIO()):
    rmp.cmd_fill(api, SimpleNamespace(trip='1', rules=None, allow_partial=False, side_trips=False))
# Each row's people read from its own day's saved note (Panel FT3 R6, Sol: not matched by time and text across days).
_golden = sorted([d['date'], x['time'], x['text'], sorted(rmp.note_people(x)) or None]
                 for d in _g['days'] for x in d.get('notes_items', []) if str(x.get('text', '')).startswith(AUTO))
_gf = _fx / 'charlevoix-car141.golden.json'
if _os.environ.get('RMP_GOLDEN_WRITE'):
    _gf.write_text(json.dumps(_golden, ensure_ascii=False, indent=0) + '\n')
check('golden: run-4 car plan ⚙ rows unchanged', _gf.exists() and json.loads(_gf.read_text()) == json.loads(json.dumps(_golden)),
      [r for r in _golden if r not in (json.loads(_gf.read_text()) if _gf.exists() else [])][:6])
_tue = [r for r in _golden if r[0] == '2026-10-27' and 'Leave for Brookstreet' in r[2]]
check('golden: Tuesday tow leaves Mattawa when the stop ends (10:55)', _tue and _tue[0][1] == '10:55', _tue)
_drivers = {m['id'] for m in _plan['members'] if m['username'] in ('Driver', 'Co-driver')}
_sat = [r for r in _golden if r[0] == '2026-10-31' and r[2][2:] in ('Lunch', 'Dinner') and (not r[3] or set(r[3]) & _drivers)]
check('golden: no ⚙ meal for the drivers on the rally Saturday', not _sat, _sat)
api2 = Fake(_g)
with contextlib.redirect_stdout(io.StringIO()):
    rmp.cmd_fill(api2, SimpleNamespace(trip='1', rules=None, allow_partial=False, side_trips=False))
check('golden: a second fill writes nothing (no POST, PUT or DELETE)', getattr(api2, 'writes', 0) == 0, (getattr(api2, 'writes', 0), api2.added[:3]))

# A stop written as "08:00 (CST)" is exported in UTC; fill still knows it is Central (Panel FT3 R6, Astra).
_x, _y = stop('08:00', lodge, 'Leave the lodge 08:00 (CST)', who=(2,)), stop('10:00', shop, 'Arrive', who=(2,))
b = {'places': [lodge, shop], 'reservations': [], 'accommodations': [],
     '_ics': f"BEGIN:VEVENT\r\nUID:trek-assign-{_x['id']}@trek\r\nDTSTART:20261101T140000Z\r\nEND:VEVENT\r\n"
             f"BEGIN:VEVENT\r\nUID:trek-assign-{_y['id']}@trek\r\nDTSTART;TZID=America/Detroit:20261101T100000\r\nEND:VEVENT\r\n",
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-11-01', 'notes_items': [], 'assignments': [_x, _y]},
              {'id': 2, 'day_number': 2, 'date': '2026-11-02', 'notes_items': [], 'assignments': []}]}
api, res = run(b, {('Lodge', 'Shop'): (5400, 60000)})
check('a written-offset origin keeps its zone in the drive check', any('leaves 60' in t for t in res.get('too_tight', [])), res.get('too_tight'))

# A note that leaves the drive but not all of the margin says so, not "no longer fits" (Astra R6).
b = {'places': [lodge, shop], 'reservations': [], 'accommodations': [],
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-10-30', 'notes_items': [{'id': 997, 'text': 'Radio check', 'time': '12:55', 'rmp_people': '[1]'}],
               'assignments': [stop('08:00', lodge, 'Lodge', who=(1,)), stop('14:00', shop, 'Shop', who=(1,))]},
              {'id': 2, 'day_number': 2, 'date': '2026-10-31', 'notes_items': [], 'assignments': []}]}
api, res = run(b, {('Lodge', 'Shop'): (3600, 50000)})
check('a row within the margin moves the departure and says the margin is short (Astra R6, Sol R6)', any(x['time'] == '12:55' for x in api.added if 'Leave for Shop' in x['text'])
      and any('leaves 65 min' in t and '5 of the 10 min margin' in t for t in res.get('too_tight', [])), (api.added, res.get('too_tight')))

# A tagged origin exported in UTC still carries its zone (X-RMP-TZID): the leg is worked in Chicago time, and the
# departure the repeated hour needs (the second 01:30) is reported with its abbreviation, not saved as 02:30 (Sol R7).
_x, _y = stop('01:10', lodge, 'Release 01:10 (CDT)', who=(2,)), stop('02:10', shop, 'Arrive 02:10 (CST)', who=(2,))
b = {'places': [lodge, shop], 'reservations': [], 'accommodations': [],
     '_ics': f"BEGIN:VEVENT\r\nUID:trek-assign-{_x['id']}@trek\r\nDTSTART:20261101T061000Z\r\nX-RMP-TZID:America/Chicago\r\nEND:VEVENT\r\n"
             f"BEGIN:VEVENT\r\nUID:trek-assign-{_y['id']}@trek\r\nDTSTART:20261101T081000Z\r\nX-RMP-TZID:America/Chicago\r\nEND:VEVENT\r\n",
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-10-31', 'notes_items': [], 'assignments': [_x, _y]},
              {'id': 2, 'day_number': 2, 'date': '2026-11-01', 'notes_items': [], 'assignments': []}]}
api, res = run(b, {('Lodge', 'Shop'): (1800, 30000)})
check('tagged UTC origin keeps its zone; the second 01:30 is reported, not saved as 02:30',
      not any('Leave for Shop' in x['text'] for x in api.added) and any('second 01:30' in t and '(CST)' in t for t in res.get('too_tight', [])), (api.added, res.get('too_tight')))

# A day with an everyone row is not one group: wake stays everyone's (Opus R7-4).
b = {'places': [hq], 'reservations': [], 'accommodations': [],
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-10-30', 'notes_items': [{'id': 999, 'text': 'Team briefing', 'time': '07:30'}],
               'assignments': [stop('09:00', hq, 'Recce', who=(2, 3))]},
              {'id': 2, 'day_number': 2, 'date': '2026-10-31', 'notes_items': [], 'assignments': [stop('09:00', hq, 'Recce', who=(2, 3))]}]}
api, res = run(b, {})
wk = [x for x in api.added if x['text'].endswith('Wake up') and x['time'] < '09:00']
check('wake stays everyone\'s on a day with an everyone row', wk and not wk[0].get('rmp_people'), wk)

# Sol R8: a tagged arrival "01:10 (CST)" is 07:10Z. A stated 00:40 departure leaves 90 minutes, so an 80-minute drive
# fits; the computed departure for 30+10 minutes is the first 01:30 (CDT), reported, not saved as 00:30.
_x, _y = stop('00:00', lodge, 'Late service', who=(2,)), stop('01:10', shop, 'Arrive 01:10 (CST)', who=(2,))
_ics = (f"BEGIN:VEVENT\r\nUID:trek-assign-{_x['id']}@trek\r\nDTSTART;TZID=America/Chicago:20261101T000000\r\nEND:VEVENT\r\n"
        f"BEGIN:VEVENT\r\nUID:trek-assign-{_y['id']}@trek\r\nDTSTART:20261101T071000Z\r\nX-RMP-TZID:America/Chicago\r\nEND:VEVENT\r\n")
b = {'places': [lodge, shop], 'reservations': [], 'accommodations': [], '_ics': _ics,
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-10-31', 'notes_items': [{'id': 1001, 'text': 'Depart for the shop', 'time': '00:40', 'rmp_people': '[2]'}], 'assignments': [_x, _y]},
              {'id': 2, 'day_number': 2, 'date': '2026-11-01', 'notes_items': [], 'assignments': []}]}
api, res = run(b, {('Lodge', 'Shop'): (4800, 60000)})
check('tagged CST arrival: a stated 00:40 departure leaves 90 min for an 80 min drive', not any('the plan leaves' in t for t in res.get('too_tight', [])), res.get('too_tight'))
b['days'][0]['notes_items'] = []
api, res = run(b, {('Lodge', 'Shop'): (1800, 30000)})
check('tagged CST arrival: the computed departure is the first 01:30 (CDT), reported', not any('Leave for Shop' in x['text'] for x in api.added)
      and any('first 01:30' in t and '(CDT)' in t for t in res.get('too_tight', [])), (api.added, res.get('too_tight')))

# Sol R9: a service "01:50 CDT to 01:35 CST" ends at 07:35Z; arriving 02:10 CST (08:10Z) leaves 35 real minutes, so a
# 50-minute drive is reported (it read the end clock 01:35 as before the start and drove from 01:50). 30 minutes fits.
_x = stop('01:50', lodge, 'Trailer service 01:50 CDT to 01:35 CST', who=(2,)); _x['assignment_end_time'] = '01:35'
_y = stop('02:10', shop, 'Unload', who=(2,))
_ics = (f"BEGIN:VEVENT\r\nUID:trek-assign-{_x['id']}@trek\r\nDTSTART:20261101T065000Z\r\nDTEND:20261101T073500Z\r\nX-RMP-TZID:America/Chicago\r\nEND:VEVENT\r\n"
        f"BEGIN:VEVENT\r\nUID:trek-assign-{_y['id']}@trek\r\nDTSTART;TZID=America/Chicago:20261101T021000\r\nEND:VEVENT\r\n")
b = {'places': [lodge, shop], 'reservations': [], 'accommodations': [], '_ics': _ics,
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-10-31', 'notes_items': [], 'assignments': [_x, _y]},
              {'id': 2, 'day_number': 2, 'date': '2026-11-01', 'notes_items': [], 'assignments': []}]}
api, res = run(b, {('Lodge', 'Shop'): (3000, 40000)})
check('service ending at the second 01:35: a 50 min drive in 35 real minutes is reported', any('(end)' in t and 'leaves 35' in t for t in res.get('too_tight', [])), res.get('too_tight'))
api, res = run(b, {('Lodge', 'Shop'): (1800, 30000)})
check('service ending at the second 01:35: a 30 min drive fits', not any('(end)' in t for t in res.get('too_tight', [])), res.get('too_tight'))

# ── Field test 5 (Nagle RallySprint, car 669; names replaced by roles) ──────────────────────────────────────────────
mqt = {'id': 60, 'lat': 46.3536, 'lng': -87.3954, 'name': 'MQT airport'}
pdx = {'id': 61, 'lat': 45.5871, 'lng': -122.5928, 'name': 'PDX airport'}
fred = {'id': 62, 'lat': 45.75, 'lng': -122.87, 'name': 'Fred Meyer'}
inn = {'id': 63, 'lat': 45.8522, 'lng': -122.8302, 'name': 'Inn'}
svc = {'id': 64, 'lat': 45.8505, 'lng': -122.81, 'name': 'Service park'}
biggs = {'id': 65, 'lat': 45.6683, 'lng': -120.8341, 'name': 'Biggs'}
rrc = {'id': 66, 'lat': 46.5436, 'lng': -87.3954, 'name': 'RRC shop'}


def run_err(bundle, drives=None, drive_fn=None):
    """run(), also returning what fill printed on stderr (TOO TIGHT, DISMISSED)."""
    rmp.drive = drive_fn or (lambda a, c: (drives or {}).get((a['name'], c['name'])))
    api = Fake(bundle)
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        rmp.cmd_fill(api, SimpleNamespace(trip='1', rules=None, allow_partial=False, side_trips=False))
    return api, json.loads(out.getvalue().strip().splitlines()[-1]), err.getvalue()


def auto_people(bundle, day_id):
    d = next(d for d in bundle['days'] if d['id'] == day_id)
    return [(n['time'], n['text'][2:], sorted(rmp.note_people(n))) for n in d.get('notes_items', []) if n['text'].startswith(AUTO)]


# B3: "Leave for PDX 03:15" (+1) on Sunday's plan day. The flyers' wake-up goes before it on Sunday, their bed before
# that; the tow crew sleeps until Monday's wake-up, and Monday has no "03:00" wake-up (it would read as Tuesday).
def b3_bundle():
    return {'places': [svc, inn, pdx, biggs], 'reservations': [], 'accommodations': [],
            'days': [{'id': 1, 'day_number': 1, 'date': '2026-11-08', 'notes_items': [],
                      'assignments': [stop('18:45', svc, 'Pack down: car on the trailer', who=(1, 2, 3)),
                                      stop('03:15', inn, 'Leave for PDX (key cards in the express box)', who=(1, 2))]},
                     {'id': 2, 'day_number': 2, 'date': '2026-11-09', 'notes_items': [],
                      'assignments': [stop('04:00', pdx, 'Return the rental', who=(1, 2)),
                                      stop('07:00', inn, 'Tow home: check straps after 10 miles', who=(3,)),
                                      stop('09:45', biggs, 'Fuel and coffee', who=(3,))]}]}
b = b3_bundle()
api, res, err = run_err(b, {('Inn', 'Biggs'): (9000, 200000)})
sun, mon = auto_people(b, 1), auto_people(b, 2)
wk = [r for r in sun if r[1] == 'Wake up' and (r[2] or r[0] < '04:00')]
check('B3: flyers wake up on Sunday before the 03:15 departure', wk == [('02:15', 'Wake up', [1, 2])], sun)
beds = [r for r in sun if r[1].startswith('Bed')]
fly_bed = [r for r in beds if r[2] == [1, 2]]
check('B3: flyers go to bed before their wake-up, never after the departure',
      len(fly_bed) == 1 and rmp.rally(rmp.mins(fly_bed[0][0])) < rmp.rally(rmp.mins('02:15')) and fly_bed[0][1] == 'Bed (up at 02:15)', beds)
check('B3: the tow crew\'s bed is for the next morning\'s wake-up', any(r[2] == [3] and r[0] == '22:00' for r in beds), beds)
check('B3: Monday\'s wake-up is the tow crew\'s, not a 03:00 that reads as Tuesday',
      [r for r in mon if r[1] == 'Wake up'] == [('06:00', 'Wake up', [3])] and not any(r[1] == 'Wake up' for r in sun if r[0] < '04:00' and r[0] != '02:15'), (sun, mon))
check('B3: Monday breakfast is the tow crew\'s, before they leave at 07:00 (B6)',
      [r for r in mon if r[1] == 'Breakfast'] == [('06:30', 'Breakfast', [3])], mon)
api2, res2, _ = run_err(b, {('Inn', 'Biggs'): (9000, 200000)})
check('B3: a second fill writes nothing', getattr(api2, 'writes', 0) == 0, (res2, api2.added))
# A written wake-up after midnight ("Wake up, flyers 02:45") is theirs: no ⚙ wake-up, and a ⚙ bed only for whoever
# has none.
b = b3_bundle()
b['days'][0]['notes_items'] = [{'id': 5001, 'text': 'Wake up, flyers', 'time': '02:45', 'rmp_people': '[1,2]'},
                               {'id': 5002, 'text': 'Bed, flyers (up 02:45)', 'time': '21:00', 'rmp_people': '[1,2]'}]
api, res, err = run_err(b, {('Inn', 'Biggs'): (9000, 200000)})
sun = auto_people(b, 1)
check('B3: a written early wake-up and bed cover the flyers; the tow crew still gets a bed',
      not any(r[1] == 'Wake up' and (r[2] or r[0] < '04:00') for r in sun) and [r[2] for r in sun if r[1].startswith('Bed')] == [[3]], sun)
# A wake-up the rule puts before 04:00 (first row 04:30) goes on the plan day before, where that clock time belongs.
b = {'places': [lodge, hq], 'reservations': [], 'accommodations': [],
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-11-07', 'notes_items': [], 'assignments': [stop('21:00', lodge, 'Briefing')]},
              {'id': 2, 'day_number': 2, 'date': '2026-11-08', 'notes_items': [], 'assignments': [stop('04:30', lodge, 'Load the truck'), stop('06:00', hq, 'Parc')]}]}
api, res, err = run_err(b, {})
d1, d2 = auto_rows(b, 1), auto_rows(b, 2)
check('B3: a 03:30 wake-up is filed on the day before, after its bed', ('03:30', 'Wake up') in d1 and not any(x == 'Wake up' for _, x in d2)
      and ('21:30', 'Bed (up at 03:30)') in d1, (d1, d2))
# No night left: the last row is at 03:00 (+1) and the next wake-up 03:30: no bed row.
b['days'][0]['assignments'] += [stop('23:00', lodge, 'Service'), stop('01:00', lodge, 'Service'), stop('03:00', lodge, 'Service closes')]
api, res, err = run_err(b, {})
check('B3: no bed when there is no room before the wake-up', not any(x.startswith('Bed') for _, x in auto_rows(b, 1)), auto_rows(b, 1))

# B4: flights are not drives. "Other" bookings that read as flights cover their travelers; so does a row that names a
# flight and its time. The real warning on the same day stays.
def b4_bundle(bookings=True):
    return {'places': [mqt, pdx, fred], 'accommodations': [],
            'reservations': [{'id': 1, 'type': 'other', 'title': 'DL 4150 MQT 06:00 (ET) → MSP 06:25 (CT)', 'location': 'MQT → MSP',
                              'reservation_time': '2026-11-06T06:00', 'reservation_end_time': '2026-11-06T06:25', 'travelers': [{'user_id': 1}, {'user_id': 2}]},
                             {'id': 2, 'type': 'other', 'title': 'Enterprise PDX · Ram 1500 crew cab', 'location': 'PDX rental garage',
                              'reservation_time': '2026-11-06T10:30', 'reservation_end_time': '2026-11-09T04:00', 'travelers': [{'user_id': 1}, {'user_id': 2}]}] if bookings else [],
            'days': [{'id': 1, 'day_number': 1, 'date': '2026-11-06',
                      'notes_items': [{'id': 6001, 'text': 'Leave PDX in the rental pickup for Fred Meyer', 'time': '10:45', 'rmp_people': '[1,2]'}],
                      'assignments': [stop('05:00', mqt, 'At MQT for the 06:00 flight' if bookings else 'At MQT for DL 4150 06:00', who=(1, 2)),
                                      stop('10:30', pdx, 'Land PDX (DL 2387 10:05), bags, rental pickup', who=(1, 2)),
                                      stop('11:30', fred, 'Water, ice, coolers', who=(1, 2))]}]}
B4_DRIVES = {('MQT airport', 'PDX airport'): (2197 * 60, 3500000), ('PDX airport', 'Fred Meyer'): (49 * 60, 40000)}
for label, bk in (('an Other booking that reads as a flight', True), ('a row naming the flight and its time', False)):
    b = b4_bundle(bk)
    api, res, err = run_err(b, B4_DRIVES)
    check(f'B4: {label} is not a drive (no row, no report)', not any('PDX airport (' in x['text'] for x in api.added)
          and not any('2197' in t or 'MQT airport →' in t for t in res['too_tight']), (api.added, res['too_tight']))
    check(f'B4: {label}: the real warning stays (49 min, the plan leaves 45)', any('Fred Meyer: the drive takes 49 min' in t and 'leaves 45' in t for t in res['too_tight']), res['too_tight'])
# A flight booking for one of two people: the other one's leg is still a drive.
b = b4_bundle(True)
b['days'][0]['assignments'][0]['notes'] = 'At MQT'
b['days'][0]['assignments'][1]['notes'] = 'At PDX'  # "Land PDX (DL 2387 10:05)" would say all three flew
b['days'][0]['assignments'][0]['participants'].append({'user_id': 3})
b['days'][0]['assignments'][1]['participants'].append({'user_id': 3})
api, res, err = run_err(b, B4_DRIVES)
check('B4: only the travelers are taken off the leg', any('2197' in t for t in res['too_tight']), res['too_tight'])
# A booking of type flight counts as well; an Other booking that doesn't read as transport (the rental) does not.
check('B4: transport_match leaves a rental alone', not rmp.re.search(json.loads(rmp.DEFAULT_RULES.read_text())['drive_legs']['transport_match'], 'Enterprise PDX · Ram 1500 crew cab\nPDX rental garage'), '')
b = b4_bundle(True)
b['reservations'][0].update({'type': 'flight', 'title': 'Outbound'})
api, res, err = run_err(b, B4_DRIVES)
check('B4: a flight-type booking is not a drive', not any('2197' in t for t in res['too_tight']), res['too_tight'])
# Monday: the flyers carried the trailer state from Sunday's "car on the trailer"; flying home is not towing, and the
# tow crew's drive still is.
b = {'places': [svc, inn, pdx, rrc, biggs], 'accommodations': [],
     'reservations': [{'id': 3, 'type': 'other', 'title': 'DL 1712 PDX 06:00 (PT) → MSP 11:25 (CT)', 'location': 'PDX → MSP',
                       'reservation_time': '2026-11-09T06:00', 'reservation_end_time': '2026-11-09T11:25', 'travelers': [{'user_id': 1}, {'user_id': 2}]}],
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-11-08', 'notes_items': [],
               'assignments': [stop('18:45', svc, 'Pack down: car on the trailer', who=(1, 2, 3))]},
              {'id': 2, 'day_number': 2, 'date': '2026-11-09', 'notes_items': [],
               'assignments': [stop('04:00', pdx, 'Return the rental; check two tool cases', who=(1, 2)),
                               stop('07:00', inn, 'Tow home', who=(3,)), stop('09:45', biggs, 'Fuel and coffee', who=(3,)),
                               stop('16:00', rrc, 'Back at the shop', who=(1, 2))]}]}
api, res, err = run_err(b, {('PDX airport', 'RRC shop'): (2724 * 60 / 1.25, 3500000), ('Inn', 'Biggs'): (9000, 200000)})
check('B4: no "2724 min towing" for two people flying home', not any('RRC shop' in t for t in res['too_tight']) and not any('RRC shop' in x['text'] for x in api.added), res['too_tight'])
check('B4: the tow crew still tows', any('Biggs' in t and 'towing' in t for t in res['too_tight']) or any('Biggs' in x['text'] and 'towing' in x['text'] for x in api.added), (res['too_tight'], api.added))

# B5: the chief's review survives a re-run. fill remembers the ⚙ rows it proposed in its own collab note; a deleted one
# isn't added again while fill would propose exactly that row, and a real change proposes it again.
_ft5 = json.loads((_fx / 'nagle-car669-reviewed.json').read_text())
b = copy.deepcopy(_ft5)
api, res, err = run_err(b, drive_fn=_drive)
mem = [n for n in b.get('_collab', []) if n['title'] == '⚙ fill memory']
check('B5: fill keeps one memory note with a line per row it proposed', len(mem) == 1 and len(rmp.memory_lines(mem[0]['content'])) == res['added'] + res['kept'], (res, mem))
_mon = next(d for d in b['days'] if d['date'] == '2026-11-09')
_del = [n for d in b['days'] for n in d['notes_items'] if n['text'].startswith(AUTO) and any(w in n['text'] for w in ('Breakfast', 'Check in', 'Bed'))]
for d in b['days']:
    d['notes_items'] = [n for n in d['notes_items'] if n not in _del]
api, res, err = run_err(b, drive_fn=_drive)
check('B5: deleted ⚙ rows are not added again', res['added'] == 0 and res['dismissed'] == len(_del) and len(_del) >= 3 and 'DISMISSED' in err, (res, err))
check('B5: a run with nothing changed writes nothing (memory included)', getattr(api, 'writes', 0) == 0, (getattr(api, 'writes', 0), api.added))
# P8 R1 (Opus 10): a ⚙ row an older fill wrote at another time is rewritten in place: it keeps its id (the calendar event).
_b10 = copy.deepcopy(b)
_aut = next(n for d in _b10['days'] for n in d['notes_items'] if n['text'].startswith(AUTO) and n.get('time'))
_aut_id, _aut_time = _aut['id'], _aut['time']
_aut['time'] = '00:01' if _aut_time != '00:01' else '00:02'
api, res, err = run_err(_b10, drive_fn=_drive)
_back = next((n for d in _b10['days'] for n in d['notes_items'] if n['id'] == _aut_id), None)
check('a ⚙ row at an older time is rewritten in place with its id', res.get('updated', 0) >= 1 and _back is not None and _back['time'] == _aut_time and res['added'] == 0, (res, _back))
out = io.StringIO()
with contextlib.redirect_stdout(out):
    rmp.cmd_check(Fake(b), SimpleNamespace(trip='1', fix=False, plan=None))
check('B5: check counts the dismissed rows', f'⚙ dismissed {len(_del)}:' in out.getvalue(), out.getvalue()[-400:])
# A real change: the tow crew leaves at 06:45, not 07:00. Their breakfast moves, so it is proposed again.
next(a for a in _mon['assignments'] if a['notes'].startswith('Tow home'))['assignment_time'] = '06:45'
api, res, err = run_err(b, drive_fn=_drive)
check('B5: a moved stop proposes its row again', any(x['text'] == f'{AUTO} Breakfast' and x['time'] == '06:15' for x in api.added), (api.added, res))
# Deleting a line in the memory note brings that row back.
mem = next(n for n in b['_collab'] if n['title'] == '⚙ fill memory')
gone = next(n['text'][2:] for n in _del if 'Check in' in n['text'])
mem['content'] = '\n'.join(ln for ln in mem['content'].splitlines() if gone not in ln)
api, res, err = run_err(b, drive_fn=_drive)
check('B5: a line deleted from the memory note brings its row back', any(gone in x['text'] for x in api.added), (api.added, res))
# branch creates the memory note with the copy, before the crew are on it (a note posted later notifies them).
check('B5: branch makes the memory note before adding people', "mem_title = fill_memory_title()" in pathlib.Path(rmp.__file__).read_text(), '')

# B6: meals follow the people.
b = copy.deepcopy(_ft5)
api, res, err = run_err(b, drive_fn=_drive)
by_date = {d['date']: auto_people(b, d['id']) for d in b['days']}
check('B6: a call (by phone) gives Crew 3 no Thursday dinner', not any(r[1] == 'Dinner' and 10 in r[2] for r in by_date['2026-11-05']), by_date['2026-11-05'])
check('B6: no Saturday breakfast for Crew 3, who arrives from home', not any(r[1] == 'Breakfast' and 10 in r[2] for r in by_date['2026-11-07']), by_date['2026-11-07'])
check('B6: Monday breakfast before the tow crew leaves at 07:00', [r for r in by_date['2026-11-09'] if r[1] == 'Breakfast'] == [('06:30', 'Breakfast', [11, 12])], by_date['2026-11-09'])
check('B6: every ⚙ meal names its people', all(r[2] for rs_ in by_date.values() for r in rs_ if r[1].split(' on the road')[0] in ('Breakfast', 'Lunch', 'Dinner')), by_date)
check('B6: no Monday dinner for the flyers, home at 16:00', not any(r[1].startswith('Dinner') and 7 in r[2] for r in by_date['2026-11-09']), by_date['2026-11-09'])
co = [r for r in by_date['2026-11-08'] if r[1].startswith('Check out')]
check('B6: Crew 3 checks out before going to service at 07:30', ('07:15', 'Check out: Best Western Oak Meadows Inn', [10]) in co, co)
# Their 03:15 "Leave for PDX (key cards in the express box)" row is their check-out: no ⚙ one (P5 R1, Neon 3c).
check('B6: the flyers\' key cards at 03:15 are their check-out (no ⚙ Check out for them)', not any(7 in r[2] for d_ in by_date.values() for r in d_ if r[1].startswith('Check out')), co)
check('B6: the tow crew\'s "check out" row covers their room only', not any(r[1].startswith('Check out') for r in by_date['2026-11-09']), by_date['2026-11-09'])
ci = [r for r in by_date['2026-11-06'] if r[1].startswith('Check in')]
check('B6: two rooms at one hotel keep their own people', sorted(r[2] for r in ci) == [[7, 9], [11, 12]], ci)
# Lunch only for the people there by then: a crew member whose first row is at 16:30 gets dinner, not lunch.
b = {'places': [lodge, shop], 'reservations': [], 'accommodations': [],
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-11-06', 'notes_items': [{'id': 7001, 'text': 'Team call by phone', 'time': '09:00', 'rmp_people': '[1,2,3]'}],
               'assignments': [stop('08:00', lodge, 'Load', who=(1, 2)), stop('16:30', lodge, 'Walk-around', who=(1, 2, 3))]},
              {'id': 2, 'day_number': 2, 'date': '2026-11-07', 'notes_items': [], 'assignments': [stop('08:00', lodge, 'Service', who=(1, 2, 3))]}]}
api, res, err = run_err(b, {})
ms = {r[1]: r[2] for r in auto_people(b, 1)}
check('B6: lunch for the people there by then, dinner once they are', ms.get('Lunch') == [1, 2] and ms.get('Dinner') == [1, 2, 3], ms)
check('B6: remote_match reads calls but not a crew call', all(bool(rmp.re.search(json.loads(rmp.DEFAULT_RULES.read_text())['people']['remote_match'], t, rmp.re.I)) is w
      for t, w in [('Pre-event call, all team', True), ('Brief by phone', True), ('Zoom debrief', True), ('Crew call 06:00 at service', False), ('Call time 07:00', False), ('Service park opens', False)]), '')

# The first fill of field test 5's car plan (fixture: the plan before fill, names replaced by roles), end to end.
b = json.loads((_fx / 'nagle-car669-first.json').read_text())
api, res, err = run_err(b, drive_fn=_drive)
by_date = {d['date']: auto_people(b, d['id']) for d in b['days']}
check('FT5 first fill: flyers up at 02:15 on Sunday, in bed before it',
      ('02:15', 'Wake up', [7, 9]) in by_date['2026-11-08'] and any(r[1] == 'Bed (up at 02:15)' and r[2] == [7, 9] and '18:00' < r[0] < '23:59' for r in by_date['2026-11-08']), by_date['2026-11-08'])
check('FT5 first fill: no Monday wake-up before 04:00 (it would read as Tuesday)', not any(r[1] == 'Wake up' and r[0] < '04:00' for r in by_date['2026-11-09']), by_date['2026-11-09'])
check('FT5 first fill: no flight reported as a drive', not any('Airport' in t and ('Sawyer' in t or 'RRC shop' in t) for t in res['too_tight']), res['too_tight'])
check('FT5 first fill: no Thursday meal for Crew 3 (on the call by phone)', not any(10 in r[2] for r in by_date['2026-11-05']), by_date['2026-11-05'])
check('FT5 first fill: no Monday dinner without people or for the flyers at home', not any(r[1].startswith('Dinner') and (not r[2] or 7 in r[2]) for r in by_date['2026-11-09']), by_date['2026-11-09'])

# F13: shift moves times, never words; rows whose text names a clock time or the first car are listed.
b = {'places': [lodge], 'reservations': [], 'accommodations': [],
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-11-08', 'notes_items': [],
               'assignments': [stop('09:13', lodge, 'TC0 MTC Out · Parc exposé (first car)'), stop('10:03', lodge, 'TC1 · SS1 ATC (transit 25.40 mi)'),
                               stop('10:30', lodge, 'TC1A due 10:30 for car 1')]}]}
api = Fake(b)
out = io.StringIO()
with contextlib.redirect_stdout(out):
    rmp.cmd_shift(api, SimpleNamespace(trip='1', date='2026-11-08', minutes=13, from_=None, until=None, match=r'\b(MTC|TC|SS) ?[0-9]', dry_run=True, legs=None))
_o = out.getvalue()
check('F13: shift lists rows whose text names a time or the first car, and changes no text',
      json.loads(_o.strip().splitlines()[-1])['check_text'] == 2 and "(first car)" in _o and "due 10:30" in _o and 'transit 25.40' not in _o.split('CHECK TEXT')[-1]
      and not getattr(api, 'puts', None), _o)

# Astra R10: "Radio watch 00:50 to 01:10 (CST)" ends at the second 01:10 (07:10Z); a pickup at 01:30 (CST) is 07:30Z, so a
# 40-minute drive has 20 minutes and is reported.
_x = stop('00:50', lodge, 'Radio watch 00:50 to 01:10 (CST)', who=(2,)); _x['assignment_end_time'] = '01:10'
_y = stop('01:30', shop, 'Pickup 01:30 (CST)', who=(2,))
_ics = (f"BEGIN:VEVENT\r\nUID:trek-assign-{_x['id']}@trek\r\nDTSTART;TZID=America/Chicago:20261101T005000\r\nEND:VEVENT\r\n"
        f"BEGIN:VEVENT\r\nUID:trek-assign-{_y['id']}@trek\r\nDTSTART:20261101T073000Z\r\nX-RMP-TZID:America/Chicago\r\nEND:VEVENT\r\n")
b = {'places': [lodge, shop], 'reservations': [], 'accommodations': [], '_ics': _ics,
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-10-31', 'notes_items': [], 'assignments': [_x, _y]},
              {'id': 2, 'day_number': 2, 'date': '2026-11-01', 'notes_items': [], 'assignments': []}]}
api, res = run(b, {('Lodge', 'Shop'): (2400, 30000)})
check('a single end tag: 01:10 (CST) to 01:30 (CST) leaves 20 min for a 40 min drive', any('(end)' in t_ and 'leaves 20' in t_ for t_ in res.get('too_tight', [])), res.get('too_tight'))

# Opus R10-3: a row for nobody in particular is remembered and stays dismissed too.
check('B5: a memory line for nobody matches what is read back', rmp.memory_line('2026-11-05', '15:30', f'{AUTO} Wake up', set()) in rmp.memory_lines('2026-11-05 15:30 Wake up | \n'))
# Opus R10-4: a stop whose text mentions a call still places its people and stays in the drive legs.
_s1, _s2 = stop('10:00', lodge, 'Load up', who=(2,)), stop('12:00', shop, 'Fred Meyer; call ahead for block ice', who=(2,))
b = {'places': [lodge, shop], 'reservations': [], 'accommodations': [],
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-10-24', 'notes_items': [], 'assignments': [_s1, _s2]}]}
api, res = run(b, {('Lodge', 'Shop'): (5400, 90000)})
check('a stop mentioning a call keeps its drive leg (90 min in 120)', any('Leave for Shop' in x['text'] for x in api.added), (api.added, res.get('too_tight')))

# The map's flight rule (overlay/client/src/rmp/routeGroups.ts rmpIsFlightLike) agrees with fill's transport_match.
_rg = (pathlib.Path(__file__).parent.parent / 'overlay/shared/src/rmp/rally.ts').read_text()  # the map's and feed's flight rule
_js = {k: _re.search(rf'^const {k} = /(.*)/(i?)$', _rg, _re.M) for k in ('RMP_TRANSPORT_WORDS', 'RMP_FLIGHT_NO', 'RMP_AIRPORT_PAIR')}
_jsre = [_re.compile(m.group(1), _re.I if m.group(2) else 0) for k, m in _js.items() if k != 'RMP_AIRPORT_PAIR']
_jspair = _re.compile(_js['RMP_AIRPORT_PAIR'].group(1))
_js_flight = lambda ph: any(r.search(ph) for r in _jsre) or any(m.group(1) in rmp.AIRPORTS and m.group(3) in rmp.AIRPORTS for m in _jspair.finditer(ph))
_py = _re.compile(rules['drive_legs']['transport_match'] if 'transport_match' in rules.get('drive_legs', {}) else rules['transport_match'])
# P6 R1 (Astra 2): a pair of three-letter words is a flight only when both are known airports; "to" joins a pair too.
for _ph in ['DL 4150 MQT → MSP', 'Enterprise PDX · Ram 1500 crew cab', 'Amtrak Cascades', 'Service space SS1 to SS4', 'AC 8642 YUL', 'Greyhound to Boise', 'US 30 to St Helens', 'Ferry to the island',
            'Tow RRC → MTC', 'MQT to MSP', 'MSP to UIN', 'Tow to main time control']:
    check(f'map and fill agree a booking is a flight: {_ph}', _js_flight(_ph) == rmp.is_transport_text(_py, _ph), (_ph, _js_flight(_ph), rmp.is_transport_text(_py, _ph)))
check('a tow between three-letter places is not a flight', not rmp.is_transport_text(_py, 'Tow RRC → MTC') and rmp.is_transport_text(_py, 'MQT to MSP') and not rmp.is_transport_text(_py, 'MSP to UIN'), '')

# P5 R1 (Sol): a trip that starts with an afternoon row (packing at the shop at 16:30) gets no first-day wake-up.
b = {'places': [hq], 'reservations': [], 'accommodations': [],
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-11-05', 'notes_items': [], 'assignments': [stop('16:30', hq, 'Pack the trailer', who=(2,))]},
              {'id': 2, 'day_number': 2, 'date': '2026-11-06', 'notes_items': [], 'assignments': [stop('09:00', hq, 'Depart', who=(2,))]}]}
api, res = run(b, {})
check('no wake-up on an afternoon first day', not any(x['text'].endswith('Wake up') and x['day_id'] == 1 for x in api.added if 'day_id' in x)
      and not any(x['text'].endswith('Wake up') and x.get('time', '') >= '14:00' for x in api.added), api.added)
check('the next morning still gets its wake-up', any(x['text'].endswith('Wake up') and x.get('time') == '08:00' for x in api.added), api.added)

# ── P5 R1 ──────────────────────────────────────────────────────────────────────────────────────────────────────────
# Opus F2: the night leg across 04:00. "Leave for PDX 03:15" (+1) is Sunday's last row, "PDX 04:00" Monday's first: one
# drive of 63 min with 45 left, reported once; no ⚙ row for it. The flyers named on the pack-down "car on the trailer"
# aren't towing in the rental: the tow crew's "Tow home" at 07:00 has the trailer.
def night_bundle(leave='Leave for PDX (key cards in the express box)', stays=False):
    b_ = {'places': [svc, inn, pdx, biggs], 'reservations': [], 'accommodations': [],
          'days': [{'id': 1, 'day_number': 1, 'date': '2026-11-08', 'notes_items': [],
                    'assignments': [stop('18:45', svc, 'Pack down: car on the trailer', who=(1, 2, 3)),
                                    stop('03:15', inn, leave, who=(1, 2))]},
                   {'id': 2, 'day_number': 2, 'date': '2026-11-09', 'notes_items': [],
                    'assignments': [stop('04:00', pdx, 'Return the rental', who=(1, 2)),
                                    stop('07:00', inn, 'Tow home: check straps after 10 miles', who=(3,)),
                                    stop('09:45', biggs, 'Fuel and coffee', who=(3,))]}]}
    if stays:
        b_['accommodations'] = [{'id': 1, 'place_name': 'Inn', 'place_id': inn['id'], 'place_lat': inn['lat'], 'place_lng': inn['lng'],
                                 'start_day_id': 1, 'end_day_id': 2, 'check_in': '15:00', 'check_out': '03:15'}]
        b_['reservations'] = [{'id': 1, 'type': 'hotel', 'accommodation_id': 1, 'travelers': [{'user_id': 1}, {'user_id': 2}]}]
    return b_
NIGHT = {('Inn', 'PDX airport'): (63 * 60, 50000), ('Inn', 'Biggs'): (9000, 200000)}
b = night_bundle()
api, res, err = run_err(b, NIGHT)
nl = [t for t in res['too_tight'] if 'PDX airport' in t]
check('F2: the 03:15 +1 → 04:00 leg is checked across the 04:00 boundary (63 min, the plan leaves 45), once',
      len(nl) == 1 and 'the drive takes 63 min, the plan leaves 45' in nl[0] and '03:15 +1' in nl[0] and 'Leave for PDX' in nl[0], res['too_tight'])
check('F2: the flyers in the rental are not towing (the tow crew tows home next)', nl and 'towing' not in nl[0], nl)
check('F2: no ⚙ Leave row for a night leg', not any('PDX airport' in x['text'] for x in api.added), api.added)
api, res, err = run_err(night_bundle(), {**NIGHT, ('Inn', 'PDX airport'): (40 * 60, 30000)})
check('F2: a night leg that fits is not reported', not any('PDX airport' in t for t in res['too_tight']), res['too_tight'])
api2, res2, _ = run_err(b, NIGHT)
check('F2: a second fill writes nothing and reports the leg again, once', getattr(api2, 'writes', 0) == 0 and len([t for t in res2['too_tight'] if 'PDX airport' in t]) == 1, (res2, api2.added))
# In real time: leaving 03:00 Central (+1), arriving 04:00 Mountain on the next plan day is 120 minutes.
_x = stop('03:00', lodge, 'Leave for the shop', who=(1,))
_y = stop('04:00', shop, 'Open the shop', who=(1,))
_ics = (f"BEGIN:VEVENT\r\nUID:trek-assign-{_x['id']}@trek\r\nDTSTART;TZID=America/Chicago:20261110T030000\r\nEND:VEVENT\r\n"
        f"BEGIN:VEVENT\r\nUID:trek-assign-{_y['id']}@trek\r\nDTSTART;TZID=America/Denver:20261110T040000\r\nEND:VEVENT\r\n")
def zbundle():
    return {'places': [lodge, shop], 'reservations': [], 'accommodations': [], '_ics': _ics,
            'days': [{'id': 1, 'day_number': 1, 'date': '2026-11-09', 'notes_items': [], 'assignments': [stop('20:00', lodge, 'Load', who=(1,)), _x]},
                     {'id': 2, 'day_number': 2, 'date': '2026-11-10', 'notes_items': [], 'assignments': [_y]}]}
api, res, err = run_err(zbundle(), {('Lodge', 'Shop'): (110 * 60, 150000)})
check('F2: a night leg across a zone line counts real minutes (110 in 120 fits)', not any('Shop' in t for t in res['too_tight']), res['too_tight'])
api, res, err = run_err(zbundle(), {('Lodge', 'Shop'): (130 * 60, 170000)})
check('F2: … and 130 in 120 is reported', any('Shop: the drive takes 130 min, the plan leaves 120' in t for t in res['too_tight']), res['too_tight'])
# No departure written: from the stop itself (its end when it has one); still no ⚙ row.
_x2 = stop('01:30', lodge, 'Service closes', who=(1,)); _x2['assignment_end_time'] = '02:30'
b = {'places': [lodge, hq], 'reservations': [], 'accommodations': [],
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-11-07', 'notes_items': [], 'assignments': [stop('23:00', lodge, 'Service', who=(1,)), _x2]},
              {'id': 2, 'day_number': 2, 'date': '2026-11-08', 'notes_items': [], 'assignments': [stop('04:30', hq, 'Parc', who=(1,))]}]}
api, res, err = run_err(b, {('Lodge', 'HQ'): (150 * 60, 200000)})
check('F2: an unwritten night departure is checked from the stop\'s end (150 min, 120 left)',
      any('02:30 +1 Lodge (end) → 2026-11-08 04:30 HQ: the drive takes 150 min, the plan leaves 120' in t for t in res['too_tight'])
      and not any('Leave for HQ' in x['text'] for x in api.added), (res['too_tight'], api.added))
# A day that ends before midnight is a night's sleep, not a leg; a flight between the two stops is not a drive.
b['days'][0]['assignments'] = [stop('20:00', lodge, 'Service', who=(1,)), stop('23:00', lodge, 'Service closes', who=(1,))]
api, res, err = run_err(b, {('Lodge', 'HQ'): (600 * 60, 900000)})
check('F2: no night leg when the day ends before midnight', not any('HQ' in t for t in res['too_tight']), res['too_tight'])
b = night_bundle()
b['days'][1]['assignments'][0] = stop('16:00', rrc, 'Back at the shop', who=(1, 2))
b['reservations'] = [{'id': 3, 'type': 'other', 'title': 'DL 1712 PDX 06:00 (PT) → MSP 11:25 (CT)', 'location': 'PDX → MSP',
                      'reservation_time': '2026-11-09T06:00', 'reservation_end_time': '2026-11-09T11:25', 'travelers': [{'user_id': 1}, {'user_id': 2}]}]
api, res, err = run_err(b, {**NIGHT, ('Inn', 'RRC shop'): (2724 * 60, 3500000)})
check('F2: a flight on the next plan day takes the night leg\'s people off the road', not any('RRC shop' in t for t in res['too_tight']), res['too_tight'])
# A tow crew leaving in the night does tow.
b = {'places': [svc, biggs], 'reservations': [], 'accommodations': [],
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-11-08', 'notes_items': [],
               'assignments': [stop('18:45', svc, 'Pack down: car on the trailer', who=(3,)), stop('03:00', svc, 'Tow out', who=(3,))]},
              {'id': 2, 'day_number': 2, 'date': '2026-11-09', 'notes_items': [], 'assignments': [stop('05:00', biggs, 'Fuel', who=(3,))]}]}
api, res, err = run_err(b, {('Service park', 'Biggs'): (100 * 60, 150000)})
check('F2: a night tow is towing (125 min, 120 left)', any('Biggs: the drive takes 125 min towing, the plan leaves 120' in t for t in res['too_tight']), res['too_tight'])

# Neon 3c: key cards in the express box (or "drop the keys") is the flyers' check-out; a departure without one still
# gets the ⚙ check-out, on the night before's plan day (a check-out before 04:00).
for leave, own in (('Leave for PDX (key cards in the express box)', True), ('Leave for PDX; drop the keys at the desk', True), ('Leave for PDX', False)):
    b = night_bundle(leave, stays=True)
    api, res, err = run_err(b, {**NIGHT, ('Inn', 'PDX airport'): (40 * 60, 30000)})
    co = [r for d_ in (1, 2) for r in auto_people(b, d_) if r[1].startswith('Check out')]
    check(f'Neon 3c: {leave!r} {"is" if own else "is not"} their check-out', co == ([] if own else [('03:00', 'Check out: Inn', [1, 2])])
          and (own or any(r[1].startswith('Check out') for r in auto_people(b, 1))), co)

# Neon 3b / Sol 4: someone who first appears on a later day gets no bed, wake-up or meals before then; a stay that
# night gives them a bed. Opus F5: wake-ups name their people, not someone whose first row is in the afternoon.
def split_bundle():
    return {'places': [lodge, shop], 'reservations': [], 'accommodations': [],
            'days': [{'id': 1, 'day_number': 1, 'date': '2026-11-06', 'notes_items': [],
                      'assignments': [stop('08:00', lodge, 'Load', who=(1, 2)), stop('16:00', shop, 'Walk-around', who=(1, 2))]},
                     {'id': 2, 'day_number': 2, 'date': '2026-11-07', 'notes_items': [],
                      'assignments': [stop('08:00', lodge, 'Service', who=(1, 2, 3)), stop('16:00', lodge, 'Debrief', who=(1, 2, 3, 4))]},
                     {'id': 3, 'day_number': 3, 'date': '2026-11-08', 'notes_items': [], 'assignments': [stop('09:00', lodge, 'Pack', who=(1, 2, 3, 4))]}]}
b = split_bundle()
api, res, err = run_err(b, {})
d1, d2 = auto_people(b, 1), auto_people(b, 2)
check('Neon 3b: day 1 rows (bed, wake-up, meals) are only for the people there', all(r[2] and 3 not in r[2] and 4 not in r[2] for r in d1)
      and any(r[1].startswith('Bed') and r[2] == [1, 2] for r in d1) and any(r[1] == 'Wake up' and r[2] == [1, 2] for r in d1), d1)
check('Opus F5: day 2 wake-up names the morning people, not Crew 4 who comes at 16:00', [r for r in d2 if r[1] == 'Wake up'] == [('07:00', 'Wake up', [1, 2, 3])], d2)
b = split_bundle()
b['accommodations'] = [{'id': 1, 'place_name': 'Lodge', 'place_id': lodge['id'], 'start_day_id': 1, 'end_day_id': 2, 'check_in': '15:00', 'check_out': '11:00'}]
b['reservations'] = [{'id': 1, 'type': 'hotel', 'accommodation_id': 1, 'travelers': [{'user_id': 3}]}]
api, res, err = run_err(b, {})
d1 = auto_people(b, 1)
check('Neon 3b: a stay that night gives its traveller a bed though they have no rows that day',
      any(r[1].startswith('Bed') and r[2] == [1, 2, 3] for r in d1) and not any(3 in r[2] for r in d1 if r[1] in ('Wake up', 'Lunch', 'Dinner', 'Breakfast')), d1)
b = split_bundle()
b['days'][0]['notes_items'] = [{'id': 8001, 'text': 'Team briefing', 'time': '12:30'}]
api, res, err = run_err(b, {})
d1 = auto_people(b, 1)
check('Opus R7-4 kept: a day with an everyone row keeps its wake-up and bed everyone\'s',
      [r[2] for r in d1 if r[1] == 'Wake up' or r[1].startswith('Bed')] == [[], []], d1)
b = json.loads((_fx / 'nagle-car669-first.json').read_text())
api, res, err = run_err(b, drive_fn=_drive)
by_date = {d['date']: auto_people(b, d['id']) for d in b['days']}
check('FT5 first fill: Friday\'s 04:00 wake-up names the flyers and the tow crew, not Crew 3 (first row 16:00)',
      ('04:00', 'Wake up', [7, 9, 11, 12]) in by_date['2026-11-06'], by_date['2026-11-06'])
check('FT5 first fill: Thursday\'s bed is not Crew 3\'s (on the call by phone, here from Friday)',
      [r[2] for r in by_date['2026-11-05'] if r[1].startswith('Bed')] == [[7, 9, 11, 12]], by_date['2026-11-05'])
check('FT5 first fill: every wake-up and bed names its people', all(r[2] for rs_ in by_date.values() for r in rs_ if r[1] == 'Wake up' or r[1].startswith('Bed')), by_date)

# Neon 11: rmp track's Fuel-note check reads "Nehalem Divide Reverse (SS1–SS4)" as the stage of SS1 … I to SS4 … IV,
# compares one run and says how many matched.
_fuel = [{'title': 'Fuel', 'content': 'Transit: TC0 → SS1, 25.40\nStage: SS1 Nehalem Divide Reverse I, 9.68\nStage: SS2 Nehalem Divide Reverse II, 9.68\n'
                                      'Stage: SS3 Nehalem Divide Reverse III, 9.68\nStage: SS4 Nehalem Divide Reverse IV, 9.68\nStage: SS5 Nehalem Divide, 6.1\n'
                                      'Stage: SS6/12 Bataram, 34.88 km\nFuel: Service park'}]
_r = rmp.fuel_stage_runs(_fuel, 'Nehalem Divide Reverse (SS1–SS4)')
check('Neon 11: a venue with "(SS1–SS4)" matches its four runs', len(_r) == 4 and abs(_r[0] - 15.58) < 0.01, _r)
check('Neon 11: "Nehalem Divide" is its own stage, not the Reverse runs', rmp.fuel_stage_runs(_fuel, 'Nehalem Divide (SS5)') == [6.1 * 1.609344], rmp.fuel_stage_runs(_fuel, 'Nehalem Divide (SS5)'))
check('Neon 11: "Bataram · SS6/12" still matches', rmp.fuel_stage_runs(_fuel, 'Bataram · SS6/12') == [34.88], rmp.fuel_stage_runs(_fuel, 'Bataram · SS6/12'))
check('Neon 11: no match is None', rmp.fuel_stage_km(_fuel, 'Rocky Ridge') is None)
class FuelTrackFake(TrackFake):
    def __init__(self):
        super().__init__(False)
        self.places = [{'id': 1, 'name': 'Nehalem Divide Reverse (SS1–SS4)', 'route_geometry': None}]
    def call(self, method, path, body=None, **kw):
        if method == 'GET' and '/collab/notes' in path:
            return {'notes': _fuel}
        return super().call(method, path, body, **kw)
for km_, warn in ((15.6, False), (38.9, True)):
    with tempfile.NamedTemporaryFile('w', suffix='.geojson', delete=False) as _f:
        json.dump({'type': 'LineString', 'coordinates': [[-123.0, 45.0], [-123.0, 45.0 + km_ / 111.195]]}, _f)
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        rmp.cmd_track(FuelTrackFake(), SimpleNamespace(trip='1', venue='Nehalem Divide Reverse', clear=False, file=_f.name, via=None, from_venue=None, dry_run=True, remove_source=False))
    _o = json.loads(out.getvalue().strip().splitlines()[-1])
    check(f'Neon 11: rmp track compares one run ({km_} km) and counts the runs', _o.get('fuel_note_runs') == 4 and abs(_o.get('fuel_note_km', 0) - 15.58) < 0.01
          and bool(_o.get('warning')) == warn and (not warn or '4 runs match' in _o['warning']) and (warn or '4 runs match' in _o.get('fuel_note', '')), _o)
    pathlib.Path(_f.name).unlink()

# ── P5 R2 ──────────────────────────────────────────────────────────────────────────────────────────────────────────
# Sol 4: a place-less row alone ("Saturday brief at the hotel" on Friday evening, naming Crew 3) doesn't put someone
# there for a ⚙ dinner, bed or breakfast. A venue row of theirs that day, or a stay that night, does.
def brief_bundle(on_venue=False, stay=False, brief='Saturday brief at the hotel: recce plan, service setup'):
    b = {'places': [lodge, shop], 'reservations': [], 'accommodations': [],
         'days': [{'id': 1, 'day_number': 1, 'date': '2026-11-06',
                   'notes_items': [{'id': 9101, 'text': brief, 'time': '19:30', 'rmp_people': '[1,2,3]'}],
                   'assignments': [stop('08:00', lodge, 'Load', who=(1, 2)),
                                   stop('16:30', lodge, 'Walk-around', who=(1, 2, 3) if on_venue else (1, 2))]},
                  {'id': 2, 'day_number': 2, 'date': '2026-11-07', 'notes_items': [],
                   'assignments': [stop('08:00', shop, 'Service', who=(1, 2, 3)), stop('16:00', shop, 'Debrief', who=(1, 2, 3))]}]}
    if stay:
        b['accommodations'] = [{'id': 1, 'place_name': 'Lodge', 'place_id': lodge['id'], 'start_day_id': 1, 'end_day_id': 2, 'check_in': '15:00', 'check_out': '11:00'}]
        b['reservations'] = [{'id': 1, 'type': 'hotel', 'accommodation_id': 1, 'travelers': [{'user_id': 3}]}]
    return b
_mb = lambda d1: [(r[1].split(' (')[0], r[2]) for r in d1 if r[1].startswith(('Dinner', 'Bed'))]
b = brief_bundle()
api, res, err = run_err(b, {})
d1 = auto_people(b, 1)
check('Sol R2-4: a place-less brief alone gives Crew 3 no Friday dinner or bed', _mb(d1) == [('Dinner', [1, 2]), ('Bed', [1, 2])], d1)
b = brief_bundle(on_venue=True)
api, res, err = run_err(b, {})
d1 = auto_people(b, 1)
check('Sol R2-4: on the 16:30 walk-around (a venue row) Crew 3 gets Friday dinner and bed', _mb(d1) == [('Dinner', [1, 2, 3]), ('Bed', [1, 2, 3])], d1)
b = brief_bundle(stay=True)
api, res, err = run_err(b, {})
d1 = auto_people(b, 1)
check('Sol R2-4: a stay that night places Crew 3 named only on the brief', _mb(d1) == [('Dinner', [1, 2, 3]), ('Bed', [1, 2, 3])], d1)
b = brief_bundle(on_venue=False, stay=False, brief='Saturday brief, Crew 3 by phone')
api, res, err = run_err(b, {})
check('Sol R2-4: the remote wording still places nobody', not any(3 in r[2] for r in auto_people(b, 1)), auto_people(b, 1))
b = brief_bundle(on_venue=True, brief='Saturday brief, Crew 3 by phone')
api, res, err = run_err(b, {})
check('Sol R2-4: a venue row still places someone also named on a call', _mb(auto_people(b, 1)) == [('Dinner', [1, 2, 3]), ('Bed', [1, 2, 3])], auto_people(b, 1))
# A day with no venue row at all: its place-less rows are all fill knows, so they keep their people.
b = {'places': [lodge], 'reservations': [], 'accommodations': [],
     'days': [{'id': 1, 'day_number': 1, 'date': '2026-11-06', 'assignments': [],
               'notes_items': [{'id': 9201, 'text': 'Pack bags at home', 'time': '10:00', 'rmp_people': '[1,2]'},
                               {'id': 9202, 'text': 'Pre-event briefing', 'time': '17:00', 'rmp_people': '[1,2]'}]},
              {'id': 2, 'day_number': 2, 'date': '2026-11-07', 'notes_items': [], 'assignments': [stop('08:00', lodge, 'Service', who=(1, 2))]}]}
api, res, err = run_err(b, {})
check('Sol R2-4: a day of place-less rows only keeps its dinner and bed for their people', _mb(auto_people(b, 1)) == [('Dinner', [1, 2]), ('Bed', [1, 2])], auto_people(b, 1))
# Breakfast: someone whose only morning row is a place-less brief gets none, unless a stay had them the night before.
def bf_bundle(stay):
    b = {'places': [lodge, shop], 'reservations': [], 'accommodations': [],
         'days': [{'id': 1, 'day_number': 1, 'date': '2026-11-06', 'notes_items': [], 'assignments': [stop('16:00', lodge, 'Walk-around', who=(1, 2))]},
                  {'id': 2, 'day_number': 2, 'date': '2026-11-07',
                   'notes_items': [{'id': 9301, 'text': 'Morning brief: start order', 'time': '07:30', 'rmp_people': '[1,2,3]'}],
                   'assignments': [stop('09:00', shop, 'Service', who=(1, 2))]},
                  {'id': 3, 'day_number': 3, 'date': '2026-11-08', 'notes_items': [], 'assignments': [stop('09:00', shop, 'Service', who=(1, 2, 3))]}]}
    if stay:
        b['accommodations'] = [{'id': 1, 'place_name': 'Lodge', 'place_id': lodge['id'], 'start_day_id': 1, 'end_day_id': 3, 'check_in': '15:00', 'check_out': '11:00'}]
        b['reservations'] = [{'id': 1, 'type': 'hotel', 'accommodation_id': 1, 'travelers': [{'user_id': 3}]}]
    return b
b = bf_bundle(False)
api, res, err = run_err(b, {})
d2 = auto_people(b, 2)
check('Sol R2-4: no Saturday breakfast, lunch or dinner for someone only on a place-less brief', not any(3 in r[2] for r in d2 if r[1].split(' on the road')[0] in ('Breakfast', 'Lunch', 'Dinner')), d2)
b = bf_bundle(True)
api, res, err = run_err(b, {})
d2 = auto_people(b, 2)
check('Sol R2-4: a stay the night before gives them breakfast', any(r[1] == 'Breakfast' and 3 in r[2] for r in d2), d2)
# The field-test plans: Crew 3 is on Friday's walk-around there, which places him; off it, the brief alone doesn't.
for _f in ('nagle-car669-first.json', 'nagle-car669-reviewed.json'):
    for _off in (False, True):
        b = json.loads((_fx / _f).read_text())
        if _off:
            for d in b['days']:
                for a in d['assignments']:
                    if a['notes'].startswith('Walk-around'):
                        a['participants'] = [x for x in a['participants'] if x['user_id'] != 10]
        api, res, err = run_err(b, drive_fn=_drive)
        fri = auto_people(b, 7)
        has10 = any(10 in r[2] for r in fri if r[1].startswith(('Dinner', 'Bed')))
        check(f'Sol R2-4: {_f} Friday dinner/bed for Crew 3 {"off" if _off else "on"} the walk-around', has10 is (not _off), fri)

# Opus N3: check repeats the drive legs fill found too tight, from fill's memory note (check can't route).
def tight_bundle(t2='10:30'):
    return {'places': [lodge, shop], 'reservations': [], 'accommodations': [], 'members': [],
            'days': [{'id': 1, 'day_number': 1, 'date': '2026-11-06', 'notes_items': [],
                      'assignments': [stop('10:00', lodge, 'Load', who=(2,)), stop(t2, shop, 'Shop appointment', who=(2,))]}]}
def check_out(b):
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        rmp.cmd_check(Fake(b), SimpleNamespace(trip='1', fix=False, plan=None))
    return out.getvalue()
_drv = {('Lodge', 'Shop'): (3600, 60000)}
b = tight_bundle()
check('Opus N3: check before any fill says so', 'last fill reported: no fill yet' in check_out(b), check_out(b))
api, res, err = run_err(b, _drv)
mem = next(n for n in b['_collab'] if n['title'] == '⚙ fill memory')
rep = rmp.memory_report(mem['content'])
check('Opus N3: fill stores its too-tight lines in its memory note', rep is not None and rep[1] == res['too_tight'] and len(rep[1]) == 1
      and _re.fullmatch(r'\d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC', rep[0]), (rep, res['too_tight']))
check('Opus N3: the report lines are not memory rows', len(rmp.memory_lines(mem['content'])) == res['added'] + res['kept']
      and not any('drive takes' in ln for ln in rmp.memory_lines(mem['content'])), mem['content'])
_o = check_out(b)
check('Opus N3: check prints what the last fill reported, with its date', f'last fill reported (since {rep[0]}): 1 drive leg(s) too tight' in _o
      and f'TOO TIGHT: {res["too_tight"][0]}' in _o, _o)
mem['content'] = mem['content'].replace(rep[0], '2026-01-01 00:00 UTC')
api, res, err = run_err(b, _drv)
check('Opus N3: an unchanged re-run writes nothing and keeps the report\'s date', getattr(api, 'writes', 0) == 0
      and rmp.memory_report(mem['content'])[0] == '2026-01-01 00:00 UTC', (getattr(api, 'writes', 0), mem['content']))
next(a for a in b['days'][0]['assignments'] if a['notes'] == 'Shop appointment')['assignment_time'] = '12:00'
api, res, err = run_err(b, _drv)
rep2 = rmp.memory_report(mem['content'])
check('Opus N3: a changed report replaces the old one, dated again', rep2 is not None and rep2[1] == ['none'] and rep2[0] != '2026-01-01 00:00 UTC'
      and mem['content'].count(rmp.TIGHT_HEAD) == 1 and 'drive takes' not in mem['content'], mem['content'])
check('Opus N3: check says the last fill found nothing too tight', 'no drive leg too tight' in check_out(b), check_out(b))
# A memory note from before this report (rows, no report): check says the report is missing, not "no fill yet".
mem['content'] = mem['content'].split('\n' + rmp.TIGHT_HEAD)[0]
check('Opus N3: a memory note without a report says to run fill', 'no report stored' in check_out(b), check_out(b))
check('Opus N3: memory_lines ignores report lines that start with a date', rmp.memory_lines(
    rmp.memory_text({'2026-11-06 07:00 Wake up | 2'}, ('2026-12-06 10:00 UTC', ['2026-11-06 10:00 Lodge → 10:30 Shop: the drive takes 60 min']))) == {'2026-11-06 07:00 Wake up | 2'})

# P5 R3: check counts the crew (owner and guests, not the admin) and warns about a flight whose ends name no zone.
class _CheckFake(Fake):
    def call(self, method, path, body=None, **kw):
        if method == 'GET' and (path.endswith('/share-link') or path.startswith('/shared/')):
            return super().call(method, path, body, **kw)
        if method == 'GET' and not path.endswith('/bundle') and '/collab/notes' not in path:
            return [{'id': 1, 'title': 'Test', 'user_id': 7}]
        return super().call(method, path, body, **kw)
_b = {'places': [], 'accommodations': [], 'days': [{'id': 1, 'day_number': 1, 'date': '2026-11-06', 'assignments': [], 'notes_items': []}],
      'members': [{'id': 7, 'username': 'rowan'}, {'id': 9, 'username': 'guest-aa', 'is_guest': True}, {'id': 1, 'username': 'rmp-agent'}],
      'reservations': [{'id': 1, 'type': 'other', 'title': 'DL 4150 Marquette, MI → Minneapolis, MN', 'location': '', 'travelers': []},
                       {'id': 2, 'type': 'other', 'title': 'DL 2387 MSP 08:15 (CT) → PDX 10:05 (PT)', 'location': '', 'travelers': []}]}
out = io.StringIO()
with contextlib.redirect_stdout(out):
    rmp.cmd_check(_CheckFake(_b), SimpleNamespace(trip='1', fix=False, plan=None))
check('check counts the crew, not the admin (Opus R3-8)', '  people 2  ' in out.getvalue(), out.getvalue()[:400])
check('check warns about a flight with no zones (Opus R3-1)', "⚠ zones: 'DL 4150" in out.getvalue() and "'DL 2387" not in out.getvalue(), out.getvalue())

# P5 R3 (Opus R3-2): rmp share without --brief keeps an existing link's brief; --no-brief turns it off.
class _ShareFake:
    def __init__(self, cur): self.cur, self.base, self.posted = cur, 'http://x', []
    def call(self, method, path, body=None, **kw):
        if path.endswith('/share-link') and method == 'GET': return self.cur
        if path.endswith('/share-link') and method == 'POST': self.posted.append(body); return {'token': 't'}
        if path.endswith('/feed/token'): return {'feed_url': 'f'}
        return [{'id': 1, 'title': 'Test'}]
for cur, flag, want in [({'token': 't', 'share_collab': True}, None, True), ({'token': 't', 'share_collab': True}, False, False), (None, None, False), ({'token': 't', 'share_collab': False}, True, True)]:
    f = _ShareFake(cur)
    with contextlib.redirect_stdout(io.StringIO()):
        rmp.cmd_share(f, SimpleNamespace(trip='1', brief=flag))
    check(f'share keeps or sets the brief (had {cur and cur.get("share_collab")}, flag {flag})', f.posted[-1]['share_collab'] is want, f.posted)

# P5 R3 (Fable F8): ⚙ rows with no memory note read as an older fill, not "no fill yet".
_b8 = dict(_b, days=[{'id': 1, 'day_number': 1, 'date': '2026-11-06', 'assignments': [], 'notes_items': [{'id': 5, 'time': '07:00', 'text': AUTO + ' Wake up'}]}], reservations=[])
out = io.StringIO()
with contextlib.redirect_stdout(out):
    rmp.cmd_check(_CheckFake(_b8), SimpleNamespace(trip='1', fix=False, plan=None))
check('check calls ⚙ rows with no memory an older fill (Fable F8)', 'filled by an older rmp fill' in out.getvalue(), out.getvalue())

# P5 R3 (Fable F5): a stage line that ends at the venue pin runs finish → start.
_line = [[50.0, -119.0], [50.02, -119.0], [50.05, -119.0]]
check('track direction: starts at the pin is fine', rmp.track_reversed([50.0, -119.0], _line) is None)
check('track direction: ends at the pin is reversed', rmp.track_reversed([50.05, -119.0], _line) is not None)
check('track direction: pin midway is fine', rmp.track_reversed([50.025, -119.0], _line) is None)

# P5 R4 (Opus R4-4): re-running share keeps a restricted link's other settings.
f = _ShareFake({'token': 't', 'share_collab': False, 'share_travel_only': 1, 'share_packing': 0, 'share_hide_images': 1})
with contextlib.redirect_stdout(io.StringIO()):
    rmp.cmd_share(f, SimpleNamespace(trip='1', brief=None))
check('share keeps travel-only, hidden images and lists off', f.posted[-1]['share_travel_only'] is True and f.posted[-1]['share_packing'] is False and f.posted[-1]['share_hide_images'] is True, f.posted)

# P5 R4 (Neon 3): each end of a flight is checked on its own side; "fly → out" is no pair of airports.
_b9 = dict(_b, reservations=[{'id': 1, 'type': 'other', 'title': 'DL 9999 MQT (ET) → Mystery', 'location': '', 'travelers': []},
                             {'id': 2, 'type': 'other', 'title': 'DL 7777 fly → out', 'location': '', 'travelers': []},
                             {'id': 3, 'type': 'other', 'title': 'DL 2387 MSP 08:15 → PDX 10:05', 'location': '', 'travelers': []}])
out = io.StringIO()
with contextlib.redirect_stdout(out):
    rmp.cmd_check(_CheckFake(_b9), SimpleNamespace(trip='1', fix=False, plan=None))
v = out.getvalue()
check('check flags an unknown arrival only', "'DL 9999 MQT (ET) → Mystery' names no zone or airport for its arrival:" in v, v)
check('check flags lowercase words as no airports', "'DL 7777 fly → out' names no zone or airport for its departure or arrival" in v, v)
check('check accepts two airport codes', "DL 2387" not in v, v)
check('check says nothing about zero dismissals', 'dismissed 0' not in v, v)

# P5 R4 (Sol 6, Neon 6): a bed for someone whose room starts a later night is reported for the chief to check.
b = copy.deepcopy(_ft5)
_fri = next(d for d in b['days'] if d['date'] == '2026-11-06')
_walk = next((a_ for a_ in _fri['assignments'] if 'alk-around' in (a_.get('notes') or '')), None) or _fri['assignments'][-1]
if not any(p_['user_id'] == 10 for p_ in _walk.get('participants') or []):
    _walk.setdefault('participants', []).append({'user_id': 10})
api, res, err = run_err(b, drive_fn=_drive)
_fri_bed = any(r[1].startswith('Bed') and 10 in r[2] for r in auto_people(b, _fri['id']))
# P6 R1 (Sol 7): the CHECK names the rows and the bed is left to the chief: no ⚙ bed by a hotel Crew 3 has no room at.
check('Crew 3 gets no Friday ⚙ bed from the walk-around row (CHECK instead)', not _fri_bed, auto_people(b, _fri['id']))
check('no CHECK for crew up early from home (Boise tow crew on Thursday)', not any(c.startswith('2026-11-05') for c in res['check']), res['check'])
check('a Friday bed for Crew 3 (room from Saturday) is reported', any(c.startswith('2026-11-06') and 'no stay booked that night' in c and 'no ⚙ bed written' in c for c in res['check']), (res['check'], err[-600:]))
check('the report is printed as CHECK', 'CHECK: 2026-11-06' in err, err[-600:])
# P7 R2 (Sol 6): the Friday meal that assumes Crew 3 is there carries the same diagnostic on the row, people unchanged.
_fri_meals = [r for r in auto_people(b, _fri['id']) if any(r[1].startswith(m) for m in ('Breakfast', 'Lunch', 'Dinner')) and 10 in r[2]]
check('a Friday meal naming Crew 3 says no stay is booked that night', _fri_meals and all('no stay booked that night' in r[1] for r in _fri_meals), auto_people(b, _fri['id']))
check('the flag is not part of the row\'s identity for dismissal', rmp.memory_line('2026-11-06', '18:30', AUTO + ' Dinner' + rmp.PRESENCE_FLAG.format(name='Crew 3'), [10]) == rmp.memory_line('2026-11-06', '18:30', AUTO + ' Dinner', [10]), '')
# P5 R5 (Fable F2): check repeats the last fill's CHECK lines, under the stored report, until the next fill.
out = io.StringIO()
with contextlib.redirect_stdout(out):
    rmp.cmd_check(Fake(b), SimpleNamespace(trip='1', fix=False, plan=None))
check('check repeats fill\'s CHECK lines', 'CHECK: 2026-11-06' in out.getvalue() and 'no stay booked that night' in out.getvalue(), out.getvalue()[-900:])
check('CHECK lines are not counted as tight legs', ' drive leg(s) too tight' in out.getvalue() and f"{len(res['too_tight'])} drive leg(s) too tight" in out.getvalue(), out.getvalue()[-900:])

# P5 R5 (Neon 3): check reads a three-letter code as an airport only when the app knows it (the same table as rally.ts).
_codes = set(_re.findall(r"'([A-Z ]+)'", _rg[_rg.index('const AIRPORT_ZONE'):_rg.index('flatMap(([zone, codes])')]))
_codes = {c for grp in _codes for c in grp.split()}
check('rmp.py AIRPORTS is rally.ts AIRPORT_ZONE', _codes == set(rmp.AIRPORTS) and 'MQT' in _codes and 'UIN' not in _codes, (_codes ^ set(rmp.AIRPORTS)))
_tsz = {c: z for z, grp in _re.findall(r"'([A-Za-z_/]+)': '([A-Z ]+)'", _rg[_rg.index('const AIRPORT_ZONE'):_rg.index('flatMap(([zone, codes])')]) for c in grp.split()}
check('rmp.py AIRPORT_ZONE zones match rally.ts', _tsz == dict(rmp.AIRPORT_ZONE), {k: (v, rmp.AIRPORT_ZONE.get(k)) for k, v in _tsz.items() if rmp.AIRPORT_ZONE.get(k) != v})
# P6 R2 (Astra 1, Sol 2): the CLI reads a flight's ends as rally.ts does, on the same neighbouring inputs.
for _t, _l, _exp in [('DL 4150 MQT to MSP (CT)', '', (True, True)), ('DL 4150 MQT TO MSP (CT)', '', (True, True)), ('DL 4150 · flight to Minneapolis · MQT → MSP (CT)', '', (True, True)),
                     ('DL 3911 MSP 13:10 (CT), arrival ABE 15:30', '', (True, False)), ('DL 2387 08:15 (CT)', '', (True, False)), ('DL 1 MSP 13:10 (CT)', '', (True, False)),
                     ('DL 4150 MQT MSP', '', (True, True)), ('DL 1 08:00 (CT) MQT 10:30', '', (True, True)), ('DL 4150', 'Marquette Sawyer (MQT, Eastern) → Minneapolis–St Paul (MSP, Central)', (True, True)),
                     ('Flight MSP to Marquette', '', (True, False)), ('DL 3911 Minneapolis 13:10 to Marquette 15:30', '', (False, False)), ('UA 5 UIN 13:10 → MQT 16:40 (ET)', '', (False, True)), ('Flight out of MSP 13:10 (CT)', 'MSP to UIN', (True, False)),
                     # P7 (Astra 1, Sol 1): per-end evidence
                     ('DL 4150 MQT 06:00, arrives MSP 06:25 (CT)', '', (True, True)), ('DL 4150 MQT 06:00 (ET), arrives Unlisted Field 06:25', '', (True, False)), ('DL 4150 MQT 06:00 America/New_York', '', (True, False)),
                     ('DL 3911 MSP 13:10 (CT), arrival ABE 15:30', 'MSP Terminal 1', (True, False)), ('DL 1712 PDX 05:55 (PT) → MSP 11:25 (CT)', 'MSP Terminal 1', (True, True)),
                     ('DL 3911 MSP 13:10 (CT) → ABE 15:30', 'Lehigh Valley International Airport (ABE, ET)', (True, True)), ('DL 3911 MSP 13:10 (CT) → ABE 15:30', 'Minneapolis–St Paul (MSP, Central)', (True, False))]:
    check(f'flight_ends {_t!r} {_l!r}', rmp.flight_ends(_t, _l) == _exp, (rmp.flight_ends(_t, _l), _exp))
check('_ANY_ZONE: abbreviations only in capitals, names in any case (Neon 1)', [m.group(0) for m in rmp._ANY_ZONE.finditer('est. Mt view 20:30 ET (ct) (Eastern) eastern time')] == ['ET', '(Eastern)', 'eastern time'], [m.group(0) for m in rmp._ANY_ZONE.finditer('est. Mt view 20:30 ET (ct) (Eastern) eastern time')])
check('clock conflict seen despite "est." in the text', rmp.clock_conflict('Pre-event call 20:30 ET / 18:30 MT, est. 1 h, Mt view room', '2026-11-05', 21 * 60 + 30) is not None, '')
_b10 = dict(_b, reservations=[{'id': 1, 'type': 'other', 'title': 'UA 5 UIN 13:10 → MQT 16:40 (ET)', 'location': '', 'travelers': []},
                              {'id': 2, 'type': 'other', 'title': 'DL 4150 MQT → MSP', 'location': '', 'travelers': []}])
out = io.StringIO()
with contextlib.redirect_stdout(out):
    rmp.cmd_check(_CheckFake(_b10), SimpleNamespace(trip='1', fix=False, plan=None))
v = out.getvalue()
check('check flags an unknown airport code (UIN)', "'UA 5 UIN 13:10 → MQT 16:40 (ET)' names no zone or airport for its departure:" in v, v)
check('check accepts known airport codes', 'DL 4150' not in v, v)

# P5 R5 (Opus M-2): a line left on a separate imported venue at a stage's pin is reported with the command that moves it.
_b11 = dict(_b, places=[{'id': 1, 'name': 'SS7 Lac au Sable Sud', 'lat': 47.7, 'lng': -70.2},
                        {'id': 2, 'name': 'SS7 track (organiser KMZ)', 'lat': 47.7, 'lng': -70.2, 'route_geometry': '[[47.7,-70.2],[47.75,-70.21]]'},
                        {'id': 3, 'name': 'Service park', 'lat': 47.6, 'lng': -70.1}],
            days=[{'id': 1, 'day_number': 1, 'date': '2026-11-06', 'assignments': [{'id': 11, 'place_id': 1, 'notes': 'SS7', 'participants': []}], 'notes_items': []}], reservations=[])
out = io.StringIO()
with contextlib.redirect_stdout(out):
    rmp.cmd_check(_CheckFake(_b11), SimpleNamespace(trip='1', fix=False, plan=None))
v = out.getvalue()
check('check names a stage whose line sits on another venue at its pin', "⚠ track: 'SS7 Lac au Sable Sud' has no line of its own; 'SS7 track (organiser KMZ)' (#2)" in v and "--from-venue 2 --remove-source" in v, v)
_b11['places'][0]['route_geometry'] = _b11['places'][1]['route_geometry']
out = io.StringIO()
with contextlib.redirect_stdout(out):
    rmp.cmd_check(_CheckFake(_b11), SimpleNamespace(trip='1', fix=False, plan=None))
check('once the stage has its own line: no "no line" warning, and the leftover #2 is named as a duplicate (P9 R3, Opus 5)', 'has no line of its own' not in out.getvalue() and "'SS7 track (organiser KMZ)' (#2) is used by no day and duplicates" in out.getvalue(), out.getvalue())

# P6 R1 (Astra 1, Sol 2): "to" separates a flight's ends like the arrow; an unknown arrival is flagged either way.
_b12 = dict(_b, reservations=[{'id': 1, 'type': 'other', 'title': 'DL 4150 MQT to MSP (CT)', 'location': '', 'travelers': []},
                              {'id': 2, 'type': 'other', 'title': 'Flight out of MSP 13:10 (CT)', 'location': 'MSP to UIN', 'travelers': []},
                              {'id': 3, 'type': 'other', 'title': 'Tow RRC → MTC', 'location': '', 'travelers': []}])
out = io.StringIO()
with contextlib.redirect_stdout(out):
    rmp.cmd_check(_CheckFake(_b12), SimpleNamespace(trip='1', fix=False, plan=None))
v = out.getvalue()
check('check accepts "MQT to MSP (CT)"', 'DL 4150' not in v, v)
check('check flags "MSP to UIN" for its arrival', "'Flight out of MSP 13:10 (CT)' names no zone or airport for its arrival:" in v, v)
_b12b = dict(_b, reservations=[{'id': 1, 'type': 'other', 'title': 'DL 4150 MQT TO MSP (CT)', 'location': '', 'travelers': []},
                               {'id': 2, 'type': 'other', 'title': 'DL 3911 MSP 13:10 (CT), arrival ABE 15:30', 'location': '', 'travelers': []},
                               {'id': 3, 'type': 'other', 'title': 'DL 4150 · flight to Minneapolis · MQT → MSP (CT)', 'location': '', 'travelers': []},
                               {'id': 4, 'type': 'other', 'title': 'DL 2387 08:15 (CT)', 'location': '', 'place_id': 5, 'travelers': []}])
out = io.StringIO()
with contextlib.redirect_stdout(out):
    rmp.cmd_check(_CheckFake(_b12b), SimpleNamespace(trip='1', fix=False, plan=None))
v = out.getvalue()
check('check accepts "MQT TO MSP (CT)" and the arrow after prose', 'DL 4150' not in v, v)
check('check flags a separator-free arrival with no zone basis', "'DL 3911 MSP 13:10 (CT), arrival ABE 15:30' names no zone or airport for its arrival:" in v, v)
check('a linked venue is a zone basis', 'DL 2387' not in v, v)
_b12c = dict(_b, reservations=[{'id': 1, 'type': 'other', 'title': 'DL 3911 MSP 13:10 (CT), arrival ABE 15:30', 'location': 'MSP Terminal 1', 'travelers': []},
                               {'id': 2, 'type': 'other', 'title': 'DL 4150 MQT 06:00, arrives MSP 06:25 (CT)', 'location': '', 'travelers': []},
                               {'id': 3, 'type': 'other', 'title': 'DL 3911 MSP 13:10 (CT) → ABE 15:30', 'location': 'Lehigh Valley International Airport (ABE, ET)', 'travelers': []}])
out = io.StringIO()
with contextlib.redirect_stdout(out):
    rmp.cmd_check(_CheckFake(_b12c), SimpleNamespace(trip='1', fix=False, plan=None))
v = out.getvalue()
check('check warns about a repeated origin with no arrival basis (P7, Sol 1c)', "'DL 3911 MSP 13:10 (CT), arrival ABE 15:30' names no zone or airport for its arrival:" in v, v)
check('check accepts an arrival clause and a located arrival tag (P7, Astra 1a, Sol 1d)', 'DL 4150' not in v and '→ ABE' not in v, v)
check('same_zone: Detroit and New York are one zone, Chicago is not', rmp.same_zone('America/Detroit', 'America/New_York') and not rmp.same_zone('America/Chicago', 'America/New_York'), '')
check('check leaves a tow between three-letter places alone', 'Tow RRC' not in v, v)

# P6 R1 (Opus N1, Sol 5): at a pin two stages share, the suggestion names the stage's own line, or none.
_b13 = dict(_b, places=[{'id': 70, 'name': 'Lac Plongeon · SS4/11', 'lat': 47.7, 'lng': -70.2},
                        {'id': 74, 'name': 'Lac au Sable Sud · SS7', 'lat': 47.7, 'lng': -70.2},
                        {'id': 75, 'name': 'Lac au Sable Sud track · SS7', 'lat': 47.7, 'lng': -70.2, 'route_geometry': '[[47.7,-70.2],[47.75,-70.21]]'},
                        {'id': 76, 'name': 'Lac Plongeon track · SS4/11', 'lat': 47.7, 'lng': -70.2, 'route_geometry': '[[47.7,-70.2],[47.6,-70.3]]'}],
            days=[{'id': 1, 'day_number': 1, 'date': '2026-10-31', 'assignments': [{'id': 11, 'place_id': 70, 'notes': 'SS4', 'participants': []}, {'id': 12, 'place_id': 74, 'notes': 'SS7', 'participants': []}], 'notes_items': []}], reservations=[])
out = io.StringIO()
with contextlib.redirect_stdout(out):
    rmp.cmd_check(_CheckFake(_b13), SimpleNamespace(trip='1', fix=False, plan=None))
v = out.getvalue()
check('the shared-pin suggestion names each stage\'s own line', "'Lac Plongeon · SS4/11' --from-venue 76 --remove-source" in v and "'Lac au Sable Sud · SS7' --from-venue 75 --remove-source" in v, v)
check('never the other stage\'s line', "'Lac Plongeon · SS4/11' --from-venue 75" not in v, v)
_b13['places'][2]['name'] = 'Imported track A'; _b13['places'][3]['name'] = 'Imported track B'
out = io.StringIO()
with contextlib.redirect_stdout(out):
    rmp.cmd_check(_CheckFake(_b13), SimpleNamespace(trip='1', fix=False, plan=None))
v = out.getvalue()
check('an ambiguous pin gets no ready-to-run command', '--from-venue ID' in v and '--from-venue 75 --remove-source' not in v and '--from-venue 76 --remove-source' not in v and 'none is clearly this stage' in v, v)

# P6 R1 (Opus N2, N5): a line saved finish → start, and rows left off the drive, are reported.
_b14 = dict(_b, places=[{'id': 1, 'name': 'SS1 Nehalem', 'lat': 45.9, 'lng': -123.1, 'route_geometry': '[[45.97,-123.3],[45.95,-123.2],[45.9,-123.1]]'}],
            days=[{'id': 1, 'day_number': 1, 'date': '2026-11-08', 'assignments': [{'id': 11, 'place_id': 1, 'notes': 'SS1', 'participants': [], 'assignment_time': '09:00', 'route_excluded': True}], 'notes_items': []}], reservations=[])
out = io.StringIO()
with contextlib.redirect_stdout(out):
    rmp.cmd_check(_CheckFake(_b14), SimpleNamespace(trip='1', fix=False, plan=None))
v = out.getvalue()
check('check reports a reversed stage line', "⚠ track: 'SS1 Nehalem' runs finish → start" in v and 'Reverse it' in v, v)
check('check lists off-route rows', 'off route: 1 row(s)' in v and '2026-11-08 09:00 SS1' in v, v)
_b14['days'][0]['assignments'][0]['notes'] = 'Recce run (DL 3911 lands MQT 15:30, drivers back at service)'
out = io.StringIO()
with contextlib.redirect_stdout(out):
    rmp.cmd_check(_CheckFake(_b14), SimpleNamespace(trip='1', fix=False, plan=None))
check('a cut off-route row is marked with …, never an unclosed "(" (Opus N7)', 'Recce run (DL 3911 lands MQT 15:30, driv…' in out.getvalue(), out.getvalue())

# P6 R1 (Sol 2): a call timed with none of its written clocks is a clock conflict; a matching clock is not.
check('clock conflict: 21:30 against 20:30 ET / 18:30 MT / 17:30 PT', rmp.clock_conflict('Pre-event call 20:30 ET / 18:30 MT / 17:30 PT', '2026-11-05', 21 * 60 + 30) == 'timed 21:30, written 20:30 ET / 18:30 MT / 17:30 PT', rmp.clock_conflict('Pre-event call 20:30 ET / 18:30 MT / 17:30 PT', '2026-11-05', 21 * 60 + 30))
check('no conflict when the time is one of the clocks', rmp.clock_conflict('Pre-event call 20:30 ET / 18:30 MT / 17:30 PT', '2026-11-05', 18 * 60 + 30) is None and rmp.clock_conflict('Dinner 18:00 ET', '2026-11-05', 19 * 60) is None, '')
_b15 = dict(_b, days=[{'id': 1, 'day_number': 1, 'date': '2026-11-05', 'assignments': [], 'notes_items': [{'id': 5, 'text': 'Pre-event call 20:30 ET / 18:30 MT / 17:30 PT', 'time': '21:30'}]}], reservations=[])
out = io.StringIO()
with contextlib.redirect_stdout(out):
    rmp.cmd_check(_CheckFake(_b15), SimpleNamespace(trip='1', fix=False, plan=None))
check('check warns about the clock conflict', "⚠ clock: 2026-11-05 'Pre-event call 20:30 ET / 18:30 MT / 17:30 PT' is timed 21:30, written" in out.getvalue(), out.getvalue())

# Panel v1 R3: check names the crew map's not-yet-routed drives per day, from the share link's own answer, and reports
# nothing (never a partial count) when there is no link or the answer has an unexpected shape.
_legs = [{'day': 1, 'routed': True, 'path': [[45, -84], [45.1, -84.1]]}, {'day': 1, 'routed': False, 'path': [[45, -84], [46, -85]]},
         {'day': 2, 'routed': False, 'path': [[45, -84], [46, -85]]}, {'day': 2, 'routed': False, 'path': [[45, -84], [46, -85]]}]
for _shared, _want in [({'rmp_roads': _legs}, {1: 1, 2: 2}), ({'rmp_roads': []}, {}), (None, {}), ({'rmp_roads': 'x'}, {}),
                       ({'rmp_roads': _legs + [{'day': 3, 'routed': 'no', 'path': []}]}, {}), ({'rmp_roads': _legs + [{'day': True, 'routed': False, 'path': []}]}, {}),
                       ({'rmp_roads': _legs[:1] + [{'routed': False, 'path': []}]}, {}), ({'rmp_roads': [dict(_legs[1], path=None)]}, {})]:
    _f = Fake({'days': [], '_share_link': {'token': 't'}, '_shared': _shared})
    check(f'R3: crew-map estimates {str(_shared)[:40]}', rmp.crew_map_estimates(_f, 1) == _want)
check('R3: no share link, no estimates', rmp.crew_map_estimates(Fake({'days': []}), 1) == {})
check('R3: a link answer that is not an object', rmp.crew_map_estimates(Fake({'days': [], '_share_link': [{'id': 1}]}), 1) == {})
_b2 = dict(_b, _share_link={'token': 't'}, _shared={'rmp_roads': [{'day': 1, 'routed': False, 'path': [[45, -84], [46, -85]]}]})
out = io.StringIO()
with contextlib.redirect_stdout(out):
    rmp.cmd_check(_CheckFake(_b2), SimpleNamespace(trip='1', fix=False, plan=None))
check('R3: check prints the day\'s crew-map line', 'crew map: 1 drive not routed yet' in out.getvalue())

print('fill: all checks passed' if not fails else f'fill: {fails} check(s) failed')
sys.exit(1 if fails else 0)

# P7: a typed Flight's or Rental's own endpoint zones win over its text (the app's rmpStructuredZones).
check('endpoint_ends: a typed flight with two zoned endpoints has both ends', rmp.endpoint_ends({'type': 'flight', 'endpoints': [{'role': 'from', 'timezone': 'America/Detroit'}, {'role': 'to', 'lat': 44.88, 'lng': -93.22}]}) == (True, True), '')
check('endpoint_ends: an endpoint with neither zone nor coordinates says nothing', rmp.endpoint_ends({'type': 'flight', 'endpoints': [{'role': 'from', 'timezone': 'America/Detroit'}, {'role': 'to', 'name': 'Unlisted Field'}]}) == (True, None), '')
check('endpoint_ends: a text-typed booking has no endpoint ends', rmp.endpoint_ends({'type': 'other', 'title': 'DL 4150 MQT → MSP'}) == (None, None), '')
check('endpoint_ends: metadata zones count', rmp.endpoint_ends({'type': 'car', 'metadata': {'departure_timezone': 'America/Chicago', 'arrival_timezone': 'America/Detroit'}}) == (True, True), '')
_b13 = dict(_b, reservations=[{'id': 1, 'type': 'flight', 'title': 'DL 3911', 'location': '', 'travelers': [{'user_id': 1}],
                               'endpoints': [{'role': 'from', 'code': 'MSP', 'timezone': 'America/Chicago'}, {'role': 'to', 'code': 'ABE', 'lat': 40.65, 'lng': -75.44}]},
                              {'id': 2, 'type': 'flight', 'title': 'DL 4150', 'location': '', 'travelers': [],
                               'endpoints': [{'role': 'from', 'code': 'MQT', 'timezone': 'America/Detroit'}, {'role': 'to', 'name': 'Unlisted Field'}]}])
with contextlib.redirect_stdout(io.StringIO()) as _out13:
    rmp.cmd_check(_CheckFake(_b13), SimpleNamespace(trip='1', fix=False, plan=None))
_o13 = _out13.getvalue()
check('check: a typed flight with zoned endpoints gets no zone warning (P7)', "'DL 3911' names no zone" not in _o13, _o13)
check('check: a typed flight whose arrival endpoint has no zone basis is flagged for its arrival (P7)', "'DL 4150' names no zone or airport for its arrival" in _o13, _o13)
check('check: a flight with no travelers is flagged (F1)', "'DL 4150' has no travelers" in _o13 and "'DL 3911' has no travelers" not in _o13, _o13)

# P7 R1 (Astra 1): each field splits on its own: an arrow in the location must not stop the title's arrival clause.
check('flight_ends: arrival clause in the title with an arrow in the location keeps both ends', rmp.flight_ends('DL 4150 MQT 06:00, arrives MSP 06:25 (CT)', 'Marquette → Minneapolis') == (True, True), str(rmp.flight_ends('DL 4150 MQT 06:00, arrives MSP 06:25 (CT)', 'Marquette → Minneapolis')))
check('flight_ends: the same title with an empty location is unchanged', rmp.flight_ends('DL 4150 MQT 06:00, arrives MSP 06:25 (CT)', '') == (True, True), '')
# P7 R1 (Sol 3): a linked venue that is the flight's origin is no arrival evidence.
check('linked_place_is_origin: the departure airport\'s venue', rmp.linked_place_is_origin('DL 4150 MQT 06:00 (ET) → Unlisted Field 06:25', '', 'Sawyer/MQT') is True, '')
check('linked_place_is_origin: a Marquette venue for a flight out of Marquette', rmp.linked_place_is_origin('DL 4150 Marquette 06:00 (ET), arrives Unlisted Field 06:25', '', 'Marquette Sawyer International') is True, '')
check('linked_place_is_origin: the destination\'s venue is not the origin', rmp.linked_place_is_origin('DL 3911 MSP 13:10 (CT), arrival ABE 15:30', '', 'RRC shop (MQT)') is False and rmp.linked_place_is_origin('DL 3911 MSP 13:10 (CT) → MQT 15:30', '', 'RRC shop (MQT)') is False, '')
# P7 R2 (Sol 3): each field on its own: the origin repeated in Location is still the origin; a genuine destination is not.
check('linked_place_is_origin: the origin repeated in Location', rmp.linked_place_is_origin('DL 4150 MQT 06:00 (ET) → Unlisted Field 06:25', 'Sawyer International Airport (MQT)', 'Sawyer International Airport (MQT)') is True, '')
check('linked_place_is_origin: a genuine linked destination', rmp.linked_place_is_origin('DL 3911 MSP 13:10 (CT) → Unlisted Field 15:30', 'RRC shop, Marquette', 'RRC shop') is False, '')
check('linked_place_is_origin: an arrival code in an unsplit Location', rmp.linked_place_is_origin('DL 3911 MSP 13:10 (CT) → MQT 15:30', 'Sawyer (MQT)', 'Sawyer (MQT)') is False, '')
_b14 = dict(_b, places=[{'id': 9, 'name': 'Sawyer/MQT', 'lat': 46.35, 'lng': -87.4}, {'id': 10, 'name': 'RRC shop (MQT)', 'lat': 46.55, 'lng': -87.4}],
            reservations=[{'id': 1, 'type': 'other', 'title': 'DL 4150 MQT 06:00 (ET) → Unlisted Field 06:25', 'location': '', 'travelers': [], 'place_id': 9},
                          {'id': 2, 'type': 'other', 'title': 'DL 3911 MSP 13:10 (CT), arrival ABE 15:30', 'location': '', 'travelers': [], 'place_id': 10}])
with contextlib.redirect_stdout(io.StringIO()) as _out14:
    rmp.cmd_check(_CheckFake(_b14), SimpleNamespace(trip='1', fix=False, plan=None))
_o14 = _out14.getvalue()
check('check: a flight linked to its origin airport is still asked for its arrival (Sol 3)', "'DL 4150 MQT 06:00 (ET) → Unlisted Field 06:25' names no zone or airport for its arrival" in _o14, _o14)
check('check: a flight linked to its destination venue is not asked (Sol 3)', "'DL 3911" not in _o14, _o14)
check('check: a typed flight with no endpoints gets the form advice (Fable F5)', 'pick its airports' in (lambda: (contextlib.redirect_stdout(_o := io.StringIO()).__enter__(), rmp.cmd_check(_CheckFake(dict(_b, reservations=[{'id': 3, 'type': 'flight', 'title': 'DL 1712', 'location': '', 'travelers': [{'user_id': 1}], 'endpoints': []}])), SimpleNamespace(trip='1', fix=False, plan=None)), _o.getvalue())[-1])(), '')

