"""Rally wording: replace TREK's holiday-trip words and examples in user-facing English text.

RMP is used by a rally service crew, not tourists. The field test (Big White Winter Rally 2026,
car 901) and its Panel listed the words a crew chief trips over. Each pair below is anchored:
when upstream changes a string, the build stops with the missing anchor so it is looked at,
instead of silently shipping TREK's text again. Runs after 10-rename (TREK → RMP).

Rules: English locale and a short list of hard-coded strings; meaning-preserving where TREK's
feature stays (a "Guided tour" booking type is still TREK's tour type, now labelled for rally
paperwork); the required AGPL attribution stays in About (rmp/about.ts) and the source link stays
on the share page.
"""
import pathlib
import sys

root = pathlib.Path(sys.argv[1])
count = 0


def replace(path: str, pairs: list[tuple[str, str]]) -> None:
    global count
    p = root / path
    if not p.exists():
        sys.exit(f'rally-words: file missing upstream: {path} (update transforms/20-rally-words.py)')
    s = p.read_text()
    for old, new in pairs:
        if old not in s:
            sys.exit(f'rally-words: anchor not found in {path}: {old[:70]!r}')
        s = s.replace(old, new)
        count += 1
    p.write_text(s)


EN = 'shared/src/i18n/en/'

replace(EN + 'dashboard.ts', [
    ("'dashboard.members': 'Buddies'", "'dashboard.members': 'Crew'"),
    ("'dashboard.card.buddies': 'Buddies'", "'dashboard.card.buddies': 'Crew'"),
    ("'dashboard.mobile.buddies': 'Buddies'", "'dashboard.mobile.buddies': 'Crew'"),
    ("'dashboard.newTripSub': 'Plan a new trip from scratch'", "'dashboard.newTripSub': 'Start a new event or car plan'"),
    ("'dashboard.hero.travelers': '{count} travelers'", "'dashboard.hero.travelers': '{count} people'"),
    ("'dashboard.hero.travelers.one': '{count} traveler'", "'dashboard.hero.travelers.one': '{count} person'"),
    ("'dashboard.hero.destinations': '{count} destinations'", "'dashboard.hero.destinations': '{count} venues'"),
    ("'dashboard.hero.destinations.one': '{count} destination'", "'dashboard.hero.destinations.one': '{count} venue'"),
    ("'dashboard.places': 'Places'", "'dashboard.places': 'Venues'"),
    ("'dashboard.pass.places': 'Places'", "'dashboard.pass.places': 'Venues'"),
    ("'dashboard.upcoming.title': 'Upcoming reservations'", "'dashboard.upcoming.title': 'Upcoming bookings'"),
    ("'dashboard.mobile.places': 'Places'", "'dashboard.mobile.places': 'Venues'"),
])
replace(EN + 'reservations.ts', [
    ("'reservations.type.tour': 'Guided tour'", "'reservations.type.tour': 'Entry, permits & tickets'"),
    ("'reservations.titlePlaceholder': 'e.g. Lufthansa LH123, Hotel Adlon, ...'",
     "'reservations.titlePlaceholder': 'e.g. UA 1823 ORD → SEA, The Inn at Big White, Service spot 27'"),
    ("'reservations.locationPlaceholder': 'Address, Airport, Hotel...'",
     "'reservations.locationPlaceholder': 'Address, airport, service park…'"),
    ("'reservations.travelers.label': 'Travelers'", "'reservations.travelers.label': 'People'"),
    ("'reservations.travelers.assign': 'Assign travelers'", "'reservations.travelers.assign': 'Assign people'"),
])
replace(EN + 'places.ts', [
    ("'places.formNamePlaceholder': 'e.g. Eiffel Tower'", "'places.formNamePlaceholder': 'e.g. Service park · Westridge lot'"),
])
replace(EN + 'packing.ts', [
    ("'packing.newCategoryPlaceholder': 'List name (e.g. Clothing)'", "'packing.newCategoryPlaceholder': 'List name (e.g. Trailer load)'"),
])
replace(EN + 'admin.ts', [
    ("'admin.packingTemplates.categoryName': 'Category name (e.g. Clothing)'",
     "'admin.packingTemplates.categoryName': 'Category name (e.g. Trailer load)'"),
])
# The day-note editor's one text box carries the time first (the rally plan's convention), then details.
replace(EN + 'dayplan.ts', [
    ("'dayplan.noteSubtitle': 'Daily Note'", "'dayplan.noteSubtitle': 'Time and details'"),
    ("'notes.bodyPlaceholder': 'Details, links, reminders…'",
     "'notes.bodyPlaceholder': 'Start with the time (24 h), then details: 18:30 Dinner at the inn. 00:00–03:59 is the night after the day.'"),
])
replace(EN + 'members.ts', [
    ("'People without an account. They can be assigned to costs, packing and tasks, but cannot sign in.'",
     "'Crew and drivers without an account. They can be put on rows, bookings and lists, but cannot sign in.'"),
])
replace(EN + 'settings.ts', [
    ("'First day of the week in every date picker. Vacay has its own setting.'", "'First day of the week in every date picker.'"),
    ("'Automatically draw the route for every flight, train and other booking on the map, no need to switch it on per item.'",
     "'Automatically draw the route for every travel booking on the map, no need to switch it on per item.'"),
])
replace(EN + 'todo.ts', [
    ("'todo.newCategory': 'List name'", "'todo.newCategory': 'List name, or the whole list: Every service: Wheel nuts; Brake fluid; Tires'"),
    ("'todo.newItem': 'New task'", "'todo.newItem': 'First task'"),
])
replace(EN + 'mobileTrip.ts', [
    ("'mobileTrip.travel': 'Travel'", "'mobileTrip.travel': 'Today'"),
])
# Share page: RRC's page for crew and clients. The source link (AGPL §13) stays; TREK's credit lives in About.
replace(EN + 'shared.ts', [
    ("'shared.places': 'places'", "'shared.places': 'venues'"),
    ("'shared.places.one': 'place'", "'shared.places.one': 'venue'"),
    ("'shared.footerTagline': 'The travel planner you host yourself. Open source.'",
     "'shared.footerTagline': 'Radix Racing Collective movement plan. Source code (AGPL):'"),
])
replace('client/src/pages/sharedTrip/SharedChrome.tsx', [
    ("""            Made with <Heart size={12} strokeWidth={2.4} className="fill-current text-danger" aria-label="love" /> by Maurice
""", """            Radix Racing Collective
"""),
    ("""            GitHub
          </a>""", """            RMP source
          </a>"""),
])
replace('server/src/nest/notifications/mailer/email-html.ts', [
    ("""${s.madeWith} <span style="color: #ef4444;">&hearts;</span> by Maurice &middot; <a href="https://github.com/liketrek/TREK" style="color: #9ca3af; text-decoration: none;">GitHub</a>""",
     """Radix Racing Collective &middot; <a href="https://github.com/Unglenieks/RMP" style="color: #9ca3af; text-decoration: none;">RMP source</a>"""),
])
replace('client/src/pages/LoginPage.tsx', [
    ('placeholder="admin"', 'placeholder="First Last"'),
])
print(f'rally words: {count} strings')
