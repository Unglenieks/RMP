import { strict as assert } from 'node:assert'
import { knownMigrationNames, unknownMigrations } from '../../../server/src/db/known-migrations'
import { DatabaseSync } from 'node:sqlite'
import { it, vi, afterEach } from 'vitest'
import { loadRoads, shareRoads, storeRoad } from '../../../server/src/rmp/roads'
import { Migration20200101900010_rmp_trip_roads as Roads } from '../../../server/src/db/migrations/Migration20200101900010_rmp_trip_roads'
import { chunkQuestion, fromValhallaRoute, stitchAnswers } from '../../../server/src/rmp/router/translate'
import { driveStatus, crewLegs, readRoad, roadKey, type Point, type Road } from './roadModel'

const a: Point = [45,-84], b: Point = [45.1,-84.1], c: Point = [45.2,-84.2], d: Point = [45.3,-84.3]
const road = (from: Point, to: Point): Road => ({
  source:'public', points:[from,to], coordinates:[from,[45.08,-84.05],to], legs:[{ distance:12000,duration:720 }],
})
const row = (id: number, p: Point) => ({ id, order_index:id, place: { id, lat:p[0],lng:p[1] } })
const rules = new Map([1,2,3,4].map(id => [id, { mode:'driving', via:[] }]))
afterEach(() => vi.unstubAllEnvs())

it('runs the production migration in memory and scopes, replaces, bounds and cascades saved geometry', async () => {
  vi.stubEnv('RMP_ROUTER_URL','')
  const db = new DatabaseSync(':memory:')
  try {
    db.exec('pragma foreign_keys=on; create table trips(id integer primary key); insert into trips values(1),(2);')
    // Start with existing trips, an ordinary note, a prior migration and a
    // synthetic later write. An image-only rollback must not pass the old guard.
    const before = 'Migration20200101900000_rmp_a_note_names_its_people'
    const added = 'Migration20200101900010_rmp_trip_roads'
    const known = knownMigrationNames('../server/src/db/migrations')
    const prior = new Set(known)
    assert.ok(prior.delete(added) && prior.has(before))
    db.exec("create table collab_notes(id integer primary key, trip_id integer, content text); insert into collab_notes values(37,2,'saved fuel');" +
      "create table mikro_orm_migrations(name text); insert into mikro_orm_migrations values('"+before+"')")
    const history = () => db.prepare('select name from mikro_orm_migrations').all().map(r=>String(r.name))
    assert.deepEqual(unknownMigrations(history(),prior),[])
    const upgrade = () => {
      Roads.prototype.up.call({ addSql: (statement: string) => db.exec(statement) })
      db.prepare('insert into mikro_orm_migrations values (?)').run(added)
    }
    db.exec('begin')
    upgrade()
    assert.deepEqual(unknownMigrations(history(),known),[])
    assert.deepEqual(unknownMigrations(history(),prior),[added])
    db.exec('rollback')
    assert.deepEqual(unknownMigrations(history(),prior),[])
    assert.equal(db.prepare("select count(*) n from sqlite_master where name='rmp_trip_roads'").get()?.n,0)
    upgrade()
    assert.equal(db.prepare('select content from collab_notes where id=37').get()?.content,'saved fuel')
    db.exec("update collab_notes set content='later write' where id=37")
    const em = {getConnection: () => ({execute: (sql:string,args:number[],method:string) =>
      method === 'all' ? db.prepare(sql).all(...args) : db.prepare(sql).run(...args)})} as never
    assert.equal(await storeRoad(em,1,{...road(a,b),customer:'omit'}),true)
    assert.equal(await storeRoad(em,1,{...road(a,b),source:'local'}),false)
    assert.deepEqual(await loadRoads(em,2),[])
    assert.deepEqual(await loadRoads(em,1),[road(a,b)])
    const replacement = {...road(a,b),coordinates:[a,b]}
    await storeRoad(em,1,replacement)
    assert.deepEqual(await loadRoads(em,1),[replacement])
    db.exec('create table days(id integer,trip_id integer,default_transport_mode text); insert into days values(7,1,null);' +
      'create table places(id integer,trip_id integer,lat real,lng real); insert into places values(1,1,45,-84),(2,1,45.1,-84.1);' +
      'create table day_assignments(id integer,day_id integer,place_id integer,order_index integer,leg_transport_mode text);' +
      'insert into day_assignments values(1,7,1,0,null),(2,7,2,1,null);' +
      'create table roadtrip_vias(id integer,day_id integer,after_order_index integer,sequence integer,lat real,lng real)')
    const visible = {'7':[row(1,a),row(2,b)]}
    const publicLeg = async (narrowed=false) => (await shareRoads(em,1,visible,narrowed))[0]
    assert.deepEqual(await publicLeg(),{day:7,path:[a,b],routed:true})
    assert.equal((await publicLeg(true)).routed,false)
    db.exec("update days set default_transport_mode='walking'")
    assert.equal((await publicLeg()).routed,false)
    db.exec("update days set default_transport_mode='driving';insert into roadtrip_vias values(1,7,0,0,45.05,-84.05)")
    assert.equal((await publicLeg()).routed,false)
    const via: Point = [45.05,-84.05]
    await storeRoad(em,1,{...road(a,b),points:[a,via,b],coordinates:[a,via,b],snapped:[a,via,b].map(p=>({asked:p,at:p})),legs:[{distance:1,duration:2},{distance:3,duration:4}]})
    assert.equal((await publicLeg()).routed,true)
    for (let i=0;i<260;i++) await storeRoad(em,1,road(a,[46+i/1000,-83]))
    assert.equal((await loadRoads(em,1)).length,256)
    db.exec('delete from trips where id=1')
    assert.deepEqual(await loadRoads(em,1),[])
    assert.equal(db.prepare('select content from collab_notes where id=37').get()?.content,'later write')
    assert.deepEqual(db.prepare('pragma foreign_key_check').all(),[])
  } finally { db.close() }
})

