import { strict as assert } from 'node:assert'
import { it } from 'vitest'
import { fitRoad } from './tripRoads'
import { driveStatus, readRoad, type Point } from './roadModel'

it('thins a 5,700-point drive to fit the store and keeps its ends, snaps and status (Panel v1 R2 Astra 6, Neon 2)', () => {
  const a: Point = [46.5436, -87.3954], b: Point = [43.0631, -86.2284]
  const line: Point[] = Array.from({ length: 5700 }, (_, i) => {
    const t = i / 5699
    return [+(a[0] + (b[0] - a[0]) * t + Math.sin(i / 40) * 0.01).toFixed(6), +(a[1] + (b[1] - a[1]) * t).toFixed(6)] as Point
  })
  line[0] = a; line[line.length - 1] = b
  const road = { source: 'public' as const, points: [a, b], coordinates: line, legs: [{ distance: 689000, duration: 29340 }],
    snapped: [{ asked: a, at: a }, { asked: b, at: b }] }
  assert.ok(JSON.stringify(road).length > 96000)
  assert.equal(readRoad(road), null, 'too big as the router gave it')
  const fit = fitRoad(road)
  assert.ok(JSON.stringify(fit).length <= 95000)
  assert.deepEqual(fit.coordinates[0], a)
  assert.deepEqual(fit.coordinates[fit.coordinates.length - 1], b)
  assert.ok(readRoad(fit), 'fits the store')
  assert.equal(driveStatus(fit), driveStatus({ ...road }))
  assert.deepEqual(fit.legs, road.legs)
})
