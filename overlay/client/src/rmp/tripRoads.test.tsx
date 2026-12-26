import { strict as assert } from 'node:assert'
import { it, vi, afterEach, beforeEach } from 'vitest'
import { render, renderHook, waitFor, act } from '@testing-library/react'
import RoadStatus from './RoadStatus'
import { TripRouteOverviewPanel } from '../components/Map/TripRouteOverview'
import { buildAssignment, buildPlace, buildDay, buildTrip } from '../../tests/helpers/factories'
import { useSettingsStore } from '../store/settingsStore'
import { useAuthStore } from '../store/authStore'
import { useTripStore } from '../store/tripStore'
import { apiClient } from '../api/client'
import { useTripRouteOverview } from '../components/Map/useTripRouteOverview'
import { useRouteCalculation } from '../hooks/useRouteCalculation'
import { rmpGatedFetch } from './routeGate'
import { routeCacheRepo } from '../repo/routeCacheRepo'
import { chunkQuestion, fromValhallaRoute, stitchAnswers } from '../../../server/src/rmp/router/translate'
import { classifyDrive, routeRun, forgetTripRoads, openTripRoads } from './tripRoads'
import { rmpSetRouterAdvertised } from './routerClient'
import { calculateRouteWithLegs } from '../components/Map/RouteCalculator'
import type { Point, Road } from './roadModel'
import type { RouteWithLegs, Waypoint } from '../types'
import { rememberRoute } from '../components/Map/routeStore'
import { getDistanceUnit, legSegment } from '../components/Map/routeText'

vi.mock('./routeGate', () => ({ rmpGatedFetch: vi.fn() }))
vi.mock('../components/Map/routeUsageCounter', () => ({ countRoute: vi.fn() }))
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

const nearB: Point = [45.01,-84]
const statusOf = (s: {distance:number}) => (s as {rmpStatus?:string}).rmpStatus ?? 'routed'

async function coldDrive(shape:'end'|'start'|'valid'|'refused'|'short'|'empty'|'live-collapse') {
  const B = nearB
  const rows = assignments([a,B,c])
  const valid = shape === 'valid'
  const saved = valid || shape === 'start' || shape === 'end'
  const ab: Road = {...road(a,B), ...(valid?{snapped:proof([a,B])}:{}), coordinates:valid ? [a,a,B] : shape === 'end' ? [B,B] : [a,a],
    legs:[{distance:1200,duration:90}]}
  const bc: Road = {...road(B,c),legs:[{distance:28000,duration:900}]}
  // A one-point saved answer fails validation. It must take the miss path.
  vi.mocked(apiClient.get).mockResolvedValue({data:{roads:[saved ? ab : {...ab,coordinates:[a]},bc]}})
  const book = openTripRoads(3)!
  await book.ready
  assert.deepEqual(vi.mocked(apiClient.get).mock.calls.map(call=>call[0]),['/trips/3/roads'])
  vi.spyOn(book,'hydrate').mockResolvedValue(undefined)
  assert.deepEqual(book.find(wp(ab.points),'driving')?.coordinates,saved ? ab.coordinates : undefined)
  assert.deepEqual(book.find(wp(bc.points),'driving')?.coordinates,bc.coordinates)
  let finish!:()=>void
  router.mockImplementation(pts=>new Promise<RouteWithLegs>((resolve,reject)=>{
    finish=()=>{
      if(shape==='refused') return reject(new Error('no road'))
      const coordinates: Point[] = shape==='empty' ? [] : shape==='short' ? [a] : [B,B]
      resolve({...route(pts),coordinates,...ab.legs[0],legs:[legSegment(ab.legs[0],0,pts)]})
    }
  }))
  const settle = async () => {
    assert.deepEqual(router.mock.calls.map(([pts])=>pts.map(p=>[p.lat,p.lng])),[ab.points])
    await act(async()=>finish())
  }
  const lines = valid ? [[a,...bc.coordinates]] : [[a,B],bc.coordinates]
  return {rows,lines,valid,saved,settle}
}