it('never emits old, hidden or cross-group paths, long jumps or flight connectors', () => {
  const rows = {7:[{...row(1,a),rmp_paths:[1]},{...row(2,b),rmp_paths:[2]}, {...row(3,c),rmp_break_from:[1]},row(4,d)]}
  const all = [road(a,b),road(a,c),road(b,c),road(c,d),road(d,a)]
  assert.deepEqual(crewLegs(rows,all,rules,'public').map(r=>r.path),[road(c,d).coordinates,road(b,c).coordinates])
  const excluded = {7:[row(1,a),{...row(2,b),route_excluded:true},row(3,c)]}
  assert.deepEqual(crewLegs(excluded,all,rules,'public').map(r=>r.path),[road(a,c).coordinates])
  assert.deepEqual(crewLegs({7:[row(1,a),row(2,[0,0])]},all,rules,'public'),[])
})

it('enters the start of a stage and departs its finish, even when the next drive is unavailable', () => {
  const stage = {...row(2,b),place:{...row(2,b).place,route_geometry:JSON.stringify([b,c])}}
  const rows = {7:[row(1,a),stage,row(3,d)]}
  const legs = crewLegs(rows,[road(a,b),road(b,d)],rules,'public')
  assert.deepEqual(legs,[{day:7,path:road(a,b).coordinates,routed:true},{day:7,path:[c,d],routed:false}])
})

it('handles consecutive control rows and two passes of a track with elevation', () => {
  const place = {...row(1,a).place,route_geometry:JSON.stringify([[...a,105],[...b,111]])}
  const stages = ['SS1 start','SS1 finish','SS2 start'].map((notes,i)=>({id:i+1,place,notes}))
  assert.deepEqual(crewLegs({7:stages},[road(b,a)],rules,'public'),[{day:7,path:road(b,a).coordinates,routed:true}])
})

