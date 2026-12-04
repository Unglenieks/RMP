// RMP: About page content. RMP is a modified version of TREK (AGPL-3.0); the AGPL asks
// that people using it over a network can get its source, so the link is always shown.
import { RMP_SOURCE_URL, RMP_UPSTREAM_URL } from './config'

export const RMP_ABOUT_TEXT =
  'RMP (Radix Movement Plan) is Radix Racing Collective’s movement-plan tool: venues, schedules, bookings and checklists for each car at each event. It is a modified version of TREK, the open-source trip planner by Maurice Boendermaker, licensed under the GNU AGPL-3.0.'

export const RMP_ABOUT_LINKS = [
  { href: RMP_SOURCE_URL, title: 'RMP source code', hint: 'This build: overlay, patches and the pinned TREK version (AGPL-3.0)' },
  { href: RMP_UPSTREAM_URL, title: 'TREK (upstream)', hint: 'The open-source trip planner RMP is built from' },
]
