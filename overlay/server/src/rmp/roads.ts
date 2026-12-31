import type { EntityManager } from '@mikro-orm/core'
import { crewLegs, canSaveDrive, readRoad, roadKey, type LegPolicy, type Road, type Point, type Source } from './roadModel'

type Connection = { execute: (sql: string, args: unknown[], method: 'all' | 'run') => Promise<unknown> }
const db = (em: EntityManager) => em.getConnection() as unknown as Connection
const currentSource = (): Source => /^https?:\/\//.test(String(process.env.RMP_ROUTER_URL ?? '').trim()) ? 'local' : 'public'

// The cache belongs to the trip and has no independent share capability. Cold
// reads don't write; a revoked member still has to pass the normal trip guard.
export async function loadRoads(em: EntityManager, trip: number): Promise<Road[]> {
  const rows = await db(em).execute(
    'select payload from rmp_trip_roads where trip_id = ? order by saved_ms desc, road_key limit 256',
    [trip], 'all') as { payload: string }[]
  const result: Road[] = []
  let bytes = 0
  for (const row of rows) {
    if ((bytes += row.payload.length) > 8*1024*1024) break
    try {
      const road = readRoad(JSON.parse(row.payload))
      if (road && road.source === currentSource()) result.push(road)
    } catch { /* one broken entry must not blank a map */ }
  }
  return result
}

export async function storeRoad(em: EntityManager, trip: number, raw: unknown): Promise<boolean> {
  const road = readRoad(raw)
  if (!road || road.source !== currentSource() || !canSaveDrive(road)) return false
  await db(em).execute(
    'insert into rmp_trip_roads (trip_id, road_key, payload, saved_ms) values (?, ?, ?, ?) ' +
    'on conflict (trip_id, road_key) do update set payload=excluded.payload, saved_ms=excluded.saved_ms',
    [trip,roadKey(road),JSON.stringify(road),Date.now()], 'run')
  await db(em).execute(
    'delete from rmp_trip_roads where trip_id = ? and road_key not in ' +
    '(select road_key from rmp_trip_roads where trip_id = ? order by saved_ms desc, road_key limit 256)',
    [trip,trip], 'run')
  return true
}

// Use the same stop index as dayViaLookup. Never use a direct route for a
// manually bent leg. No routing request is made on the signed-out path.
export async function shareRoads(em: EntityManager, trip: number, rows: Parameters<typeof crewLegs>[0], travelOnly: boolean) {
  const rules = new Map<number,LegPolicy>()
  let roads: Road[] = []
  if (!travelOnly && Object.keys(rows).length) {
    try {
      const list = await db(em).execute(
        'select a.id, a.day_id, a.leg_transport_mode, d.default_transport_mode from day_assignments a ' +
        'join days d on d.id=a.day_id join places p on p.id=a.place_id ' +
        'where d.trip_id=? and p.trip_id=? and p.lat is not null and p.lng is not null order by a.day_id, a.order_index, a.id',
        [trip,trip], 'all') as { id:number,day_id:number,leg_transport_mode:string|null,default_transport_mode:string|null }[]
      const vias = await db(em).execute(
        'select v.day_id,v.after_order_index,v.lat,v.lng from roadtrip_vias v join days d on v.day_id=d.id ' +
        'where d.trip_id=? order by v.sequence, v.id', [trip], 'all') as {day_id:number,after_order_index:number,lat:number,lng:number}[]
      const byIndex = new Map<string,Point[]>()
      for (const v of vias) {
        const key = v.day_id + '/' + v.after_order_index
        const points = byIndex.get(key) ?? []
        points.push([v.lat,v.lng])
        byIndex.set(key,points)
      }
      let index = 0
      list.forEach((a,i) => {
        if (list[i-1]?.day_id !== a.day_id) index = 0
        rules.set(Number(a.id), {
          mode: a.leg_transport_mode ?? a.default_transport_mode ?? 'driving',
          via: byIndex.get(a.day_id + '/' + index++) ?? [],
          nextId: list[i+1]?.day_id === a.day_id ? Number(list[i+1].id) : undefined,
        })
      })
      roads = await loadRoads(em,trip)
    } catch { /* failed policy or cache read: estimates only */ }
  }
  return crewLegs(rows,roads,rules,currentSource())
}