it('refuses invalid points, direction, sizes and silently added metadata', () => {
  const r = road(a,b)
  for (const bad of [{points:[a,[NaN,0]]},{source:'plugin'},{coordinates:[b,a]},{coordinates:[a]},{legs:[]},
    {legs:[{distance:Infinity,duration:0}]},{coordinates:[a,...Array(6000).fill(a),b]}]) assert.equal(readRoad({...r,...bad}),null)
  assert.deepEqual(readRoad({...r,legs:[{...r.legs[0],private:'x'}],trip_id:99}),r)
  assert.notEqual(roadKey(r),roadKey(road(b,a)))
})

it('keeps legacy reads separate from new writes and crew routing',async()=>{
  vi.stubEnv('RMP_ROUTER_URL','')
  const B: Point=[45.01,-84]
  const collapsed: Road={...road(a,B),coordinates:[B,B]}
  const good: Road={...road(a,B),coordinates:[a,a,B],snapped:[a,B].map(p=>({asked:p,at:p}))}
  const calls:string[]=[]
  const em={getConnection:()=>({execute:(sql:string)=>{
    calls.push(sql)
    return [{payload:JSON.stringify(collapsed)}]
  }})} as never
  assert.deepEqual(await loadRoads(em,1),[collapsed])
  assert.equal(await storeRoad(em,1,collapsed),false)
  assert.equal(calls.length,1)
  const rows={'7':[row(1,a),row(2,B)]}
  assert.deepEqual(crewLegs(rows,[collapsed],rules,'public'),[{day:7,routed:false,path:[a,B]}])
  for(const value of [good,{...good,coordinates:[[45.001,-84],[45.009,-84]],snapped:[a,B].map((p,i)=>({asked:p,at:[i ? 45.009 : 45.001,-84]}))}, {...road(a,a),coordinates:[a,a],legs:[{distance:0,duration:0}]}]){
    assert.equal(await storeRoad(em,1,value),true)
  }
  assert.equal(await storeRoad(em,1,{...collapsed,points:[a,B,a],legs:[...collapsed.legs,...collapsed.legs]}),false)
})

it('rejects ambiguous or contradictory direction even at exact pins, without discarding valid crossed snaps',async()=>{
  vi.stubEnv('RMP_ROUTER_URL','')
  const B:Point=[45.01,-84]
  const base={...road(a,B),coordinates:[a,B],legs:[{distance:1200,duration:90}]}
  const snap=(asked:Point[],at:Point[])=>asked.map((p,i)=>({asked:p,at:at[i]}))
  const em={getConnection:()=>({execute:vi.fn()})} as never
  for(const value of [base,{...base,coordinates:[B,a]},
    {...base,snapped:snap([a,B],[B,a])},{...base,snapped:snap([B,a],[a,B])},
    {...base,points:[a,a],coordinates:[B,B],snapped:snap([a,a],[a,B])},
    {...base,points:[a,a],coordinates:[a,a]}, {...base,points:[a,a],coordinates:[a,a],snapped:snap([a,a],[a,a])},
    {...base,snapped:[]},{...base,snapped:null},{...base,snapped:[{asked:a,at:a},null]}]){
    assert.equal(await storeRoad(em,1,value),false,JSON.stringify(value))
  }
  assert.deepEqual(crewLegs({7:[row(1,a),row(2,B)]},[base],rules,'public'),[{day:7,path:[a,B],routed:false,ambiguous:true}])
  const crossed={...base,coordinates:[B,a],snapped:snap([a,B],[B,a])}
  assert.equal(await storeRoad(em,1,crossed),true)
  assert.deepEqual(crewLegs({7:[row(1,a),row(2,B)]},[crossed],rules,'public'),[{day:7,path:[B,a],routed:true}])
  const via={...base,points:[a,B,b,c],coordinates:[a,b,B,c],legs:Array(3).fill(base.legs[0]),snapped:snap([a,B,b,c],[a,B,b,c])}
  assert.equal(await storeRoad(em,1,via),false)
  assert.equal(await storeRoad(em,1,{...via,coordinates:via.points}),true)
})

