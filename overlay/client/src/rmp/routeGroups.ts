// RMP: one route per group (field test 5, B8): the day route (dayRoutePlan) and the drive chips (tow.ts rmpLegSlack) pair
// rows by the same rule, so a chip always describes the leg the map draws (Panel FT3 R10, Sol).
/** RMP: a day's route entries, one list per person's own path when two neighbouring place rows share nobody (the crew
 *  flying from Marquette, the client towing from Boise): each person's rows plus the rows for nobody in particular and
 *  the bookings, the same list once. Any other day is one list, as before. */
export function rmpRouteGroups<E extends { kind: string; who?: number[] }>(entries: E[]): E[][] {
  const places = entries.filter(e => e.kind === 'place')
  const split = places.some((e, i) => i > 0 && (e.who || []).length > 0 && (places[i - 1].who || []).length > 0
    && !(e.who || []).some(u => (places[i - 1].who || []).includes(u)))
  if (!split) return [entries]
  const people = [...new Set(places.flatMap(e => e.who || []))]
  const seen = new Map<string, E[]>()
  for (const u of people) {
    const list = entries.filter(e => !(e.who || []).length || (e.who || []).includes(u))
    const key = list.map(e => entries.indexOf(e)).join(',')
    if (!seen.has(key)) seen.set(key, list)
  }
  return [...seen.values()]
}