for(const shape of ['end','start','valid','refused','empty','short','live-collapse'] as const){
  it('day classifies each drive before stitching: '+shape,async()=>{
    const {rows,lines,valid,saved,settle}=await coldDrive(shape)
    useTripStore.setState({trip:buildTrip({id:3}),days,assignments:rows,places:[],reservations:[]})
    const frames: (boolean[] | null)[] = []
    const {result}=renderHook(()=>{
      const view=useRouteCalculation({assignments:rows},7,true,'driving')
      frames.push(view.route?.length ? [...view.routeWalking] : null)
      return view
    })
    if(!saved){
      await waitFor(()=>assert.equal(result.current.routeSegments[0] && statusOf(result.current.routeSegments[0]),'pending'))
      assert.deepEqual(result.current.routeWalking,[true,false])
      assert.deepEqual(result.current.route,lines)
      assert.equal(result.current.routeSegments[1].distance,28000)
      const pending=render(<RoadStatus segments={result.current.routeSegments}/>)
      assert.deepEqual(Array.from(pending.getByRole('status').children,child=>child.textContent),
        ['Routed drives · 1','Waiting for route · 1','┄ Estimated drives'])
      pending.unmount()
      await settle()
    }
    await waitFor(()=>{
      assert.equal(result.current.routeSegments.length,2)
      assert.notEqual(statusOf(result.current.routeSegments[0]),'pending')
    })
    assert.equal(router.mock.calls.length,saved ? 0 : 1)
    assert.equal(frames[0],null)
    for(const flags of frames) if(flags) assert.deepEqual(flags,valid?[false]:[true,false])
    assert.equal(vi.mocked(apiClient.put).mock.calls.length,0)
    assert.deepEqual(result.current.routeWalking,valid ? [false] : [true,false])
    assert.deepEqual(result.current.route,lines)
    assert.deepEqual(result.current.routeSegments.map(s=>[s.from,s.to,statusOf(s),s.distance,s.duration]),[
      [a,nearB,valid?'routed':'unrouted',valid?1200:0,valid?90:0],[nearB,c,'routed',28000,900]])
    const status=render(<RoadStatus segments={result.current.routeSegments}/>).getByRole('status')
    assert.deepEqual(Array.from(status.children,child=>child.textContent),
      valid ? ['Routed drives · 2'] : ['Routed drives · 1','No route found · 1','┄ Estimated drives'])
  })

  it('overview classifies each drive before stitching: '+shape,async()=>{
    const {rows,lines,valid,saved,settle}=await coldDrive(shape)
    const frames: (boolean[] | null)[] = []
    const {result}=renderHook(()=>{
      const view=useTripRouteOverview(3,days,rows,[],[],'driving',true)
      frames.push(view.lines.length ? [...(view.rmpEstimated ?? [])] : null)
      return view
    })
    if(!saved){
      await waitFor(()=>assert.deepEqual(result.current.rmpEstimated,[true,false]))
      assert.equal(result.current.loading,true)
      assert.deepEqual(result.current.days[0].legStatus,['pending','routed'])
      assert.deepEqual(result.current.lines,lines)
      assert.equal(result.current.totalDistance,28000)
      const pending=render(<TripRouteOverviewPanel overview={result.current} unit="metric"/>)
      assert.match(pending.container.querySelector('[data-rmp-estimate-legend]')?.textContent ?? '',/Routing remaining/)
      pending.unmount()
      await settle()
    }
    await waitFor(()=>assert.ok(!result.current.loading && result.current.days.length===1))
    assert.equal(router.mock.calls.length,saved ? 0 : 1)
    assert.equal(frames[0],null)
    for(const flags of frames) if(flags) assert.deepEqual(flags,valid?[false]:[true,false])
    assert.equal(vi.mocked(apiClient.put).mock.calls.length,0)
    assert.deepEqual(result.current.rmpEstimated,valid?[false]:[true,false])
    assert.deepEqual(result.current.lines,lines)
    assert.deepEqual(result.current.days[0].legStatus,[valid?'routed':'unrouted','routed'])
    assert.equal(result.current.days[0].unroutedLegs,valid?0:1)
    assert.equal(result.current.unroutedLegs,valid?0:1)
    assert.equal(result.current.totalDistance,valid?29200:28000)
    assert.equal(result.current.totalDuration,valid?990:900)
    assert.deepEqual(result.current.segments.map(s=>[s.from,s.to,s.distance]),
      valid?[[a,nearB,1200],[nearB,c,28000]]:[[nearB,c,28000]])
    const card=render(<TripRouteOverviewPanel overview={result.current} unit="metric"/>)
    const legend=card.container.querySelector('[data-rmp-estimate-legend]')
    if(valid) assert.equal(legend,null)
    else assert.match(legend?.textContent ?? '',/Road unavailable.*Dashed = estimate/)
  })
}

it('does not promote a collapsed device line to a trip hit',async()=>{
  const last: Point=[45.015,-84]
  const short=wp([nearB,last])
  const key='driving:' + getDistanceUnit() + ':' + short.map(p=>p.lng+','+p.lat).join(';')
  rememberRoute(key,{...route(short),coordinates:[nearB,nearB]})
  const book=openTripRoads(3)!
  await book.ready
  await book.hydrate(short,'driving')
  assert.equal(book.find(short,'driving'),undefined)
  assert.equal(vi.mocked(apiClient.put).mock.calls.length,0)
})

