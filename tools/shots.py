#!/usr/bin/env python3
"""Screenshot pass for WP3/WP2 acceptance: desktop + phone screens and the printout (PDF).

    python3 tools/shots.py BASE_URL EMAIL PASSWORD_FILE TRIP_ID OUT_DIR

Needs Python Playwright with Chromium. Writes PNGs, print.pdf (desktop width) and
print-phone.pdf (phone width) into OUT_DIR, and fails if app chrome (the phone bottom bar
or any other fixed element) shows on the printout. The old fuel page link must open the Fuel note with its
worked-out plan (P9: the fuel plan lives in the Fuel and Car notes), and with a full Car note the plan's table must
be visible in a visible note window, the app not turned white (P9 R5).
"""
import pathlib
import sys

from playwright.sync_api import sync_playwright

base, email, pwfile, trip, out = sys.argv[1].rstrip('/'), sys.argv[2], sys.argv[3], sys.argv[4], pathlib.Path(sys.argv[5])
out.mkdir(parents=True, exist_ok=True)
pw = pathlib.Path(pwfile).read_text().strip()


CHROME_JS = """() => [...document.querySelectorAll('body *')].filter(e => {
  if (e.closest('.rmp-print')) return false
  const cs = getComputedStyle(e); if (cs.position !== 'fixed' || cs.display === 'none' || cs.visibility === 'hidden') return false
  const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0
}).map(e => e.tagName + '.' + String(e.className).slice(0, 40))"""


def no_chrome(page, where):
    for media in ('screen', 'print'):
        page.emulate_media(media=media)
        left = page.evaluate(CHROME_JS)
        assert not left, f'{where} ({media}): app chrome visible: {left}'
    page.emulate_media(media='screen')


NOTE_FUEL_JS = """() => {
  const t = document.querySelector('[data-rmp-note-fuel] .rmp-table'); if (!t) return 'no fuel table (does the trip have a full Car note?)'
  const r = t.getBoundingClientRect(); if (!(r.width > 0 && r.height > 0)) return 'fuel table is hidden (0x0)'
  const f = t.closest('.fixed'); if (f && getComputedStyle(f).display === 'none') return 'the note window is hidden'
  const bg = getComputedStyle(document.body).backgroundColor
  return document.documentElement.classList.contains('dark') && bg === 'rgb(255, 255, 255)' ? 'the app turned white behind the note' : ''
}"""


def note_fuel_visible(page, where):
    """P9 R5: the fuel table under a full Car note must show, inside a visible note window, on the app's own page."""
    page.wait_for_timeout(1500)
    bad = page.evaluate(NOTE_FUEL_JS)
    assert not bad, f'{where}: {bad}'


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
    shot(pg, '03-trip', wait=9000)  # route overview: every day's drive in its own colour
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
    no_chrome(pg, 'desktop print')
    pg.emulate_media(media='print')
    pg.pdf(path=str(out / 'print.pdf'), format='Letter', print_background=True)
    pg.emulate_media(media='screen')
    # The retired fuel page's link opens the Fuel note, its plan under the text.
    pg.goto(f'{base}/trips/{trip}/fuel')
    pg.locator('[data-rmp-note-fuel]').first.wait_for(timeout=15000)
    note_fuel_visible(pg, 'desktop Fuel note')
    shot(pg, '09b-fuel-note', wait=1500)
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
    # Printing from the phone (or a narrow print preview) lays the page out at phone width:
    # that is where TREK's bottom bar used to land on every sheet.
    mp.goto(f'{base}/trips/{trip}/print')
    shot(mp, '13-phone-print', wait=8000)
    no_chrome(mp, 'phone print')
    mp.emulate_media(media='print')
    mp.pdf(path=str(out / 'print-phone.pdf'), format='Letter', print_background=True)
    mp.emulate_media(media='screen')
    mp.goto(f'{base}/trips/{trip}/fuel')
    mp.locator('[data-rmp-note-fuel]').first.wait_for(timeout=15000)
    note_fuel_visible(mp, 'phone Fuel note')
    shot(mp, '14-phone-fuel-note', wait=1500)
    b.close()
print('shots in', out)
