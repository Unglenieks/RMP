#!/usr/bin/env python3
"""Screenshot pass for WP3/WP2 acceptance: desktop + phone screens and the printout (PDF).

    python3 tools/shots.py BASE_URL EMAIL PASSWORD_FILE TRIP_ID OUT_DIR

Needs Python Playwright with Chromium. Writes PNGs and print.pdf into OUT_DIR.
"""
import pathlib
import sys

from playwright.sync_api import sync_playwright

base, email, pwfile, trip, out = sys.argv[1].rstrip('/'), sys.argv[2], sys.argv[3], sys.argv[4], pathlib.Path(sys.argv[5])
out.mkdir(parents=True, exist_ok=True)
pw = pathlib.Path(pwfile).read_text().strip()


def shot(page, name, full=False, wait=2500):
    page.wait_for_timeout(wait)
    page.screenshot(path=str(out / f'{name}.png'), full_page=full)


with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width': 1440, 'height': 900}, color_scheme='dark')
    pg = ctx.new_page()
    pg.goto(base + '/login')
    shot(pg, '01-login')
    pg.fill('input[type=email]', email)
    pg.fill('input[type=password]', pw)
    pg.keyboard.press('Enter')
    pg.wait_for_url('**/dashboard**', timeout=20000)
    shot(pg, '02-dashboard', wait=4000)
    pg.goto(f'{base}/trips/{trip}')
    shot(pg, '03-trip', wait=6000)
    try:
        pg.get_by_text('Friday · Leg 1').first.click()
        shot(pg, '04-friday', wait=3000)
    except Exception as e:  # noqa: BLE001
        print('friday:', e)
    pg.goto(f'{base}/trips/{trip}?tab=collab')
    shot(pg, '05-collab', wait=4000)
    pg.goto(f'{base}/settings?tab=about')
    shot(pg, '06-about', wait=3000)
    pg.goto(f'{base}/settings')
    shot(pg, '07-settings', wait=3000)
    pg.goto(f'{base}/admin')
    shot(pg, '08-admin', wait=3000)
    pg.goto(f'{base}/trips/{trip}/print?rev=REV%2001-01')
    shot(pg, '09-print', full=True, wait=8000)
    pg.emulate_media(media='print')
    pg.pdf(path=str(out / 'print.pdf'), format='Letter', print_background=True)
    m = b.new_context(viewport={'width': 390, 'height': 844}, color_scheme='dark', is_mobile=True, has_touch=True,
                      storage_state=ctx.storage_state())
    mp = m.new_page()
    mp.goto(f'{base}/dashboard')
    shot(mp, '10-phone-dashboard', wait=5000)
    mp.goto(f'{base}/trips/{trip}')
    shot(mp, '11-phone-trip', wait=6000)
    try:
        mp.get_by_text('More').last.click()
        shot(mp, '12-phone-more', wait=2000)
    except Exception as e:  # noqa: BLE001
        print('more:', e)
    b.close()
print('shots in', out)