const drift: Point = [45.012,-84.002]
const proof = (asked:Point[], at=asked) => asked.map((p,i)=>({asked:p,at:at[i]}))
for(const shape of ['separate','dashed','legacy','cross','conflict','reversed','touching'] as const){
  it('keeps day and overview edges and direction evidence independent: '+shape,async()=>{
    const B=nearB
    const abPoints=[a,B]
    const cross=shape==='cross'
    const unavailable=shape==='dashed'
    const unknown=['legacy','conflict','reversed'].includes(shape)
    const verified=!unknown && !unavailable
    const pathAB=unavailable ? [B,B] : cross || shape==='reversed' ? [B,a] : [a,B]
    const pathBC=[shape==='touching'?B:drift,c]
    const ab:Road={...road(a,B),coordinates:pathAB,legs:[{distance:1200,duration:90}],
      ...(['legacy','reversed','dashed'].includes(shape)?{}:{snapped:proof(abPoints,shape==='conflict'?[B,a]:pathAB)})}
    const bc:Road={...road(B,c),coordinates:pathBC,legs:[{distance:28000,duration:900}]}
    vi.mocked(apiClient.get).mockResolvedValue({data:{roads:[ab,bc]}})
    const book=openTripRoads(3)!
    await book.ready
    for(const item of [ab,bc]) assert.deepEqual(book.find(wp(item.points),'driving')?.coordinates,item.coordinates)
    const rows=assignments([a,B,c])
    useTripStore.setState({trip:buildTrip({id:3}),days,assignments:rows,places:[],reservations:[]})
    const day=renderHook(()=>useRouteCalculation({assignments:rows},7,true,'driving'))
    const overview=renderHook(()=>useTripRouteOverview(3,days,rows,[],[],'driving',true))
    await waitFor(()=>assert.ok(day.result.current.routeSegments.length===2 && overview.result.current.days.length===1 && !overview.result.current.loading))
    assert.equal(router.mock.calls.length,0)
    assert.equal(vi.mocked(apiClient.put).mock.calls.length,0)
    const view=day.result.current, trip=overview.result.current
    const lines=shape==='touching' ? [[a,B,c]] : [verified?pathAB:abPoints,pathBC]
    const flags=shape==='touching' ? [false] : [!verified,false]
    assert.deepEqual([view.route,trip.lines],[lines,lines])
    assert.deepEqual([view.routeWalking,trip.rmpEstimated],[flags,flags])
    assert.deepEqual(view.routeSegments.map(s=>[statusOf(s),s.distance,s.duration]),[
      [unknown?'ambiguous':unavailable?'unrouted':'routed',verified?1200:0,verified?90:0],['routed',28000,900]])
    assert.deepEqual([trip.totalDistance,trip.totalDuration,trip.unroutedLegs],[verified?29200:28000,verified?990:900,verified?0:1])
    if(unknown){
      const dayText=render(<RoadStatus segments={view.routeSegments}/>).getByRole('status')
      assert.deepEqual(Array.from(dayText.children,x=>x.textContent),['Routed drives · 1','Direction unverified · 1','┄ Estimated drives'])
      const panel=render(<TripRouteOverviewPanel overview={trip} unit="metric"/>)
      assert.match(panel.container.querySelector('[data-rmp-estimate-legend]')?.textContent ?? '',/Direction unverified.*Dashed = estimate/)
    }
  })
}

it('keeps real ordered snaps from device hydration through a successful save and a cold read',async()=>{
  const B:Point=[45.014,-84], pts=wp([nearB,B])
  const coords=[B,nearB], snapped=proof([nearB,B],coords)
  const key='driving:' + getDistanceUnit() + ':' + pts.map(p=>p.lng+','+p.lat).join(';')
  rememberRoute(key,{...route(pts),coordinates:coords,snapped:snapped.map(s=>({...s,meters:440}))})
  const book=openTripRoads(3)!
  await book.ready
  await book.hydrate(pts,'driving')
  await waitFor(()=>assert.equal(vi.mocked(apiClient.put).mock.calls.length,1))
  const saved=vi.mocked(apiClient.put).mock.calls[0][1] as Road
  assert.deepEqual(saved.snapped,snapped)
  forgetTripRoads()
  vi.mocked(apiClient.get).mockResolvedValue({data:{roads:[saved]}})
  const cold=openTripRoads(3)!
  await cold.ready
  assert.deepEqual(cold.find(pts,'driving')?.snapped?.map(({asked,at})=>({asked,at})),snapped)
  assert.equal(router.mock.calls.length,0)
})