it('refuses disconnected router chunks, retaining exact shared vertices only',()=>{
  const part=(x:Point,y:Point,missing=false)=>{
    const raw=[x,y].map(([lat,lng])=>[lng,lat])
    const leg={distance:2300,duration:180}
    return fromValhallaRoute({code:'Ok',routes:[{...leg,legs:[leg],geometry:{type:'LineString',coordinates:raw}}],
      waypoints:missing?[null,null]:raw.map(location=>({location}))},
      {profile:'driving',overview:'full',geometries:'geojson',points:[x,y]})
  }
  const q={profile:'driving' as const,overview:'full' as const,geometries:'geojson' as const,points:[a,b,c]}
  assert.equal(stitchAnswers([part(a,b),part(d,c)],q).code,'RouterUnavailable')
  assert.equal(stitchAnswers([part(a,b),part(b,c)],q).rmpVerifiedWaypoints,true)
  assert.equal(stitchAnswers([part(a,b),part(b,c,true)],q).rmpVerifiedWaypoints,false)
})

it('treats close endpoint orientation as unknown unless the requested pins and ordered snaps agree',()=>{
  const B:Point=[45.01,-84], x:Point=[45.006,-84], y:Point=[45.003,-84]
  const points=[a,B]
  const metrics=[{distance:1200,duration:90}]
  for(const coordinates of [[a,B],[B,a],[x,y],[y,x],[a,a,B]]){
    const first=coordinates[0], last=coordinates[coordinates.length-1]
    const input={coordinates,points,legs:metrics}
    assert.equal(driveStatus(input),'ambiguous')
    assert.equal(driveStatus({...input,snapped:[{asked:a,at:first},{asked:B,at:last}]}),'routed')
    assert.equal(driveStatus({...input,snapped:[{asked:a,at:last},{asked:B,at:first}]}),'ambiguous')
    assert.equal(driveStatus({...input,snapped:[{asked:B,at:first},{asked:a,at:last}]}),'ambiguous')
  }
  const bad={points:[a,a],coordinates:[B,B],legs:metrics,snapped:[{asked:a,at:a},{asked:a,at:B}]}
  assert.equal(driveStatus(bad),'ambiguous')
  assert.equal(driveStatus({...bad,snapped:undefined}),'unrouted')
  assert.equal(driveStatus({...bad,legs:[{distance:0,duration:0}]}),'ambiguous')
  assert.equal(driveStatus({...bad,legs:[{distance:0,duration:0}],snapped:[{asked:a,at:B},{asked:a,at:B}]}),'coincident')
  const secretFree=readRoad({...road(a,b),snapped:[a,b].map(p=>({asked:p,at:p,metadata:'omit'}))})
  assert.deepEqual(secretFree?.snapped,[a,b].map(p=>({asked:p,at:p})))
})

it('requires a single ordered allocation of real horizontal edges to all positive via legs', async()=>{
  vi.stubEnv('RMP_ROUTER_URL','')
  const em={getConnection:()=>({execute:vi.fn()})} as never
  const points=[a,a,a,c]
  const metrics={distance:1200,duration:90}, zero={distance:0,duration:0}, onward={distance:28000,duration:900}
  for(const geometry of [[a,c],[a,a,a,c],[a,b,a,c],[a,b,a,a,c],[a,b,a,b,a,c],[a,b,a,c,b,c]]){
    for(const first of [zero,metrics]) for(const second of [zero,metrics]){
      const legs=[first,second,onward]
      const record:Road={source:'public',points,coordinates:geometry,snapped:points.map(p=>({asked:p,at:p})),legs}
      // Exhaustively enumerate both intermediate cut points. A movement must
      // own an edge between its own assigned vertices, not anywhere on the line.
      let exists=false
      for(let i=0;i<geometry.length;i++) for(let j=i;j<geometry.length;j++){
        if(geometry[i]!==a || geometry[j]!==a)continue
        const cut=[0,i,j,geometry.length-1]
        if(legs.every((leg,k)=>!leg.distance ||
          geometry.slice(cut[k],cut[k+1]).some((p,t)=>p!==geometry[cut[k]+t+1]))) exists=true
      }
      assert.equal(driveStatus(record),exists?'routed':'unrouted',JSON.stringify(record))
      assert.equal(await storeRoad(em,1,record),exists)
      const policy=new Map([[1,{mode:'driving',via:[a,a],nextId:2}]])
      const shared=crewLegs({7:[row(1,a),row(2,c)]},[record],policy,'public')
      assert.deepEqual(shared,[{day:7,path:exists?geometry:[a,c],routed:exists}])
    }
  }
})

