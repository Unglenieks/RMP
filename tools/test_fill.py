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
        if method == 'GET':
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
        if method == 'POST':
            self.next_id += 1
            day.setdefault('notes_items', []).append({'id': self.next_id, 'text': body['text'], 'time': body['time']})
            self.added.append(body)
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

# Import keeps every person on a place-less row: validate measures the stored text (Panel FT2 R4, Astra).
plan = {'people': [{'key': k, 'name': f'Person {k} with a long name'} for k in 'abcd'], 'groups': {}}
long_row = {'text': 'x' * 470, 'who': list('abcd')}
check('rendered row longer than 500 is caught', len(rmp.row_text(plan, long_row)) > 500, len(rmp.row_text(plan, long_row)))

# The planner's drive chips (overlay rmp/tow.ts) read towing with the same rules as fill (Panel FT2 R5, Sol).
import re as _re
tow_ts = (pathlib.Path(__file__).parent.parent / 'overlay/client/src/rmp/tow.ts').read_text()
rules = json.loads((pathlib.Path(__file__).parent / 'fill-rules.json').read_text())['drive_legs']
js = {k: _re.search(rf'^const {k} = /(.*)/i$', tow_ts, _re.M).group(1) for k in ('TOW', 'UNTOW')}
check('tow.ts TOW matches fill-rules', js['TOW'] == rules['tow_match'], (js['TOW'], rules['tow_match']))
check('tow.ts UNTOW matches fill-rules', js['UNTOW'] == rules['untow_match'], (js['UNTOW'], rules['untow_match']))

print('fill: all checks passed' if not fails else f'fill: {fails} check(s) failed')
sys.exit(1 if fails else 0)