for(const variant of ['same','same-conflict','same-nonzero','same-shifted','same-verified','vias','vias-reversed'] as const){
  it('validates evidence before coincidence or via folding in both hooks: '+variant,async()=>{
    const via=variant.startsWith('vias')
    const points=via ? [a,nearB,b,c] : [a,a]
    const coordinates=via ? variant==='vias' ? points : [a,b,nearB,c] :
      variant==='same' || variant==='same-nonzero' ? [a,a] : [nearB,nearB]
    const snaps=variant==='same-conflict' ? [a,nearB] : variant==='same-verified' ? coordinates : points
    const metrics=variant==='same-conflict' || variant==='same-nonzero' ? {distance:1200,duration:90} : {distance:0,duration:0}
    const legs=via ? [{distance:200,duration:20},{distance:400,duration:30},{distance:600,duration:40}] : [metrics]
    const saved:Road={source:'public',points,coordinates,legs,...(variant==='same-shifted'?{}:{snapped:proof(points,snaps)})}
    const rows=assignments(via?[a,c]:[a,a])
    const viasByDay={7:(via?[nearB,b]:[]).map(([lat,lng],sequence)=>({lat,lng,sequence,id:sequence+11,day_id:7,after_order_index:0}))}
    vi.mocked(apiClient.get).mockResolvedValue({data:{roads:[saved]}})
    const book=openTripRoads(3)!
    await book.ready
    assert.deepEqual(book.find(wp(points),'driving')?.coordinates,coordinates)
    useTripStore.setState({trip:buildTrip({id:3}),days,assignments:rows,places:[],reservations:[]})
    const day=renderHook(()=>useRouteCalculation({assignments:rows,roadtripVias:viasByDay},7,true,'driving'))
    const overview=renderHook(()=>useTripRouteOverview(3,days,rows,[],[],'driving',true,[],{storedAssignments:rows,viasByDay}))
    await waitFor(()=>assert.ok(day.result.current.routeSegments.length===1 && overview.result.current.days.length===1 && !overview.result.current.loading))
    const state=variant==='same' || variant==='same-verified'?'coincident':variant==='vias'?'routed':variant==='same-nonzero'?'unrouted':'ambiguous'
    const segment=day.result.current.routeSegments[0], trip=overview.result.current
    assert.equal(statusOf(segment),state)
    assert.deepEqual(trip.days[0].legStatus,[state])
    const expected=state==='routed'?[1200,90]:[0,0]
    assert.deepEqual([segment.distance,segment.duration],expected)
    assert.deepEqual([trip.totalDistance,trip.totalDuration],expected)
    const lines=via ? [state==='routed'?points:[a,c]] : []
    assert.deepEqual([day.result.current.route,trip.lines],[lines,lines])
    assert.deepEqual(trip.rmpEstimated,via?[state!=='routed']:[])
    assert.equal(trip.coincidentLegs,state==='coincident'?1:0)
    assert.equal(router.mock.calls.length,0)
    assert.equal(vi.mocked(apiClient.put).mock.calls.length,0)
    if(state==='coincident'){
      const status=render(<RoadStatus segments={day.result.current.routeSegments}/>).getByRole('status')
      assert.equal(status.textContent,'Same place, no drive · 1')
      const panel=render(<TripRouteOverviewPanel overview={trip} unit="metric"/>)
      assert.match(panel.container.textContent ?? '',/Same place, no drive · 1/)
    }
  })
}

it('joins exactly matching endpoints in one run only, retaining every styled edge and no others',()=>{
  const vertices=[a,b,c]
  const paths=vertices.flatMap(x=>vertices.filter(y=>x!==y).map(y=>[x,x,y]))
  let merged=0
  for(const left of paths) for(const right of paths) for(const x of [true,false]) for(const y of [true,false]){
    const lines:Point[][]=[], flags:boolean[]=[]
    const append=routeRun(lines,flags)
    append(left,x)
    append(right,y)
    const joint=x===y && left[2]===right[0]
    assert.deepEqual(lines,joint?[[left[0],left[2],right[2]]]:[[left[0],left[2]],[right[0],right[2]]])
    assert.deepEqual(flags,joint?[x]:[x,y])
    if(joint) merged++
    const count=lines.length
    routeRun(lines,flags)([right[2],right[0]],y)
    assert.equal(lines.length,count+1)
  }
  assert.equal(merged,24)
})

it('distinguishes real local waypoint evidence from substituted proxy pins and pre-marker device hits',async()=>{
  const actual=await vi.importActual<typeof import('../components/Map/RouteCalculator')>('../components/Map/RouteCalculator')
  rmpSetRouterAdvertised(true)
  vi.mocked(apiClient.get).mockResolvedValue({data:{roads:[]}})
  const book=openTripRoads(3)!
  await book.ready
  const send=vi.mocked(rmpGatedFetch)
  send.mockReset()
  for(const verified of [false,true]){
    const to:Point=[verified?45.018:45.019,-84]
    const pts=wp([a,to])
    const question={points:[a,to],profile:'driving',overview:'full',geometries:'geojson'} as const
    const geometry={type:'LineString',coordinates:[[-84,45],[-84,to[0]]]}
    const metrics={distance:1800,duration:135}
    const response=fromValhallaRoute({code:'Ok',routes:[{...metrics,geometry,legs:[metrics]}],
      ...(verified?{waypoints:geometry.coordinates.map(location=>({location}))}:{})},{...question,points:[a,to]})
    const old=':/api/rmp/osrm/route/v1/drivingdriving:' + getDistanceUnit() + ':' + pts.map(p=>p.lng+','+p.lat).join(';')
    rememberRoute(old,{...route(pts),coordinates:[a,to],snapped:proof([a,to]).map(s=>({...s,meters:0}))})
    await book.hydrate(pts,'driving')
    assert.equal(book.find(pts,'driving'),undefined)
    send.mockResolvedValueOnce({ok:true,json:async()=>response} as Response)
    const answer=await actual.calculateRouteWithLegs(pts,{profile:'driving'})
    assert.equal(!!answer.snapped,verified)
    assert.equal(classifyDrive(pts,answer),verified?'routed':'ambiguous')
    await book.hydrate(pts,'driving')
    assert.equal(!!book.find(pts,'driving'),verified)
  }
  assert.equal(send.mock.calls.length,2)
  assert.ok(send.mock.calls.every(([url])=>url.startsWith('/api/rmp/osrm/route/v1/driving/')))
  await waitFor(()=>assert.equal(vi.mocked(apiClient.put).mock.calls.length,1))
})

