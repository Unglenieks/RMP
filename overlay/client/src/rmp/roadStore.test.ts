import { strict as assert } from 'node:assert'
import { knownMigrationNames, unknownMigrations } from '../../../server/src/db/known-migrations'
import { DatabaseSync } from 'node:sqlite'
import { it, vi, afterEach } from 'vitest'
import { loadRoads, shareRoads, storeRoad } from '../../../server/src/rmp/roads'
import { Migration20200101900010_rmp_trip_roads as Roads } from '../../../server/src/db/migrations/Migration20200101900010_rmp_trip_roads'
import { crewLegs, readRoad, roadKey, type Point, type Road } from './roadModel'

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
    await storeRoad(em,1,{...road(a,b),points:[a,via,b],legs:[{distance:1,duration:2},{distance:3,duration:4}]})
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
