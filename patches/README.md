# RMP patches

Small `git diff`s against the pinned TREK release (`../upstream`), applied in order by `build.sh` after the overlay and transforms. Rules: patches only **add hooks** (an import, a route, a one-line check, a button). RMP's own code lives in new files under `overlay/` (mostly `client/src/rmp/`). Text renames are a transform, never a patch.

`build.sh` stops with `PATCH FAILED: <name>` when a patch no longer applies. Fix it by regenerating that patch on a fresh tree (see "Editing a patch").

| Patch | What it hooks | Files |
| --- | --- | --- |
| `0001-app-hooks` | Loads `rmp/boot.ts` (Inter + Stage Night), adds the `/trips/:id/print` and `/trips/:id/fuel` routes, keeps TREK's release/maintainer notices hidden, sends `/help` to the dashboard | `client/src/main.tsx`, `client/src/App.tsx` |
| `0002-hide-unused-features` | One-line `rmpHidden(...)` checks for everything the feature review turned off: Transports/Costs/Journal tabs (fed into the planner's existing tab filter, so desktop, phone dock and More sheet follow), help button and panel, route Optimize, transit planning, Settings → Integrations/language/currency, Admin → GitHub/Plugins, collab chips on phone. English only. Dashboard travel widgets default off (users can turn them back on) | 17 files, see the diff |
| `0003-rally-day-sort` | `chronoOrder` (shared by server and client) sorts 00:00–03:59 after 23:59; the client's chrono key does the same, so the "out of order" checks agree | `shared/src/day/chrono-order.ts`, `client/src/utils/dayMerge.ts`, `shared/src/index.ts` |
| `0004-radix-explore-searches` | Explore pills come from `rmp/explore.ts` (fuel, parts, tires, grocery, hardware, medical, food); server gets the OSM filters for the new keys; English labels | `poiCategories.ts`, `maps.helpers.ts`, `en/map.ts` |
| `0005-print-plan-hooks` | "Print plan" and "Fuel" pills in the trip header (one `PrintPlanButton` mount), Print plan and Fuel plan actions in the phone More sheet, and TREK's PDF export now opens the RMP printout | `Navbar.tsx`, `MMehrSheet.tsx`, `useTripExport.ts` |
| `0006-about-source-link` | About shows the RMP description, the RMP source link (AGPL §13) and the upstream link instead of TREK's donation and issue links | `AboutTab.tsx`, `MSettingsAbout.tsx` |
| `0007-rally-day-calendar-feed` | Calendar feed puts stops timed 00:00–03:59 on the next calendar day, and an end clock earlier than the start on the day after; rows without an end and timed day notes are 15-minute events; a zone written in a row or booking (`(CT)`, `Pacific time`, an IANA name) wins, else a place-less row or booking takes the zone of where the crew is at that time on its own date (`zoneFromText`/`zoneAtTime` in `shared/src/rmp/rally.ts`); feed PRODID says RMP | `server/src/nest/calendar/calendar.service.ts` |
| `0008-rally-day-plus-one` | Day list (desktop stops and notes, phone timeline) shows `+1` after times 00:00–03:59, as the printout does | `DayPlanPlaceSubline.tsx`, `DayPlanSidebar.tsx`, `MPlanTimelineRows.tsx` |
| `0009-login-english-only` | Hides the login page's language menu (English only, gate G3) | `client/src/pages/LoginPage.tsx` |
| `0010-hide-transport-and-share-language` | Hides the remaining "add transport" entry points in the day plan (desktop day menu, phone plan actions) and the public share page's language menu | `TripPlannerPage.tsx`, `MPlanTimeline.tsx`, `SharedChrome.tsx` |
| `0011-hide-update-notice-share-plus-one` | Hides TREK's "update available" notice and how-to (they would replace RMP with stock TREK); share page shows `+1` after midnight | `client/src/pages/admin/useAdmin.ts`, `client/src/pages/sharedTrip/SharedDayCard.tsx` |
| `0012-map-routes-default-on` | The map shows routes until the user turns them off: the selected day's route starts on (an explicit off is kept), and the whole-trip route overview (each day's drive in its own colour, with a day list) starts on for every trip, its "off" remembered per browser (`rmp/mapDefaults.ts`); the overview leaves out travel days to and from the event (title says Travel, or most stops more than 120 km from Rally HQ/Service park) and routes only the stops near the event (`rmp/overviewDays.ts`) | `usePlannerMapView.ts`, `usePlannerTripView.ts`, `useTripPlanner.ts` |
| `0013-booking-own-date` | A new dated booking is filed under its own date (the server derives the day); the planner's selected day only places an undated one | `useBookingEdits.ts` |
| `0014-crew-chief-ui` | Small crew-chief fixes from the field test: row people show initials from the roster (`rmp/people.ts`, guests no longer "G"); "Forgot password?" hidden (no e-mail); "New Trip" only for users who may create trips; the share page's whole-trip map frames the event (`rmpEventPlaces`) and follows the phone's dark setting; TREK's community/donation links hidden in the user menu; a checklist can be added in one go (`Every service: Wheel nuts; Brake fluid`, `rmp/lists.ts`) | `DayPlanSidebar.tsx`, `LoginPage.tsx`, `DashboardPage.tsx`, `SharedMap.tsx`, `applyAppearance.ts`, `UserMenuFooter.tsx`, `useTodoList.ts` |
| `0015-row-and-note-editors` | The note editors' **Time** field (`rmp/noteTime.tsx`; Save waits for a readable clock); the phone place sheet shows the tapped row and its editor opens as "Edit row" on the row's text and times with the venue folded, its bin removing only that row (`rmp/rowContext.tsx`); ratings hidden; no 0 mi connectors between rows at one venue | `DayPlanSidebarNoteModal.tsx`, `MNoteSheet.tsx`, `MPlaceSheet.tsx`, `MPlaceEditSheet.tsx`, `MPlanTimelineRows.tsx` |
| `0016-share-crew-brief` | The share link's Chat permission carries the **crew brief** instead (contacts, car, fuel plan and each row's people; `shared/rmp/crewBrief.ts`, `rmp/SharedBrief.tsx`); chat messages are never shared; +1 on night booking times; light logo on a dark header; tabs named on phones | `share.service.ts`, `share.module.ts`, `shared/src/index.ts`, `SharedTripPage.tsx`, `SharedDayCard.tsx`, `SharedChrome.tsx` |
| `0017-feed-and-booking-times` | The public token feed leaves out booking references; booking types in words; a lodging check-out is "Check-out by"; +1 on night booking times in the desktop day plan | `calendar.service.ts`, `feeds.controller.ts`, `DayPlanSidebar.tsx` |
| `0018-services-off-and-maps-links` | No Valhalla relay while TREK services are off (`rmp/config.ts`), no budget load while Costs is hidden; Maps links use the stored coordinates | `valhallaRoute.ts`, `budgetSlice.ts`, `tripStore.ts`, `placeGoogleMaps.ts` (+ its test) |
| `0019-lists-guests-settings` | "Untick all" on a checklist (`rmp/untickAll.tsx`), desktop and phone; guest rename with its own Save; a booking status change says what it did; the optimize-from-lodging setting hidden with Optimize | `TodoListPanel.tsx`, `MTodoListTab.tsx`, `MTripSettingsSheet.tsx`, `useBookingActions.tsx`, `DisplaySettingsTab.tsx`, `MSettingsGeneral.tsx` |

## Editing a patch

```sh
./build.sh --prepare-only --no-precheck        # fresh tree with every patch applied
cp -a build/src /tmp/rmp-dev && cd /tmp/rmp-dev && git init -q && git add -A && git commit -qm base
# revert the patch you are changing (git apply -R ../RMP/patches/000N-*.patch), edit, then:
git diff -- <files of that patch> > /srv/agents/RMP/patches/000N-<name>.patch
```

Check that every patch still applies: `./build.sh --prepare-only`.