it('settles a pending single drive without turning a reversed answer into a route',async()=>{
  const rows=assignments([a,nearB])
  vi.mocked(apiClient.get).mockResolvedValue({data:{roads:[]}})
  const book=openTripRoads(3)!
  await book.ready
  vi.spyOn(book,'hydrate').mockResolvedValue(undefined)
  let finish!:()=>void
  router.mockImplementation(pts=>new Promise(resolve=>{
    finish=()=>resolve({...route(pts),coordinates:[nearB,a]})
  }))
  const overview=renderHook(()=>useTripRouteOverview(3,days,rows,[],[],'driving',true))
  await waitFor(()=>assert.equal(overview.result.current.days[0]?.legStatus?.[0],'pending'))
  assert.equal(overview.result.current.loading,true)
  assert.deepEqual(overview.result.current.rmpEstimated,[true])
  await act(async()=>finish())
  await waitFor(()=>assert.equal(overview.result.current.loading,false))
  const view=overview.result.current
  assert.deepEqual(view.days[0].legStatus,['ambiguous'])
  assert.deepEqual([view.totalDistance,view.totalDuration,view.segments.length],[0,0,0])
  assert.deepEqual(view.lines,[[a,nearB]])
  assert.deepEqual(view.rmpEstimated,[true])
  assert.equal(router.mock.calls.length,1)
  assert.equal(vi.mocked(apiClient.put).mock.calls.length,0)
})

for(const [shape,loops,first,second] of [
  ['collapsed',0,1,0],['valid zero',0,0,0],['one loop spent twice',1,1,1],
  ['first loop',1,1,0],['second loop',1,0,1],['two loops',2,1,1],
] as const) it('assigns the via geometry before either hook folds the legs: '+shape,async()=>{
  const single=shape==='collapsed' || shape==='valid zero'
  const points=single?[a,a,c]:[a,a,a,c]
  const metrics=(n:number)=>({distance:n*1200,duration:n*90})
  const legs=[metrics(first),...(single?[]:[metrics(second)]),{distance:28000,duration:900}]
  const coordinates=[a,...Array.from({length:loops},()=>[b,a]).flat(),c]
  const saved:Road={source:'public',points,legs,coordinates,snapped:proof(points)}
  vi.mocked(apiClient.get).mockResolvedValue({data:{roads:[saved]}})
  const book=openTripRoads(3)!
  await book.ready
  assert.deepEqual(book.find(wp(points),'driving')?.coordinates,coordinates)
  const rows=assignments([a,c])
  const viasByDay={7:points.slice(1,-1).map(([lat,lng],sequence)=>({id:sequence+10,day_id:7,after_order_index:0,sequence,lat,lng}))}
  useTripStore.setState({trip:buildTrip({id:3}),days,assignments:rows,places:[],reservations:[]})
  const day=renderHook(()=>useRouteCalculation({assignments:rows,roadtripVias:viasByDay},7,true,'driving'))
  const trip=renderHook(()=>useTripRouteOverview(3,days,rows,[],[],'driving',true,[],{storedAssignments:rows,viasByDay}))
  await waitFor(()=>assert.ok(day.result.current.routeSegments.length===1 &&
    statusOf(day.result.current.routeSegments[0])!=='pending' && !trip.result.current.loading && trip.result.current.days.length===1))
  const good=first+second<=loops
  const state=good?'routed':'unrouted'
  const s=day.result.current.routeSegments[0], t=trip.result.current
  assert.equal(router.mock.calls.length,0)
  assert.equal(vi.mocked(apiClient.put).mock.calls.length,0)
  assert.deepEqual([statusOf(s),...t.days[0].legStatus!],[state,state])
  assert.deepEqual([day.result.current.routeWalking,t.rmpEstimated],[[!good],[!good]])
  const expected=good?[28000+1200*loops,900+90*loops]:[0,0]
  assert.deepEqual([s.distance,s.duration],expected)
  assert.deepEqual([t.totalDistance,t.totalDuration],expected)
  assert.deepEqual(day.result.current.route,[good?coordinates:[a,c]])
  assert.deepEqual(t.lines,day.result.current.route)
})

