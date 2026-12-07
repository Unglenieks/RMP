// RMP: every TREK feature RMP hides lives in this one list. Hidden, not deleted: the code,
// data and API stay, so upgrades stay cheap and agents can still use them.
// Decisions: RadixRacing plans/rmp-feature-review.html (Daniel, 2026-12-04).
// Each id is checked with one line where the element renders, on desktop and phone.

/** Trip planner tabs (fed into the planner's existing tab filter, desktop + phone dock + More sheet). */
export const RMP_HIDDEN_TABS: readonly string[] = ['transports', 'finanzplan', 'journal', 'tour-planner']

const HIDDEN = new Set<string>([
  'help',                 // ? button, help panel, user-menu Help link, /help pages (guides show TREK and hidden features)
  'optimize',             // route Optimize would scramble a timed rally schedule
  'transit',              // public transit planning (Transitous)
  'settings:integrations',// mail-in address, photo providers, AI keys
  'settings:language',    // English only (gate G3)
  'settings:currency',    // USD only
  'admin:github',         // TREK release feed and donation links
  'admin:plugins',        // no plugins in RMP
  'admin:update',         // TREK's "update available" banner + how-to (would replace RMP with stock TREK)
  'login:forgot',         // password reset needs e-mail, and RMP sends none (ask an admin for a reset)
  'menu:community',       // TREK's Discord and donation links in the user menu (About credits TREK)
  'place:rating',         // place star ratings (phone place sheet): a crew doesn't rate a service park
  'admin:trek-api-mark',  // Admin → Services: TREK API wordmark and "Recommended default" pill (status and sources stay)
  'collab:chat', 'collab:links', 'collab:polls', 'collab:whatsnext', // Radix Ops Discord covers these
  // Field test 4 (Rallye de Charlevoix 2026): TREK leftovers a crew chief met.
  'addon:budget', 'addon:tours', 'addon:roadtrip',   // trip settings → Addons: their tabs are hidden (road trip mode is not a rally tool), so their switches are too
  'settings:apps',                 // Account → "RMP app" App Store / Google Play cards (there is no RMP app)
  'settings:map_booking_labels', 'settings:map_always_show_routes', // flight/train route options; RMP books no transport
  'import:list',                   // "Google List" / shared-list import (file import KMZ/GPX/KML stays)
  'export:pdf',                    // TREK's "PDF" and "My plan as PDF" exports: Print plan is RMP's document
  'trip:currency',                 // Edit Trip currency (Costs is hidden; fuel is in litres/gallons, not money)
  'trip:cover-search',             // Edit Trip cover photo search (stock photos); uploading a cover stays
  'todo:sort',                     // Checklists sort by priority / due date: crew lists run in the order made (P5 R4, Fable F4)
  // Dashboard widgets for holiday stats (Settings → Appearance): already off by default (0002), now not offered.
  'widget:atlas', 'widget:tripsTotal', 'widget:daysTraveled', 'widget:distanceFlown',
  'widget:currency', 'widget:collections', 'widget:timezones',
  // Note icon picker: holiday icons not offered (notes that already use one still show it).
  'note-icon:Heart', 'note-icon:Camera', 'note-icon:Umbrella', 'note-icon:Music', 'note-icon:Landmark', 'note-icon:Gift',
])

/** RMP (P7, Daniel): Flight and Rental car are the booking types a crew needs; TREK's other transport types stay off the
 *  picker (trains, buses, ferries, cable cars) so the form stays small. Existing bookings of any type keep working. */
export const RMP_TRANSPORT_TYPES: readonly string[] = ['flight', 'car']
export const rmpTransportTypeShown = (type: string): boolean => RMP_TRANSPORT_TYPES.includes(type)

export function rmpHidden(id: string): boolean {
  return HIDDEN.has(id)
}

/** Settings → Appearance widget groups without hidden widgets; a group left empty (and without a master switch) goes. */
export function rmpWidgetGroups<G extends { keys: readonly string[]; master?: string }>(groups: G[]): G[] {
  return groups
    .map((g) => ({ ...g, keys: g.keys.filter((k) => !HIDDEN.has(`widget:${k}`)) }))
    .filter((g) => g.keys.length > 0 || g.master)
}

/** Upstream release and maintainer notices (TREK's own messages) stay hidden in RMP. */
export const RMP_HIDE_UPSTREAM_NOTICES = true

/** English only (gate G3): the browser language is ignored and the picker is hidden. */
export const RMP_ENGLISH_ONLY = true

/** "/" opens the dashboard: TREK's start-destination setting (Atlas, Journey…) points at hidden features. */
export const RMP_START_DASHBOARD = true

/** Notification events for features RMP hides (flights, chat, journeys, photos, vacation planner, mail import). */
const HIDDEN_EVENTS = new Set<string>([
  'flight_departed', 'flight_delayed', 'flight_landed', 'collab_message', 'vacay_invite', 'vacay_share',
  'collection_invite', 'synology_session_cleared', 'photos_shared', 'wanderer_source_hint', 'version_available',
  'mail_booking_added', 'mail_booking_pending', 'mail_ingest_paused',
])
export function rmpHiddenEvent(eventType: string): boolean {
  return HIDDEN_EVENTS.has(eventType)
}
