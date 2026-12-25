import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePmsFull } from '../src/shared/pmsParser';
import { findFloorBelow } from '../src/client/utils/mapGeometry';
import { earClipTriangulate, polygonSignedArea2 } from '../src/shared/pmsCompiler';
import { closestOnSegment, pointInRing, pointInTriInclusive, triangleCentre } from '../src/shared/polygonGeometry';
import { buildSyntheticPms } from './helpers';

test('a soldier dropped above a floor lands on the first player-solid surface below', () => {
  // The synthetic map has one Normal triangle (0,0) (100,0) (0,100): its top edge is a floor at y = 0
  const map = parsePmsFull(buildSyntheticPms({}));
  assert.equal(findFloorBelow(map, 20, -50, 960), 0);
  assert.equal(findFloorBelow(map, 20, -2000, 960), null, 'too far above the floor');
  assert.equal(findFloorBelow(map, 20, 20, 960), null, 'inside the polygon: no floor to drop to');
  assert.equal(findFloorBelow(map, 150, -50, 960), null, 'nothing below');

  // Players fall through bullet-only, non-colliding and background polygons
  for (const polyType of [1, 3, 24]) {
    const pass = { ...map, polygons: map.polygons.map((p) => ({ ...p, polyType })) };
    assert.equal(findFloorBelow(pass, 20, -50, 960), null, `type ${polyType}`);
  }
});

test('the nearest point of a side, also past its ends and on a side without length', () => {
  const a = { x: 0, y: 0 }, b = { x: 10, y: 0 };
  assert.deepEqual(closestOnSegment(4, 3, a, b), { x: 4, y: 0, t: 0.4 });
  assert.deepEqual(closestOnSegment(-5, 3, a, b), { x: 0, y: 0, t: 0 });
  assert.deepEqual(closestOnSegment(25, -3, a, b), { x: 10, y: 0, t: 1 });
  assert.deepEqual(closestOnSegment(7, 7, a, a), { x: 0, y: 0, t: 0 });
});

test('a point is inside a triangle in either order of its corners, and inside an outline with a bay only where it is filled', () => {
  const [a, b, c] = [{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 0, y: 30 }], middle = triangleCentre([a, b, c]);
  assert.deepEqual(middle, { x: 10, y: 10 });
  for (const [p, q, r] of [[a, b, c], [a, c, b]]) {
    assert.ok(pointInTriInclusive(middle.x, middle.y, p, q, r) && pointInTriInclusive(15, 0, p, q, r), 'the middle and the edge');
    assert.equal(pointInTriInclusive(20, 20, p, q, r), false);
  }
  const u = [[0, 0], [10, 0], [10, 30], [20, 30], [20, 0], [30, 0], [30, 40], [0, 40]].map(([x, y]) => ({ x, y }));
  assert.deepEqual([[5, 5], [15, 5], [25, 5], [15, 35], [35, 5]].map(([x, y]) => pointInRing(x, y, u)), [true, false, true, true, false]);
});

test('long laser outline preserves area and distributes diagonals, ambiguous loops produce no faces', () => {
  const ring = Array.from({length:36}, (_,i) => ({
    x: 270 * Math.cos(2*Math.PI*i/36), y: 50 * Math.sin(2*Math.PI*i/36),
  }));
  const tris = earClipTriangulate(ring);
  assert.equal(tris.length, ring.length-2);
  const incidence = new Map<string, number>();
  for (const tri of tris) for (const v of tri) {
    const k = v.x + '/' + v.y;
    incidence.set(k, (incidence.get(k) ?? 0) + 1);
  }
  assert.ok(Math.max(...incidence.values()) < ring.length / 3);
  const twiceArea = ring.reduce((sum,p,i) => {const q=ring[(i+1)%ring.length];return sum+p.x*q.y-q.x*p.y;},0);
  assert.ok(Math.abs(tris.reduce((sum,tri) => sum+polygonSignedArea2(...tri),0)-twiceArea) < 1e-6);
  assert.deepEqual(earClipTriangulate([{x:0,y:0},{x:10,y:10},{x:0,y:10},{x:10,y:0}]),[]);
  assert.deepEqual(earClipTriangulate([{x:0,y:0},{x:4,y:0},{x:10,y:0}]),[]);
});