for(const [shape,n] of ['flat','constant elevation','elevation only','shifted','positive','conflicting snaps','moving'].map((s,i)=>[s,i] as const)){
  it('routes a fresh local answer through horizontal coordinates, both views and persistence: '+shape,async()=>{
    const actual=await vi.importActual<typeof import('../components/Map/RouteCalculator')>('../components/Map/RouteCalculator')
    rmpSetRouterAdvertised(true)
    const start:Point=[46+n/100,-84], end:Point=shape==='moving'?[start[0]+.01,-84]:start
    const at:Point=shape==='shifted'?[start[0]+.001,-84]:start
    const to:Point=shape==='moving'?end:at
    const points=[start,end]
    const xy=([lat,lng]:Point)=>[lng,lat]
    const coordinates=shape==='flat'?[xy(at),xy(to)]:[[...xy(at),100],[...xy(to),shape==='constant elevation'?100:101]]
    const metrics=shape==='positive'||shape==='moving'?{distance:1200,duration:90}:{distance:0,duration:0}
    const raw={code:'Ok',routes:[{...metrics,legs:[metrics],geometry:{type:'LineString',coordinates}}],
      waypoints:[{location:xy(at)},{location:shape==='conflicting snaps'?[-84,to[0]+.005]:xy(to)}]}
    const reply=fromValhallaRoute(raw,{points,profile:'driving',overview:'full',geometries:'geojson'})
    const bad=shape==='positive'||shape==='conflicting snaps'
    const expected=bad?'unrouted':shape==='moving'?'routed':'coincident'
    const transport=vi.mocked(rmpGatedFetch)
    transport.mockReset().mockResolvedValue({ok:true,json:async()=>reply} as Response)
    router.mockImplementation(actual.calculateRouteWithLegs)
    vi.mocked(apiClient.get).mockResolvedValue({data:{roads:[]}})
    const rows=assignments(points)
    useTripStore.setState({trip:buildTrip({id:3}),days,assignments:rows,places:[],reservations:[]})
    const check=async()=>{
      const day=renderHook(()=>useRouteCalculation({assignments:rows},7,true,'driving'))
      await waitFor(()=>assert.ok(day.result.current.routeSegments.length===1 && statusOf(day.result.current.routeSegments[0])!=='pending'))
      const overview=renderHook(()=>useTripRouteOverview(3,days,rows,[],[],'driving',true))
      await waitFor(()=>assert.ok(!overview.result.current.loading && overview.result.current.days.length===1))
      const segment=day.result.current.routeSegments[0], view=overview.result.current
      assert.deepEqual([statusOf(segment),...view.days[0].legStatus!],[expected,expected])
      const totals=shape==='moving'?[1200,90]:[0,0]
      assert.deepEqual([segment.distance,segment.duration],totals)
      assert.deepEqual([view.totalDistance,view.totalDuration],totals)
      assert.deepEqual(day.result.current.route,shape==='moving'?[points]:[])
      assert.deepEqual(view.lines,day.result.current.route)
      assert.equal(view.unroutedLegs,bad?1:0)
      day.unmount()
      overview.unmount()
    }
    await check()
    assert.equal(reply.code,bad?'RouterUnavailable':'Ok')
    assert.ok(transport.mock.calls.length>0 && transport.mock.calls.every(([url])=>url.startsWith('/api/rmp/osrm/route/v1/driving/')))
    if(bad){
      assert.equal(vi.mocked(apiClient.put).mock.calls.length,0)
      return
    }
    await waitFor(()=>assert.equal(vi.mocked(apiClient.put).mock.calls.length,1))
    const saved=vi.mocked(apiClient.put).mock.calls[0][1] as Road
    assert.deepEqual(saved,{source:'local',points,coordinates:[at,to],legs:[metrics],snapped:proof(points,[at,to])})
    forgetTripRoads()
    vi.mocked(apiClient.get).mockResolvedValue({data:{roads:[JSON.parse(JSON.stringify(saved))]}})
    const book=openTripRoads(3)!
    await book.ready
    assert.deepEqual(book.find(wp(points),'driving')?.coordinates,[at,to])
    vi.spyOn(book,'hydrate').mockResolvedValue(undefined)
    router.mockClear()
    transport.mockClear()
    await check()
    assert.equal(router.mock.calls.length,0)
    assert.equal(transport.mock.calls.length,0)
    assert.equal(vi.mocked(apiClient.put).mock.calls.length,1)
  })
}

// Keep RoadBook.load/hydrate/find, storedRoute, and the calculator's own
// cache lookup real. Only the device repo and HTTP boundaries are fakes.
function cachedAnswer(record:Road):RouteWithLegs & Pick<Road,'rmpChunkCuts'> {
  const stops=wp(record.points)
  return {engine:'osrm',coordinates:record.coordinates,
    snapped:record.snapped?.map(p=>({...p,meters:0})),
    ...(record.rmpChunkCuts?{rmpChunkCuts:record.rmpChunkCuts}:{}),
    legs:record.legs.map((leg,i)=>legSegment(leg,i,stops)),
    distance:record.legs.reduce((s,l)=>s+l.distance,0),
    duration:record.legs.reduce((s,l)=>s+l.duration,0)}
}

