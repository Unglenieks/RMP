#!/usr/bin/env python3
"""Smoke helper: on each day of TRIP, stops timed 00:00-03:59 must be stored after every later-evening stop."""
import json, pathlib, sys
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import rmp  # noqa: E402

api = rmp.Api(); api.login()
b = api.call('GET', f'/trips/{sys.argv[1]}/bundle')
bad = []
for d in b['days']:
    rows = sorted(d.get('assignments', []), key=lambda a: a['order_index'])
    times = [rmp.mins(a.get('assignment_time') or (a.get('place') or {}).get('place_time')) for a in rows]
    seen_evening = False
    for t in times:
        if t is None:
            continue
        if t >= 18 * 60:
            seen_evening = True
        if t < rmp.CUTOFF and not seen_evening and any(x is not None and x >= 18 * 60 for x in times):
            bad.append((d['date'], t))
if bad:
    sys.exit(f'overnight stops stored before the evening: {bad}')
print('overnight order OK')
