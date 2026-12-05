"""Rename the product in user-facing text: TREK -> RMP. Runs on a fresh upstream checkout.

Scripted rather than diffed because the name appears hundreds of times and the strings
change with every upstream release. Rules:
  * English locale (shared/src/i18n/en): every string literal, except system_notice.ts,
    which holds the upstream maintainer's own words and stays attributed to TREK.
  * A short allowlist of client/server files with hard-coded user-visible strings.
  * index.html and the PWA manifest.
Identifiers such as TREK_PLACES_URL are never touched (the regex needs a whole word that
is not followed by _ or a letter, and string literals only).
Fails loudly when an expected anchor is missing, so an upstream change is noticed.
"""
import pathlib
import re
import sys

root = pathlib.Path(sys.argv[1])
NAME, LONG = 'RMP', 'Radix Movement Plan'
SOURCE_URL = 'https://github.com/Unglenieks/RMP'
word = re.compile(r'(?<![/\w.-])TREK\b(?![_A-Za-z])')  # not in URLs/paths (liketrek/TREK)
lit = re.compile(r"""('(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`)""")
jsx_text = re.compile(r'>([^<>{}\n]*\bTREK\b[^<>{}\n]*)<')
count = 0


def rename_literals(path: pathlib.Path, jsx: bool = False) -> None:
    global count
    if not path.exists():
        sys.exit(f'rename: file missing upstream: {path.relative_to(root)} (update the list in transforms/10-rename.py)')
    s = path.read_text()
    t = lit.sub(lambda m: word.sub(NAME, m.group(0)), s)
    if jsx:
        t = jsx_text.sub(lambda m: '>' + word.sub(NAME, m.group(1)) + '<', t)
    n = len(word.findall(s)) - len(word.findall(t))
    if n:
        count += n
        path.write_text(t)


def replace(path: str, pairs: list[tuple[str, str]]) -> None:
    p = root / path
    if not p.exists():
        sys.exit(f'rename: file missing upstream: {path} (update transforms/10-rename.py)')
    s = p.read_text()
    for old, new in pairs:
        if old not in s:
            sys.exit(f'rename: anchor not found in {path}: {old[:60]!r}')
        s = s.replace(old, new)
    p.write_text(s)


SKIP = {'system_notice.ts'}
for f in sorted((root / 'shared/src/i18n/en').glob('*.ts')):
    if f.name not in SKIP:
        rename_literals(f)

# Hard-coded user-visible strings outside the locale.
for rel in [
    'client/src/components/shared/ErrorBoundary.tsx',
    'client/src/components/shared/TripLoadingSplash.tsx',
    'client/src/mobile/screens/trip/MTripLoadingSplash.tsx',
    'client/src/pages/sharedTrip/SharedChrome.tsx',
    'client/src/mobile/screens/settings/MSettings.tsx',
    'client/src/components/Layout/Navbar.tsx',
    'client/src/mobile/screens/dashboard/MDashboard.tsx',
    'client/src/pages/LoginPage.tsx',
    'client/src/pages/login/AppLogin.tsx',
    'server/src/nest/notifications/mailer/email-html.ts',
    'server/src/nest/notifications/mailer/mailer.service.ts',
    'server/src/nest/notifications/transports/webhook.service.ts',
    'server/src/nest/notifications/transports/ntfy.service.ts',
    # Panel FT-R1: wordmark alt text in the user menus, the MFA backup-code printout, the passkey prompt
    # (rpName) and the share-sheet title.
    'client/src/components/Layout/UserMenuFooter.tsx',
    'client/src/mobile/screens/dashboard/MUserMenu.tsx',
    'client/src/components/Settings/useAccountSettings.ts',
    'server/src/nest/auth/webauthn-config.service.ts',
    'client/src/utils/fileShare.ts',
]:
    rename_literals(root / rel, jsx=rel.endswith('.tsx') or rel.endswith('email-html.ts'))

replace('shared/src/i18n/en/login.ts', [
    ("'login.tagline': 'Your Trips.\\nYour Plan.'", "'login.tagline': 'Every move.\\nPlanned.'"),
    ("'Plan trips collaboratively with interactive maps, budgets, and real-time sync.'",
     "'Radix Racing Collective movement plans, shared live with the crew.'"),
])
replace('server/src/nest/notifications/mailer/email-html.ts', [
    ('Travel Resource &amp; Exploration Kit', LONG),
])
# "Shared via RMP" on the public share page links to RMP's own source (AGPL).
replace('client/src/pages/sharedTrip/SharedChrome.tsx', [('https://github.com/liketrek/TREK', SOURCE_URL)])
replace('client/index.html', [
    ('<title>TREK</title>', f'<title>{NAME}</title>'),
    ('content="TREK"', f'content="{NAME}"'),
    ('<meta name="theme-color" content="#09090b" />', '<meta name="theme-color" content="#070b16" />'),
])
replace('client/vite.config.js', [
    ("name: 'TREK \\u2014 Travel Planner'", f"name: '{LONG}'"),
    ("short_name: 'TREK'", f"short_name: '{NAME}'"),
    ("description: 'Travel Resource & Exploration Kit'", "description: 'Movement plans for Radix Racing Collective'"),
    ("theme_color: '#111827'", "theme_color: '#070b16'"),
    ("background_color: '#0f172a'", "background_color: '#070b16'"),
])
print(f'rename: {count} strings')