async function assertBothMaps(record:Road,status:'routed'|'unrouted'|'ambiguous'){
  const points=record.points
  const ends=[points[0],points[points.length-1]]
  const rows=assignments(ends)
  const viasByDay={7:points.slice(1,-1).map(([lat,lng],sequence)=>({id:sequence+10,day_id:7,after_order_index:0,sequence,lat,lng}))}
  useTripStore.setState({trip:buildTrip({id:3}),days,assignments:rows,places:[],reservations:[]})
  const day=renderHook(()=>useRouteCalculation({assignments:rows,roadtripVias:viasByDay},7,true,'driving'))
  await waitFor(()=>assert.ok(day.result.current.routeSegments.length===1 &&
    statusOf(day.result.current.routeSegments[0])!=='pending'))
  const overview=renderHook(()=>useTripRouteOverview(3,days,rows,[],[],'driving',true,[],{storedAssignments:rows,viasByDay}))
  await waitFor(()=>assert.ok(!overview.result.current.loading && overview.result.current.days.length===1))
  const s=day.result.current.routeSegments[0], t=overview.result.current
  assert.deepEqual([statusOf(s),...t.days[0].legStatus!],[status,status])
  const estimated=status!=='routed'
  assert.deepEqual([day.result.current.routeWalking,t.rmpEstimated],[[estimated],[estimated]])
  const answer=cachedAnswer(record)
  const totals=estimated?[0,0]:[answer.distance,answer.duration]
  assert.deepEqual([s.distance,s.duration],totals)
  assert.deepEqual([t.totalDistance,t.totalDuration],totals)
  const line=record.coordinates.filter(([x,y],i,v)=>!i || x!==v[i-1][0] || y!==v[i-1][1])
  assert.deepEqual(day.result.current.route,[estimated?ends:line])
  assert.deepEqual(t.lines,day.result.current.route)
  day.unmount()
  overview.unmount()
}

const choices=['short','loop','missing'] as const
for(const [i,trip] of choices.entries()) for(const [j,device] of choices.entries()){
  it('matches the complete same-key via answer with trip '+trip+' and device '+device,async()=>{
    const actual=await vi.importActual<typeof import('../components/Map/RouteCalculator')>('../components/Map/RouteCalculator')
    router.mockImplementation(actual.calculateRouteWithLegs)
    const transport=vi.mocked(rmpGatedFetch)
    transport.mockReset().mockResolvedValue({ok:true,json:async()=>({code:'NoRoute'})} as Response)
    // Each case has its own in-memory cache key. Both sources within it use
    // the identical request, ordered snaps and 29,200 m / 990 s of claims.
    const first:Point=[a[0]+(i*3+j)/1000,a[1]]
    const points=[first,first,c]
    const short:Road={source:'public',points,snapped:proof(points),coordinates:[first,c],
      legs:[{distance:1200,duration:90},{distance:28000,duration:900}]}
    const loop:Road={...short,coordinates:[first,b,first,c]}
    const options={short,loop,missing:undefined}
    const fromTrip=options[trip], fromDevice=options[device]
    const get=vi.mocked(apiClient.get).mockResolvedValue({data:{roads:fromTrip?[fromTrip]:[]}})
    const key='driving:'+getDistanceUnit()+':'+points.map(([lat,lng])=>lng+','+lat).join(';')
    const lookup=vi.spyOn(routeCacheRepo,'get').mockResolvedValue(fromDevice?cachedAnswer(fromDevice):null)
    const selected=fromTrip??fromDevice
    const saved=fromTrip??(fromDevice===loop?loop:undefined)
    const writes=vi.mocked(apiClient.put)
    const state=selected===loop?'routed':'unrouted'
    for(let attempt=0;attempt<2;attempt++){
      forgetTripRoads()
      if(attempt && saved) get.mockResolvedValue({data:{roads:[JSON.parse(JSON.stringify(saved))]}})
      await assertBothMaps(selected??short,state)
      const book=openTripRoads(3)!
      assert.deepEqual(book.find(wp(points),'driving')?.coordinates,saved?.coordinates)
      assert.equal(writes.mock.calls.length,!fromTrip && saved?1:0)
      if(!fromTrip && saved) assert.deepEqual(writes.mock.calls[0][1],loop)
      assert.equal(transport.mock.calls.length===0,!!selected)
      assert.equal(router.mock.calls.length===0,!!saved)
      assert.equal(lookup.mock.calls.length===0,!!fromTrip)
      assert.ok(lookup.mock.calls.every(([k])=>k===key))
      assert.equal(get.mock.calls.length,attempt+1)
    }
  })
}