it('checks both actual junction snaps before removing the overlapping waypoint at stop 20',()=>{
  const points:Point[]=Array.from({length:21},(_,i)=>[45+i/1000,-84])
  const question={profile:'driving' as const,overview:'full' as const,geometries:'geojson' as const,points}
  const parts=chunkQuestion(question).map(q=>{
    const xy=q.points.map(([lat,lng])=>[lng,lat])
    const leg={distance:111,duration:10}
    return fromValhallaRoute({code:'Ok',routes:[{distance:111*(xy.length-1),duration:10*(xy.length-1),
      geometry:{type:'LineString',coordinates:xy},legs:xy.slice(1).map(()=>leg)}],waypoints:xy.map(location=>({location}))},q)
  })
  assert.equal(parts.length,2)
  const good=stitchAnswers(parts,question)
  assert.equal(good.rmpVerifiedWaypoints,true)
  assert.equal((good.waypoints as unknown[]).length,21)
  for(const [left,right] of [[true,false],[false,true],[true,true]]){
    const changed=structuredClone(parts)
    const l=changed[0].waypoints as {location:number[]}[]
    const r=changed[1].waypoints as {location:number[]}[]
    if(left) l[19].location=[-84,45.0195]
    if(right) r[0].location=[-84,45.0195]
    assert.equal(stitchAnswers(changed,question).code,'RouterUnavailable')
  }
})

it('does not treat elevation alone as movement or fabricated waypoints as zero-drive evidence',()=>{
  const q={profile:'driving' as const,overview:'full' as const,geometries:'geojson' as const,points:[a,a]}
  const xy=[-84,45], other=[-84,45.01]
  const zero={distance:0,duration:0}, positive={distance:1200,duration:90}
  for(const line of [[xy,xy],[[...xy,100],[...xy,100]],[[...xy,100],[...xy,101]]]){
    for(const total of [zero,positive]) for(const leg of [zero,positive]) for(const snaps of [[xy,xy],[xy,other],undefined]){
      const answer=fromValhallaRoute({code:'Ok',routes:[{...total,legs:[leg],geometry:{type:'LineString',coordinates:line}}],
        waypoints:snaps?.map(location=>({location}))},q)
      assert.equal(answer.code,total===zero && leg===zero && snaps?.[1]===xy?'Ok':'RouterUnavailable')
    }
  }
})

