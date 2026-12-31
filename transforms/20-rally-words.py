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
    ("'reservations.type.hotel': 'Accommodation'", "'reservations.type.hotel': 'Lodging'"),
    ("'reservations.titlePlaceholder': 'e.g. Lufthansa LH123, Hotel Adlon, ...'",
     "'reservations.titlePlaceholder': 'e.g. Crew lodging, Service bay 14, Light tower rental'"),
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
# The day-note editor: a Time field (rmp/noteTime.tsx) and the Details box; both are TREK's one note text.
replace(EN + 'dayplan.ts', [
    ("'dayplan.noteSubtitle': 'Daily Note'", "'dayplan.noteSubtitle': 'Details',\n  'dayplan.noteTime': 'Time'"),
    ("'notes.bodyPlaceholder': 'Details, links, reminders…'",
     "'notes.bodyPlaceholder': 'Where, what to bring, phone numbers, links…'"),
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
     "'shared.footerTagline': 'Radix Racing Collective movement plan. AGPL source code'"),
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
# Field test 2 (Tall Pines 2026): lists, guests, sharing, venue and settings text still read as a holiday planner.
replace(EN + 'packing.ts', [
    ("'packing.packedCount': '{packed} of {total} packed'", "'packing.packedCount': '{packed} of {total} loaded'"),
    ("'packing.title': 'Packing List'", "'packing.title': 'Trailer load'"),
    ("'packing.importTitle': 'Import Packing List'", "'packing.importTitle': 'Import trailer load list'"),
    ("'packing.progress': '{packed} of {total} packed ({percent}%)'", "'packing.progress': '{packed} of {total} loaded ({percent}%)'"),
    ("'packing.hideDone': 'Hide packed'", "'packing.hideDone': 'Hide loaded'"),
    ("'packing.viewCommon': 'Shared'", "'packing.viewCommon': 'Team load'"),
    ("'packing.viewPersonal': 'My list'", "'packing.viewPersonal': 'My bag'"),
])
replace(EN + 'todo.ts', [
    ("'todo.subtab.packing': 'Packing List'", "'todo.subtab.packing': 'Trailer load'"),
    ("'todo.subtab.todo': 'To-Do'", "'todo.subtab.todo': 'Checklists'"),
    ("'todo.addItem': 'Add new task'", "'todo.addItem': 'Add item'"),
    ("'todo.filter.my': 'My Tasks'", "'todo.filter.my': 'Mine'"),
])
replace(EN + 'trip.ts', [
    ("'trip.tabs.packing': 'Packing List'", "'trip.tabs.packing': 'Trailer load'"),
    ("Anyone with a RMP account who opens this link joins the trip as a member.", "Anyone with an RMP account who opens this link joins the plan as a member."),
])
replace(EN + 'planner.ts', [("'planner.packingList': 'Packing List'", "'planner.packingList': 'Trailer load'")])
replace(EN + 'share.ts', [
    ("'share.optTravelOnly': 'Travel & stays only'", "'share.optTravelOnly': 'Travel & lodging only'"),
    ("'share.optTravelOnlyHint': 'Shows only transport and accommodation, without activities, day notes and empty days'",
     "'share.optTravelOnlyHint': 'Shows only travel and lodging, without the schedule rows, day notes and empty days'"),
])
replace(EN + 'members.ts', [
    ("'Remove this guest? Their assignments are removed and their share of each expense goes to the others in its split.'",
     "'Remove this person from the plan? They come off every row and booking they are on.'"),
])
replace(EN + 'places.ts', [
    ("Search and Wikipedia often fill it in.", "Say what the crew needs to know here: gate, parking, who to ask."),
])
replace(EN + 'settings.ts', [
    ("'Show station / airport names on the map. When off, only the icon is shown.'", "'Show the airport or terminal name on the map. When off, only the icon is shown.'"),
    ("find nearby restaurants, hotels and more from OpenStreetMap.", "find fuel, parts, tires, food and more nearby from OpenStreetMap."),
    ("start the route at the hotel you wake up in and end it at the one you check into that evening.", "start the route at the lodging you wake up in and end it at the one you check into that evening."),
])
# The share link's Chat (hidden in RMP) carries the crew brief instead (rmp/SharedBrief.tsx).
replace(EN + 'share.ts', [
    ("'share.permPacking': 'Packing'", "'share.permPacking': 'Trailer load'"),
    ("'share.permCollab': 'Chat'", "'share.permCollab': 'Crew brief (contacts, fuel, people; its Add to calendar appears once the Calendar link below is on)'"),  # field test 5, F3
])
replace(EN + 'shared.ts', [
    ("'shared.tabPacking': 'Packing'", "'shared.tabPacking': 'Trailer'"),
    ("'shared.tabChat': 'Chat'", "'shared.tabChat': 'Crew brief'"),
])
# Field test 3 (Show-Me Rally 2026): bookings, lists, places and settings words.
replace(EN + 'reservations.ts', [
    ("'reservations.empty': 'No reservations yet'", "'reservations.empty': 'No bookings yet'"),
    ("'reservations.addManual': 'Manual Booking'", "'reservations.addManual': 'Add booking'"),
    ("'reservations.newTitle': 'New Reservation'", "'reservations.newTitle': 'New booking'"),
])
replace(EN + 'day.ts', [
    ("'day.addAccommodation': 'Add accommodation'", "'day.addAccommodation': 'Add lodging'"),
    ("'day.reservations': 'Reservations'", "'day.reservations': 'Bookings'"),
])
replace(EN + 'planner.ts', [("'planner.reservations': 'Reservations'", "'planner.reservations': 'Bookings'")])
replace(EN + 'mobileTrip.ts', [("'mobileTrip.newReservation': 'New Reservation'", "'mobileTrip.newReservation': 'New booking'")])
replace(EN + 'dashboard.ts', [
    ("'dashboard.tripTitlePlaceholder': 'e.g. Summer in Japan'", "'dashboard.tripTitlePlaceholder': 'e.g. Sno*Drift 2027 · Car 262'"),
    ("'dashboard.unsplashSearchPlaceholder': 'Search destination photos'", "'dashboard.unsplashSearchPlaceholder': 'Search cover photos'"),
    ("'dashboard.searchUnsplash': 'Search Unsplash'", "'dashboard.searchUnsplash': 'Search photos'"),
])
replace(EN + 'packing.ts', [
    ("'packing.empty': 'Packing list is empty'", "'packing.empty': 'Trailer load list is empty'"),
    ("'packing.emptyTitle': 'Packing list is empty'", "'packing.emptyTitle': 'Trailer load list is empty'"),
])
replace(EN + 'places.ts', [
    ("'places.addPlace': 'Add Place/Activity'", "'places.addPlace': 'Add venue'"),
    ("'places.addPlaceShort': 'New place'", "'places.addPlaceShort': 'New venue'"),
    ("'places.openPhotos': 'Show photos'", "'places.openPhotos': 'Venue photos'"),
])
replace(EN + 'settings.ts', [
    ("'settings.mapProviderHint': 'Affects Trip Planner and Journey maps. Atlas always uses Leaflet.'", "'settings.mapProviderHint': 'Affects the plan and share maps.'"),
    ("'settings.notifyTodoDue': 'Todo due soon'", "'settings.notifyTodoDue': 'Checklist item due soon'"),
])
# Field test 4 (Rallye de Charlevoix 2026): TREK leftovers. Hidden ones are in rmp/hidden.ts (patch 0023).
replace(EN + 'admin.ts', [
    ("'admin.addons.catalog.packing.description': 'Packing lists and to-do tasks for your trips'",
     "'admin.addons.catalog.packing.description': 'Trailer load and crew checklists'"),
    ("'admin.addons.catalog.budget.description': 'Track trip expenses and split them between travellers'",
     "'admin.addons.catalog.budget.description': 'Event costs, split between the crew'"),
    ("'admin.addons.catalog.documents.description': 'Store and manage travel documents'",
     "'admin.addons.catalog.documents.description': 'Entry forms, permits, road books and other files for the plan'"),
    ("'admin.addons.catalog.collab.description': 'Notes, polls, chat and suggestions for planning together'",
     "'admin.addons.catalog.collab.description': 'Shared crew notes on the plan'"),
    ("'Plan drives with stops along the route, driving times, and arrival times that update themselves'",
     "'Drive legs with stops along the route, drive times and arrival times that update themselves'"),
    ("'admin.addons.catalog.tours.description': 'Hikes, rides and other tours that follow a route'",
     "'admin.addons.catalog.tours.description': 'Routes that follow a recorded track'"),
])
replace(EN + 'settings.ts', [
    ("'settings.appearance.widget.upcomingReservations': 'Upcoming reservations'",
     "'settings.appearance.widget.upcomingReservations': 'Upcoming bookings'"),
])
replace(EN + 'places.ts', [
    ("'Import .gpx, .kml or .kmz files from tools like Google My Maps, Google Earth, or a GPS tracker.'",
     "'Import .gpx, .kml or .kmz files: stage maps, road book tracks, Google Earth or a GPS.'"),
    ("'places.formReservation': 'Reservation'", "'places.formReservation': 'Booking'"),
    ("'places.reservationNotesPlaceholder': 'Reservation notes, confirmation number...'",
     "'places.reservationNotesPlaceholder': 'Booking notes, confirmation number…'"),
])
replace(EN + 'planner.ts', [
    ("'planner.reservationUpdated': 'Reservation updated'", "'planner.reservationUpdated': 'Booking updated'"),
    ("'planner.reservationAdded': 'Reservation added'", "'planner.reservationAdded': 'Booking added'"),
    ("'planner.confirmDeleteReservation': 'Delete reservation?'", "'planner.confirmDeleteReservation': 'Delete booking?'"),
    ("'planner.reservationDeleted': 'Reservation deleted'", "'planner.reservationDeleted': 'Booking deleted'"),
    ("'planner.resPending': 'Reservation pending'", "'planner.resPending': 'Booking pending'"),
    ("'planner.resConfirmed': 'Reservation confirmed'", "'planner.resConfirmed': 'Booking confirmed'"),
    ("'planner.noReservations': 'No reservations'", "'planner.noReservations': 'No bookings'"),
    ("'planner.addFirstReservation': 'Add first reservation'", "'planner.addFirstReservation': 'Add first booking'"),
    ("'planner.noReservation': 'No reservation'", "'planner.noReservation': 'No booking'"),
])
replace(EN + 'inspector.ts', [
    ("'inspector.confirmedRes': 'Confirmed Reservation'", "'inspector.confirmedRes': 'Confirmed booking'"),
    ("'inspector.pendingRes': 'Pending Reservation'", "'inspector.pendingRes': 'Pending booking'"),
    ("'inspector.addRes': 'Reservation'", "'inspector.addRes': 'Booking'"),
    ("'inspector.editRes': 'Edit Reservation'", "'inspector.editRes': 'Edit booking'"),
])
replace(EN + 'reservations.ts', [
    ("'reservations.emptyHint': 'Add reservations for flights, hotels and more'",
     "'reservations.emptyHint': 'Add lodging, service bays, entries, rentals and more'"),
    ("'reservations.add': 'Add Reservation'", "'reservations.add': 'Add booking'"),
    ("'Tip: Reservations are best created directly from a place to link them with your day plan.'",
     "'Tip: add a booking from its venue to link it to the day plan.'"),
    ("'reservations.editTitle': 'Edit Reservation'", "'reservations.editTitle': 'Edit booking'"),
])
replace(EN + 'day.ts', [
    ("'day.accommodation': 'Accommodation'", "'day.accommodation': 'Lodging'"),
    ("'day.editAccommodation': 'Edit accommodation'", "'day.editAccommodation': 'Edit lodging'"),
])
replace(EN + 'mobileSettings.ts', [
    ("'Hide reservation codes until you tap to reveal them'", "'Hide booking codes until you tap to reveal them'"),
])
replace(EN + 'todo.ts', [("'todo.sidebar.tasks': 'Tasks'", "'todo.sidebar.tasks': 'Show'")])
# Edit Trip: currency and the stock-photo search are hidden (0023); uploading a cover stays.
replace(EN + 'trip.ts', [
    ("'trip.settings.editTripHint': 'Title, dates, cover, description and currency.'",
     "'trip.settings.editTripHint': 'Title, dates, cover and description.'"),
    ("'trip.form.whenTitle': 'Dates and currency'", "'trip.form.whenTitle': 'Dates and reminders'"),
    ("'trip.form.whenHint': 'When the trip runs, what it is paid in, and when you are reminded.'",
     "'trip.form.whenHint': 'When the event runs, and when you are reminded.'"),
])
# The dashboard lists only upcoming bookings; a past event's bookings are not "nothing booked".
replace(EN + 'dashboard.ts', [("'dashboard.upcoming.empty': 'Nothing booked yet.'", "'dashboard.upcoming.empty': 'No upcoming bookings.'")])
# CARTO: one statement of what a key does and what happens without one (Panel FT3 R3, Sol).
replace(EN + 'settings.ts', [
    ("'settings.mapCartoKeyHint': 'CARTO basemaps show a watermark without a key. Free, no account needed, from'",
     "'settings.mapCartoKeyHint': 'Only for a CARTO map style. Get a free key (no account) from'"),
    ("    'This template is a CARTO basemap. Without a key CARTO stamps \"API KEY REQUIRED\" onto every tile. Until you enter one, RMP shows the default basemap instead.',",
     "    'This style is a CARTO map and needs a key. Until you enter one, RMP shows its default map.',"),
])
# The KML export is the venues for Google Earth or My Maps, not holiday places (Panel FT3 R1, Sol).
replace(EN + 'dayplan.ts', [("'dayplan.kmlPlaces': 'Places for Google My Maps'", "'dayplan.kmlPlaces': 'Venues as KML (Google Earth, My Maps)'")])
# Phone numbers: RRC works in North America.
for f in ('client/src/mobile/screens/trip/sheets/PlContactFields.tsx', 'client/src/components/Planner/PlaceContactFields.tsx'):
    replace(f, [('placeholder="+49 …"', 'placeholder="+1 …"')])
# Field test 5 (S15): the last tourist words a crew chief meets.
replace(EN + 'trip.ts', [("'trip.toast.reservationAdded': 'Reservation added'", "'trip.toast.reservationAdded': 'Booking added'")])
# P6 R1 (Fable F2, Neon 4): the Edit plan hints and the invitation button still said "trip".
replace(EN + 'trip.ts', [
    ("\"Shown on the trip's card and at the top of the planner.\"", "\"Shown on the plan's card and at the top of the planner.\""),
    ("'What the trip is called and what it is about.'", "'What the plan is called and what it is about.'"),
])
replace(EN + 'notif.ts', [("'notif.action.view_trip': 'View Trip'", "'notif.action.view_trip': 'View plan'")])
replace(EN + 'todo.ts', [("'todo.empty': 'No tasks yet. Add a task to get started!'", "'todo.empty': 'No checks yet. Add one to get started.'")])
replace(EN + 'dashboard.ts', [("'dashboard.title': 'My Trips'", "'dashboard.title': 'My plans'")])
replace(EN + 'nav.ts', [("'nav.myTrips': 'My Trips'", "'nav.myTrips': 'My plans'")])
replace(EN + 'notif.ts', [("'notif.trip_invite.title': 'Trip Invitation'", "'notif.trip_invite.title': 'Plan invitation'")])
replace(EN + 'settings.ts', [("RMP opens straight in the trip running today, or the next one coming up. That is the same trip the dashboard features.",
                              "RMP opens straight in the plan running today, or the next one coming up: the same plan the dashboard features.")])
# Panel FT3 R10 (Sol, Astra, Opus): parking reads as parking; the checklist, dashboard and settings labels a chief meets.
replace(EN + 'reservations.ts', [  # P7 R1 (Neon 2): span.pickup stays "Pickup": a rental car's pickup day read "Until" (the FT3 R10 rename served parking's end day, which TREK words as a pickup too)
                                 ("'reservations.span.dropOff': 'Drop-off'", "'reservations.span.dropOff': 'From'"),
                                 ("'reservations.type.restaurant': 'Restaurant'", "'reservations.type.restaurant': 'Meal booking'")])
replace(EN + 'todo.ts', [("'todo.filter.overdue': 'Overdue'", "'todo.filter.overdue': 'Late'"),
                         ("'todo.detail.dueDate': 'Due date'", "'todo.detail.dueDate': 'Due by'")])
replace(EN + 'dashboard.ts', [("'dashboard.hero.tripDates': 'Trip dates'", "'dashboard.hero.tripDates': 'Plan dates'")])
replace(EN + 'settings.ts', [("'settings.startPageActiveTrip': 'Active trip'", "'settings.startPageActiveTrip': 'Current plan'"),
                             ("'settings.general.travelMap': 'Travel & map'", "'settings.general.travelMap': 'Map'"),
                             ("'settings.compactUnplanned': 'Compact markers for unplanned places'", "'settings.compactUnplanned': 'Compact markers for venues not on a day'")])
replace(EN + 'places.ts', [("'places.filterByRating': 'Filter by rating'", "'places.filterByRating': 'Filter by rating (from the map search)'")])
replace(EN + 'share.ts', [("'share.optHideImages': 'Without photos'", "'share.optHideImages': 'Without venue photos'")])
# P5 R1 (Opus F8, Neon 14): "trip" in the settings a chief opens.
replace(EN + 'dashboard.ts', [("'dashboard.editTrip': 'Edit Trip'", "'dashboard.editTrip': 'Edit plan'")])
replace(EN + 'share.ts', [("Create a link anyone can use to view this trip without logging in.", "Create a link anyone can use to view this plan without logging in.")])
replace(EN + 'trip.ts', [("'trip.invite.linkTitle': 'Trip invite link'", "'trip.invite.linkTitle': 'Plan invite link'"),
                         ("'trip.settings.title': 'Trip settings'", "'trip.settings.title': 'Plan settings'"),
                         ("'trip.settings.peopleHint': 'Who is on this trip, and the guests without an account.'", "'trip.settings.peopleHint': 'Who is on this plan, and the crew without an account.'"),
                         ("'trip.settings.addonsHint': 'Switch features on or off for this trip only. It applies to everyone on the trip.'", "'trip.settings.addonsHint': 'Switch features on or off for this plan only. It applies to everyone on the plan.'")])
replace(EN + 'settings.ts', [("on the trip map to find fuel, parts, tires, food and more nearby", "on the plan map to find fuel, parts, tires, food and more nearby")])
# P5 R1 (Fable F-5): the tourist words left on screens a chief opens every day.
replace(EN + 'planner.ts', [("'planner.keepPosition': 'Keep position during route optimization'", "'planner.keepPosition': 'Keep this row where it is when the route is reordered'")])
replace(EN + 'places.ts', [("'places.details.facts': 'Good to know'", "'places.details.facts': 'Details'"),
                           ("'places.details.aboutBrand': 'About the chain'", "'places.details.aboutBrand': 'About the business'"),
                           ("'places.details.pickImage': 'Pick a picture'", "'places.details.pickImage': 'Venue photo'")])
replace(EN + 'dashboard.ts', [("'dashboard.filter.planned': 'Planned'", "'dashboard.filter.planned': 'Upcoming'"),
                              ("'dashboard.mobile.completed': 'Completed'", "'dashboard.mobile.completed': 'Done'")])
replace(EN + 'settings.ts', [("'settings.notifyTripInvite': 'Trip invitations'", "'settings.notifyTripInvite': 'Plan invitations'")])
# P5 R2 (Opus): the last "trip" words on the share options and exports.
replace(EN + 'dayplan.ts', [("'dayplan.gpxAll': 'Whole trip'", "'dayplan.gpxAll': 'Whole plan'")])
replace(EN + 'shared.ts', [("'shared.wholeTrip': 'Whole trip'", "'shared.wholeTrip': 'Whole plan'")])
replace(EN + 'share.ts', [("'share.optTravelOnly': 'Travel & lodging only'", "'share.optTravelOnly': 'Travel and lodging only (no rows or notes)'")])
# P5 R4 (Neon 7): the phone's Places tab and panel are the plan's venues, as on the dashboard.
replace(EN + 'trip.ts', [("'trip.mobilePlaces': 'Places'", "'trip.mobilePlaces': 'Venues'")])
replace(EN + 'planner.ts', [("'planner.places': 'Places'", "'planner.places': 'Venues'")])
# P7 R1 (Sol 6, Astra 4, Fable F3/F6/F7/F8, Neon 5/9): Flight and Rental car are the two transport types RMP offers; the
# words around them say so, the examples are this crew's, and the save toast says booking.
replace(EN + 'reservations.ts', [("'reservations.type.car': 'Car'", "'reservations.type.car': 'Rental car'"),
                                 ("'reservations.toast.updated': 'Reservation updated'", "'reservations.toast.updated': 'Booking updated'"),
                                 ("'reservations.searchLocation': 'Search station, port, address…'", "'reservations.searchLocation': 'Search airport, venue, address…'")])
replace(EN + 'trip.ts', [("'trip.toast.reservationUpdated': 'Reservation updated'", "'trip.toast.reservationUpdated': 'Booking updated'")])
replace(EN + 'transport.ts', [("'transport.addTransport': 'Add transport'", "'transport.addTransport': 'Add flight or rental car'"),
                              ("'transport.modalTitle.create': 'Add transport'", "'transport.modalTitle.create': 'Add flight or rental car'"),
                              ("'transport.modalTitle.edit': 'Edit transport'", "'transport.modalTitle.edit': 'Edit flight or rental car'")])
replace(EN + 'mobileTrip.ts', [("'mobileTrip.addTransportShort': 'Transport'", "'mobileTrip.addTransportShort': 'Flight or rental'")])
replace(EN + 'airport.ts', [("'airport.searchPlaceholder': 'Airport code or city (e.g. FRA)'", "'airport.searchPlaceholder': 'Airport code or city (e.g. MQT)'")])
# P7 R2 (Sol 7, Neon 4): a parking space's last day reads "Until", not a rental's "Pickup" (span.pickup is the rental's
# word again since P7 R1); the share page's Flight and Rental car section is named for them (Fable 4).
replace(EN + 'reservations.ts', [("'reservations.span.end': 'End',", "'reservations.span.end': 'End',\n  'reservations.span.until': 'Until',")])
replace(EN + 'trip.ts', [("'trip.tabs.transports': 'Transports'", "'trip.tabs.transports': 'Flights & rentals'")])
print(f'rally words: {count} strings')  # after every replace (P7 R2, Neon 6: it printed before the last ones)
# Dashboard: the create and subscribe buttons still said "trip" (Panel v1 R1 Astra 10).
replace(EN + 'dashboard.ts', [
    ("'dashboard.newTrip': 'New Trip'", "'dashboard.newTrip': 'New plan'"),
    ("'dashboard.mobile.newTrip': 'New Trip'", "'dashboard.mobile.newTrip': 'New plan'"),
    ("'dashboard.createTrip': 'Create New Trip'", "'dashboard.createTrip': 'Create new plan'"),
    ("'dashboard.subscribeAllTrips': 'Subscribe to all trips'", "'dashboard.subscribeAllTrips': 'Subscribe to all plans'"),
    ("'dashboard.confirm.copy.confirm': 'Copy trip'", "'dashboard.confirm.copy.confirm': 'Copy plan'"),
])
# Example values that still said "trek" (Panel v1 R1 Neon 6). docsync's /TREK is a real default folder and stays.
replace(EN + 'settings.ts', [("'my-trek-alerts'", "'my-rmp-alerts'")])
replace(EN + 'admin.ts', [("'trek-admin-alerts'", "'rmp-admin-alerts'"), ('e.g. trek.example.org.', 'e.g. rmp.example.org.'), ('e.g. https://trek.example.org.', 'e.g. https://rmp.example.org.')])
replace(EN + 'help.ts', [('such as trek.example.org,', 'such as rmp.example.org,'), ('(trek+…@your-domain)', '(rmp+…@your-domain)')])
replace(EN + 'storage.ts', [('e.g. trek/prod.', 'e.g. rmp/prod.')])
replace(EN + 'native.ts', [("'https://trek.example.com'", "'https://rmp.example.com'")])
# The overview toggle's label (Panel v1 R3 Neon 4).
replace(EN + 'map.ts', [("'map.overview.show': 'Show whole trip'", "'map.overview.show': 'Show whole plan'"), ("'map.overview.hide': 'Hide whole trip'", "'map.overview.hide': 'Hide whole plan'")])
# The phone map's hint says "plan" like the overview buttons (Panel v1 R4/R5 Neon).
replace(EN + 'mobileTrip.ts', [("'mobileTrip.rtNoDayHint': 'The map is showing the whole trip.", "'mobileTrip.rtNoDayHint': 'The map is showing the whole plan.")])