for(const channel of ['fresh','legacy device','legacy trip','bound device','bad cut'] as const){
  it('retains the actual equal-snap join in both maps: '+channel,async()=>{
    const actual=await vi.importActual<typeof import('../components/Map/RouteCalculator')>('../components/Map/RouteCalculator')
    router.mockImplementation(actual.calculateRouteWithLegs)
    rmpSetRouterAdvertised(true)
    const offset=['fresh','legacy device','legacy trip','bound device','bad cut'].indexOf(channel)
    const prefix:Point[]=Array.from({length:18},(_,i)=>[44.95+i/1000,-84+offset/1000])
    const points=[...prefix,a,a,c], coordinates=[...prefix,a,a,b,a,c]
    const legs=points.slice(1).map((_,i)=>i===18?{distance:1200,duration:90}:{distance:28000,duration:900})
    const legacy:Road={source:'local',points,coordinates,legs,snapped:proof(points)}
    const bound={...legacy,rmpChunkCuts:[21]}
    const q={profile:'driving' as const,overview:'full' as const,geometries:'geojson' as const,points}
    const xy=([lat,lng]:Point)=>[lng,lat]
    const reply=stitchAnswers(chunkQuestion(q).map((part,i)=>{
      const line=i?coordinates.slice(21):coordinates.slice(0,22)
      const metrics=i?legs.slice(19):legs.slice(0,19)
      return fromValhallaRoute({code:'Ok',waypoints:part.points.map(p=>({location:xy(p)})),
        routes:[{geometry:{type:'LineString',coordinates:line.map(xy)},legs:metrics,
          distance:metrics.reduce((s,l)=>s+l.distance,0),duration:metrics.reduce((s,l)=>s+l.duration,0)}]},part)
    }),q)
    const transport=vi.mocked(rmpGatedFetch)
    transport.mockReset().mockResolvedValue({ok:true,json:async()=>reply} as Response)
    const fromTrip=channel==='legacy trip'?legacy:channel==='bad cut'?{...legacy,rmpChunkCuts:[19]}:undefined
    const fromDevice=channel==='legacy device'?legacy:channel==='bound device'?bound:undefined
    const lookup=vi.spyOn(routeCacheRepo,'get').mockResolvedValue(fromDevice?cachedAnswer(fromDevice):null)
    const get=vi.mocked(apiClient.get).mockResolvedValue({data:{roads:fromTrip?[fromTrip]:[]}})
    const written=vi.mocked(apiClient.put)
    const routed=channel==='fresh'||channel==='bound device'
    await assertBothMaps(legacy,routed?'routed':channel==='bad cut'?'unrouted':'ambiguous')
    assert.equal(transport.mock.calls.length,channel==='fresh'?1:0)
    assert.equal(lookup.mock.calls.length===0,!!fromTrip)
    const key=':verified-snaps:/api/rmp/osrm/route/v1/drivingdriving:'+getDistanceUnit()+':'+points.map(([x,y])=>y+','+x).join(';')
    assert.ok(lookup.mock.calls.every(([k])=>k===key))
    assert.equal(written.mock.calls.length,routed?1:0)
    if(!routed) return
    assert.deepEqual(written.mock.calls[0][1],bound)
    forgetTripRoads()
    get.mockResolvedValue({data:{roads:[JSON.parse(JSON.stringify(written.mock.calls[0][1]))]}})
    lookup.mockClear()
    router.mockClear()
    await assertBothMaps(bound,'routed')
    assert.equal(lookup.mock.calls.length+router.mock.calls.length,0)
    assert.equal(written.mock.calls.length,1)
  })
}

// All three legacy payloads claim the same 2,280 m and 190 s. A zero final
// leg with a hidden loop must not lend the earlier mileage to either view.
for(const [shape,channel] of [
  ['invalid','trip'],['invalid','device'],['mixed','trip'],['mixed','device'],
  ['flat','trip'],['flat','device'],['mixed','bound-invalid'],['mixed','bound-valid'],
] as const) it('checks part coincidence in both maps for '+shape+' via '+channel,async()=>{
  const actual=await vi.importActual<typeof import('../components/Map/RouteCalculator')>('../components/Map/RouteCalculator')
  router.mockImplementation(actual.calculateRouteWithLegs)
  rmpSetRouterAdvertised(true)
  const transport=vi.mocked(rmpGatedFetch)
  transport.mockReset().mockRejectedValue(new Error('unexpected fetch'))
  const index=['invalid','mixed','flat'].indexOf(shape)*4+['trip','device','bound-invalid','bound-valid'].indexOf(channel)
  const prefix:Point[]=Array.from({length:19},(_,i)=>[44.981+i/1000,-84-index/1000])
  const points=[...prefix,a,a]
  const coordinates=[...prefix,...(shape==='flat'?[a,a]:shape==='invalid'?[a,b,a]:[a,b,a,a])]
  const record:Road={source:'local',points,coordinates,snapped:proof(points),
    legs:[...prefix.map(()=>({distance:120,duration:10})),{distance:0,duration:0}],
    ...(channel==='bound-valid'?{rmpChunkCuts:[21]}:channel==='bound-invalid'?{rmpChunkCuts:[19]}:{})}
  const device=channel==='device'
  const get=vi.mocked(apiClient.get).mockResolvedValue({data:{roads:device?[]:[record]}})
  const lookup=vi.spyOn(routeCacheRepo,'get').mockResolvedValue(device?cachedAnswer(record):null)
  const put=vi.mocked(apiClient.put)
  const expected=shape==='flat'||channel==='bound-valid'?'routed':
    shape==='invalid'||channel==='bound-invalid'?'unrouted':'ambiguous'
  await assertBothMaps(record,expected)
  assert.equal(lookup.mock.calls.length,device?1:0)
  assert.equal(transport.mock.calls.length,0)
  assert.equal(put.mock.calls.length,device && expected==='routed'?1:0)
  if(device && expected==='routed'){
    assert.deepEqual(put.mock.calls[0][1],record)
    forgetTripRoads()
    get.mockResolvedValue({data:{roads:[JSON.parse(JSON.stringify(put.mock.calls[0][1]))]}})
    lookup.mockClear()
    router.mockClear()
    await assertBothMaps(record,'routed')
    assert.equal(lookup.mock.calls.length+router.mock.calls.length+transport.mock.calls.length,0)
    assert.equal(put.mock.calls.length,1)
  }
})