it('binds shared snaps to their original part before stitching, saving and sharing',async()=>{
  vi.stubEnv('RMP_ROUTER_URL','http://router.invalid')
  const db=new DatabaseSync(':memory:')
  try {
    db.exec('pragma foreign_keys=on; create table trips(id integer primary key); insert into trips values(1)')
    Roads.prototype.up.call({addSql:(sql:string)=>db.exec(sql)})
    const em={getConnection:()=>({execute:(sql:string,args:number[],method:string)=>
      method==='all'?db.prepare(sql).all(...args):db.prepare(sql).run(...args)})} as never
    const xy=([lat,lng]:Point)=>[lng,lat]
    for(const n of [18,19]){
      const prefix:Point[]=Array.from({length:n},(_,i)=>[44.95+i/1000,-84])
      const points=[...prefix,a,a,c]
      const coordinates=[...prefix,...(n===18?[a,a,b,a,c]:[a,b,a,a,c])]
      const q={points,profile:'driving' as const,overview:'full' as const,geometries:'geojson' as const}
      const policy=new Map([[1,{mode:'driving',via:points.slice(1,-1),nextId:2}]])
      const rows={7:[row(1,points[0]),row(2,c)]}
      const share=(record:Road)=>crewLegs(rows,[record],policy,'local')[0]
      for(const positive of [true,false]){
        const legs=points.slice(1).map((_,i)=>i===n ? positive ? {distance:1200,duration:90} :
          {distance:0,duration:0} : {distance:28000,duration:900})
        const legacy:Road={source:'local',points,coordinates,legs,snapped:points.map(p=>({asked:p,at:p}))}
        const saved=readRoad(JSON.parse(JSON.stringify(legacy)))!
        assert.equal(driveStatus(saved),positive?'ambiguous':'routed')
        assert.equal(await storeRoad(em,1,legacy),!positive)
        assert.equal(share(saved).routed,!positive)
        assert.deepEqual(share(saved).path,positive?[points[0],c]:coordinates)
        for(const cut of n===18?[18,19,21]:[19,21,22]){
          const possible=!positive || cut===(n===18?21:19)
          const chunks=chunkQuestion(q)
          const parts=chunks.map((part,i)=>{
            const line=i?coordinates.slice(cut):coordinates.slice(0,cut+1)
            const metrics=i?legs.slice(19):legs.slice(0,19)
            return fromValhallaRoute({code:'Ok',waypoints:part.points.map(p=>({location:xy(p)})),
              routes:[{geometry:{type:'LineString',coordinates:line.map(xy)},legs:metrics,
                distance:metrics.reduce((s,l)=>s+l.distance,0),duration:metrics.reduce((s,l)=>s+l.duration,0)}]},part)
          })
          assert.deepEqual(parts.map(p=>p.code),['Ok','Ok'])
          const stitched=stitchAnswers(parts,q)
          assert.equal(stitched.code,possible?'Ok':'RouterUnavailable')
          const record={...legacy,rmpChunkCuts:[cut]}
          assert.equal(roadKey(record),roadKey(legacy))
          assert.equal(driveStatus(record),possible?'routed':'unrouted')
          assert.equal(share(record).routed,possible)
          assert.equal(await storeRoad(em,1,record),possible)
          if(!possible) continue
          assert.deepEqual(stitched.rmpChunkCuts,[cut])
          assert.deepEqual((stitched.routes as {geometry:{coordinates:number[][]}}[])[0].geometry.coordinates,coordinates.map(xy))
          const reload=(await loadRoads(em,1)).find(r=>roadKey(r)===roadKey(record))!
          assert.deepEqual(reload,record)
          assert.deepEqual(share(reload),{day:7,path:coordinates,routed:true})
        }
        for(const cuts of [[],[0],[19.5],[coordinates.length-1],[19,21],null,'19']){
          assert.equal(readRoad({...legacy,rmpChunkCuts:cuts}),null)
        }
        assert.equal(readRoad({...legacy,source:'public',rmpChunkCuts:[19]}),null)
        assert.equal(readRoad({...legacy,snapped:undefined,rmpChunkCuts:[19]}),null)
        assert.equal(driveStatus({...legacy,rmpChunkCuts:[20]}),'unrouted')
      }
    }
  } finally { db.close() }
})

