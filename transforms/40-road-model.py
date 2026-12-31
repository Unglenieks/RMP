"""Use the identical wire validator in the two independently compiled TREK packages."""
import shutil
import sys
from pathlib import Path

root = Path(sys.argv[1])
target = root / 'client/src/rmp/roadModel.ts'
if target.exists():
    raise SystemExit('upstream collision with RMP roadModel')
shutil.copyfile(root / 'server/src/rmp/roadModel.ts', target)

# Crew Book selectors must agree with the signed-out allowlist, even for duplicate titles.
target = root / 'client/src/rmp/crewRoles.ts'
if target.exists():
    raise SystemExit('upstream collision with RMP crewRoles')
shutil.copyfile(root / 'shared/src/rmp/crewBrief.ts', target)
