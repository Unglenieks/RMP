"""Swap TREK's binary marks for RMP's (TREK's trademark policy: a modified version drops them).

* Delete TREK's loading GIFs (unused upstream, but they ship in public/).
* Replace the PNG mark embedded in notification e-mails with branding/email-logo-96.png.
"""
import base64
import pathlib
import re
import sys

root = pathlib.Path(sys.argv[1])
here = pathlib.Path(__file__).resolve().parent.parent

for gif in ('trek-loading-dark.gif', 'trek-loading-light.gif'):
    (root / 'client/public/icons' / gif).unlink(missing_ok=True)

p = root / 'server/src/nest/notifications/mailer/email-logo.ts'
s = p.read_text()
png = base64.b64encode((here / 'branding/email-logo-96.png').read_bytes()).decode()
t, n = re.subn(r"Buffer\.from\(\s*'[A-Za-z0-9+/=]+',\s*'base64',?\s*\)", f"Buffer.from('{png}', 'base64')", s)
if n != 1:
    sys.exit('assets: e-mail logo literal not found in email-logo.ts')
t = t.replace("filename: 'trek-logo.png'", "filename: 'rmp-logo.png'")
p.write_text(t)
print('assets: gifs removed, e-mail logo replaced')