it('legacy local joins obey the same coincidence rules as every recorded cut',async()=>{
  vi.stubEnv('RMP_ROUTER_URL','http://router.invalid')
  const prefix:Point[]=Array.from({length:19},(_,i)=>[44.981+i/1000,-84])
  const zero={distance:0,duration:0}, moving={distance:120,duration:10}
  const stops=[...prefix,a,a]
  const trailing:Road={source:'local',points:stops,coordinates:[],snapped:stops.map(p=>({asked:p,at:p})),
    legs:[...prefix.map(()=>moving),zero]}
  const front=[...Array<Point>(20).fill(a),c]
  const leading:Road={source:'local',points:front,coordinates:[],snapped:front.map(p=>({asked:p,at:p})),
    legs:[...prefix.map(()=>zero),moving]}
  const db=new DatabaseSync(':memory:')
  try {
    db.exec('pragma foreign_keys=on; create table trips(id integer primary key); insert into trips values(1)')
    Roads.prototype.up.call({addSql:(sql:string)=>db.exec(sql)})
    const em={getConnection:()=>({execute:(sql:string,args:number[],method:string)=>
      method==='all'?db.prepare(sql).all(...args):db.prepare(sql).run(...args)})} as never
    type State='routed'|'unrouted'|'ambiguous'
    async function verify(record:Road, line:Point[], expected:State, cuts:[number,State][]){
      const legacy={...record,coordinates:line}
      const from=record.points[0], to=record.points[record.points.length-1]
      const via=record.points.slice(1,-1)
      const crew=(r:Road)=>crewLegs({7:[row(1,from),row(2,to)]},[r],
        new Map([[1,{mode:'driving',via,nextId:2}]]),'local')[0]
      // Assert every possible interior occurrence, including duplicates.
      assert.deepEqual(line.flatMap(([x,y],i)=>i>0 && i<line.length-1 && x===a[0] && y===a[1]?[i]:[]),
        cuts.map(([cut])=>cut))
      async function check(r:Road,want:State){
        const restored=readRoad(JSON.parse(JSON.stringify(r)))!
        assert.deepEqual(restored,r)
        assert.equal(driveStatus(restored),want)
        assert.equal(roadKey(restored),roadKey(legacy))
        const routed=want==='routed'
        assert.deepEqual(crew(restored),{day:7,routed,path:routed?line:[from,to],
          ...(want==='ambiguous'?{ambiguous:true}:{})})
        const before=await loadRoads(em,1)
        assert.equal(await storeRoad(em,1,restored),routed)
        const after=await loadRoads(em,1)
        if(routed) assert.deepEqual(after.find(x=>roadKey(x)===roadKey(restored)),restored)
        else assert.deepEqual(after,before)
      }
      await check(legacy,expected)
      for(const [cut,status] of cuts) await check({...legacy,rmpChunkCuts:[cut]},status)
    }
    await verify(trailing,[...prefix,a,a],'routed',[[19,'routed']])
    await verify(trailing,[...prefix,a,b,a],'unrouted',[[19,'unrouted']])
    await verify(trailing,[...prefix,a,b,a,a],'ambiguous',[[19,'unrouted'],[21,'routed']])
    await verify(trailing,[...prefix,a,a,a],'routed',[[19,'routed'],[20,'routed']])
    await verify(leading,[a,a,c],'routed',[[1,'routed']])
    await verify(leading,[a,b,a,c],'unrouted',[[2,'unrouted']])
    await verify(leading,[a,a,b,a,c],'ambiguous',[[1,'routed'],[3,'unrouted']])
    await verify(leading,[a,a,a,c],'routed',[[1,'routed'],[2,'routed']])
    // A real loop with distance remains possible. Time alone cannot turn a
    // same-pin, zero-distance excursion into a driven part.
    await verify({...trailing,legs:stops.slice(1).map(()=>moving)},[...prefix,a,b,a],'routed',[[19,'routed']])
    await verify({...trailing,legs:[...prefix.map(()=>moving),{distance:0,duration:10}]},
      [...prefix,a,b,a],'unrouted',[[19,'unrouted']])
    const shifted:Point=[45.001,-84]
    const different=[...prefix,a,shifted]
    await verify({...trailing,points:different,snapped:different.map((asked,i)=>({asked,at:stops[i]}))},
      [...prefix,a,a],'unrouted',[[19,'unrouted']])
    // A long dwell at the same snap must not turn one impossible boundary
    // into a unique one, even when the last of many choices is valid.
    const long=[...prefix,...Array<Point>(4000).fill(a),b,a,a]
    const repeated=readRoad({...trailing,coordinates:long})!
    assert.equal(driveStatus(repeated),'ambiguous')
    assert.equal(driveStatus({...repeated,rmpChunkCuts:[19]}),'unrouted')
    assert.equal(driveStatus({...repeated,rmpChunkCuts:[long.length-2]}),'routed')
  } finally {db.close()}
})
