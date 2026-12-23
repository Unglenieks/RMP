import { strict as assert } from 'node:assert'
import { it, vi, afterEach, beforeEach } from 'vitest'
import { renderHook, waitFor, act } from '@testing-library/react'
import { buildAssignment, buildPlace, buildDay, buildTrip } from '../../tests/helpers/factories'
import { useSettingsStore } from '../store/settingsStore'
import { useAuthStore } from '../store/authStore'
import { useTripStore } from '../store/tripStore'
import { apiClient } from '../api/client'
import { useTripRouteOverview } from '../components/Map/useTripRouteOverview'
import { useRouteCalculation } from '../hooks/useRouteCalculation'
import { forgetTripRoads, openTripRoads } from './tripRoads'
import { rmpSetRouterAdvertised } from './routerClient'
import { calculateRouteWithLegs } from '../components/Map/RouteCalculator'
import type { Point, Road } from './roadModel'
import type { RouteWithLegs, Waypoint } from '../types'
import { rememberRoute } from '../components/Map/routeStore'
import { getDistanceUnit, legSegment } from '../components/Map/routeText'

vi.mock('../components/Map/RouteCalculator', async importActual => ({
  ...await importActual<typeof import('../components/Map/RouteCalculator')>(), calculateRouteWithLegs: vi.fn(),
}))
const a: Point = [45,-84], b: Point = [45.1,-84.1], c: Point = [45.2,-84.2], d: Point = [45.3,-84.3]
function road(from:Point,to:Point): Road {
  return { source:'public', points:[from,to], coordinates:[from,[from[0]+.02,from[1]-.03],to], legs:[{distance:15000,duration:800}] }
}
const wp = (points: Point[]) => points.map(([lat,lng])=>({lat,lng}))
function route(points: Waypoint[]): RouteWithLegs {
  const {coordinates,legs} = road([points[0].lat,points[0].lng],[points[1].lat,points[1].lng])
  return { coordinates,legs:[legSegment(legs[0],0,points)],engine:'osrm',...legs[0] }
}
const days = [buildDay({id:7,day_number:1, default_transport_mode:'driving'})]
const assignments = (points: Point[]) => ({'7':points.map(([lat,lng],i)=>buildAssignment({
  id:i+1,day_id:7,order_index:i,place:buildPlace({id:i+1,lat,lng}),
}))})
const router = vi.mocked(calculateRouteWithLegs)
beforeEach(() => {
  forgetTripRoads(); rmpSetRouterAdvertised(false)
  useAuthStore.setState({ user: {id:11} as never })
  useSettingsStore.setState(s => ({ settings:{...s.settings,routing_base_url:'',optimize_from_accommodation:false} }))
  vi.spyOn(apiClient,'get').mockResolvedValue({data:{roads:[road(a,b),road(b,c)]}})
  vi.spyOn(apiClient,'put').mockResolvedValue({data:{saved:true}})
  router.mockReset().mockImplementation(async pts => route(pts))
})
afterEach(() => { forgetTripRoads(); rmpSetRouterAdvertised(false); vi.restoreAllMocks() })

it('overview first paints both saved roads with no straight flash and reroutes only the moved endpoint', async () => {
  const frames: boolean[][] = []
  const {result,rerender} = renderHook(({list}) => {
    const view = useTripRouteOverview(3,days,list,[],[],'driving',true)
    if(view.lines.length) frames.push(view.rmpEstimated ?? [])
    return view
  }, {initialProps:{list:assignments([a,b,c])}})
  await waitFor(()=>assert.equal(result.current.segments.length,2))
  assert.equal(result.current.totalDistance,30000)
  assert.ok(frames.length > 0 && frames.every(frame=>frame.every(estimated=>!estimated)))
  assert.equal(router.mock.calls.length,0)
  const retimed = assignments([a,b,c])
  retimed[7][0].notes='New call time 16:10'
  rerender({list:retimed})
  assert.equal(router.mock.calls.length,0)
  rerender({list:assignments([a,b,d])})
  await waitFor(()=>assert.equal(vi.mocked(apiClient.put).mock.calls.length,1))
  assert.deepEqual(router.mock.calls.map(([ps])=>ps.map(p=>[p.lat,p.lng])),[[b,d]])
  assert.deepEqual(vi.mocked(apiClient.put).mock.calls[0][1],road(b,d))
  assert.equal(vi.mocked(apiClient.get).mock.calls.length,1)
})

it('day view reuses the same saved legs, even while one missing leg is pending, then marks refusal', async () => {
  const rows = assignments([a,b,c,d])
  useTripStore.setState({trip:buildTrip({id:3}),days,assignments:rows,places:[],reservations:[]})
  let fail!:()=>void
  router.mockImplementation(() => new Promise((_,reject)=>{fail=()=>reject(new Error('unavailable'))}))
  const {result} = renderHook(()=>useRouteCalculation({assignments:rows},7,true,'driving'))
  await waitFor(()=>assert.equal(result.current.routeSegments.length,3))
  assert.deepEqual(result.current.routeWalking,[false,true])
  assert.equal(result.current.routeSegments[0].distance,15000)
  assert.match(JSON.stringify(result.current.routeSegments[2]),/pending|working out/)
  await act(async()=>{ fail() })
  assert.match(JSON.stringify(result.current.routeSegments[2]),/unrouted|no drive time/)
  assert.equal(vi.mocked(apiClient.put).mock.calls.length,0)
})

it('separates accounts, trips, engines, direction and vias, with no replay after logout', async () => {
  const book = openTripRoads(3)!
  await book.ready
  assert.ok(book.find(wp([a,b]),'driving'))
  for (const points of [[b,a],[a,c,b]]) assert.equal(book.find(wp(points),'driving'),undefined)
  assert.equal(book.find(wp([a,b]),'walking'),undefined)
  useAuthStore.setState({user:null})
  assert.equal(book.find(wp([a,b]),'driving'),undefined)
  assert.equal(openTripRoads(3),undefined)
  useAuthStore.setState({user:{id:9} as never})
  const other = openTripRoads(4)!
  await other.ready
  assert.notEqual(other,book)
  rmpSetRouterAdvertised(true)
  assert.equal(other.find(wp([a,b]),'driving'),undefined)
  const local = openTripRoads(4)!
  await local.ready
  assert.equal(local.find(wp([a,b]),'driving'),undefined)
  useSettingsStore.setState(s=>({settings:{...s.settings,routing_base_url:'https://custom.invalid'}}))
  assert.equal(openTripRoads(4),undefined)
})

it('hydrates a device-only road before drawing and syncs it without asking for directions', async () => {
  const points = wp([d,a])
  rememberRoute('driving:' + getDistanceUnit() + ':' + points.map(p=>p.lng+','+p.lat).join(';'),route(points))
  const book = openTripRoads(3)!
  await book.ready
  await book.hydrate(points,'driving')
  assert.deepEqual(book.find(points,'driving')?.coordinates,road(d,a).coordinates)
  await waitFor(()=>assert.equal(vi.mocked(apiClient.put).mock.calls.length,1))
  assert.equal(router.mock.calls.length,0)
})
