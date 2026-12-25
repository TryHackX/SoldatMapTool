import assert from 'node:assert/strict';
import test from 'node:test';
import { layBotPaths } from '../src/shared/botPaths';
import { flagProblems } from '../src/shared/flagCheck';
import { checkDrawing } from '../src/shared/mapgen/checkDrawing';
import { finishDrawing } from '../src/shared/mapgen/drawingCheck';
import { createEmptyMap, makeQuadPolys } from '../src/shared/emptyMap';
import { parsePmsFull, serializePms, type PmsMapData, type PmsPolygon, type PmsWaypoint } from '../src/shared/pmsParser';
import { moveSoldier, SoldierGround, touchTable, type SoldierBody } from '../src/shared/soldierMotion';

const block = (left: number, top: number, right: number, bottom: number, polyType = 0) => makeQuadPolys(left, top, right, bottom, { polyType });
const spawns = (...places: [x: number, y: number, team: number][]) => places.map(([x, y, team], index) => ({ index, active: true, x, y, team }));
function mapWith(polygons: PmsPolygon[], spawnpoints: PmsMapData['spawnpoints'], jet = 0): PmsMapData {
  return { ...createEmptyMap(), polygons, props: [], colliders: [], waypoints: [], spawnpoints, startJet: jet, startJetGame: jet };
}
/** A closed room, 1600 wide, whose floor is at y = 0 */
const room = [...block(-840, 0, 840, 40), ...block(-840, -540, 840, -500), ...block(-840, -540, -800, 40), ...block(800, -540, 840, 40)];
const bases = spawns([-600, -10, 1], [600, -10, 2], [-700, -10, 5], [700, -10, 6]);

/** A bot that holds the keys of the point it goes to until it is `near` it, from its start to the end of the path. Answers where it ended. */
function follow(map: PmsMapData, waypoints: PmsWaypoint[], path: 1 | 2, near: number) {
  const start = map.spawnpoints.find((s) => s.team === path)!, ground = new SoldierGround(map), touch = touchTable(path, false), fuel = map.startJetGame;
  const body: SoldierBody = { x: start.x, y: start.y, vx: 0, vy: 0, grounded: false, onIce: false, jump: null, jetFuel: fuel, maxJetFuel: fuel };
  const far = (w: PmsWaypoint) => Math.hypot(w.x - body.x, w.y - body.y);
  let at = waypoints.filter((w) => w.pathNum === path).reduce((a, b) => (far(b) < far(a) ? b : a)), links = 0;
  for (; ; links++) {
    for (let tick = 0; far(at) >= near; tick++) {
      if (tick === 320) return { x: body.x, y: body.y, links, stuck: true };
      moveSoldier(body, { left: at.left, right: at.right, jump: at.up, crouch: at.down, jetpack: at.jetpack }, ground, touch);
    }
    if (!at.connections.length) return { x: body.x, y: body.y, links, stuck: false };
    at = waypoints[at.connections[0] - 1];
  }
}

test('path 1 leads from the flag of Alpha to the one of Bravo and path 2 back, one way, over points a soldier gets to', () => {
  const map = mapWith([...room, ...block(-60, -50, 60, 0)], bases), laid = layBotPaths(map)!;
  assert.ok(laid.waypoints.length > 8 && laid.waypoints.length < 60, String(laid.waypoints.length));
  assert.equal(laid.proven, laid.links);
  for (const [path, end] of [[1, 700], [2, -700]] as const) {
    for (const near of [18, 40, 65]) {
      const ended = follow(map, laid.waypoints, path, near);
      assert.equal(ended.stuck, false, `path ${path} at ${near}`);
      assert.ok(Math.abs(ended.x - end) < 90, `path ${path} at ${near} ends at ${ended.x}`);
    }
  }
  for (const w of laid.waypoints) {
    assert.ok(Number.isInteger(w.x) && Number.isInteger(w.y));
    for (const to of w.connections) {
      const next = laid.waypoints[to - 1];
      assert.equal(next.pathNum, w.pathNum);
      assert.ok(!next.connections.includes(w.index), 'links go one way');
      // The keys of a point are those that lead to it
      if (Math.abs(next.x - w.x) > 60) assert.deepEqual([next.left, next.right], next.x < w.x ? [true, false] : [false, true]);
    }
  }
  assert.ok(laid.waypoints.some((w) => w.up), 'a jump over the block in the middle');
  assert.ok(laid.waypoints.every((w) => !w.jetpack), 'no jets on a map without fuel');
});

test('jets are used where a jump is not enough, and without a way there is no path', () => {
  const wall = [...room, ...block(-30, -300, 30, 0)];
  const laid = layBotPaths(mapWith(wall, bases, 300))!;
  assert.ok(laid.waypoints.some((w) => w.jetpack));
  assert.equal(follow(mapWith(wall, bases, 300), laid.waypoints, 1, 40).stuck, false);
  assert.equal(layBotPaths(mapWith(wall, bases)), undefined);
});

test('without two flags the paths go round between the starts, each the other way', () => {
  const laid = layBotPaths(mapWith(room, spawns([-700, -10, 0], [0, -10, 0], [700, -10, 0])))!;
  for (const path of [1, 2]) {
    let at = laid.waypoints.find((w) => w.pathNum === path)!;
    const seen = new Set<number>();
    while (!seen.has(at.index)) {
      seen.add(at.index);
      assert.equal(at.connections.length, 1, 'nobody comes to an end');
      at = laid.waypoints[at.connections[0] - 1];
    }
    const xs = [...seen].map((n) => laid.waypoints[n - 1].x);
    assert.ok(Math.min(...xs) < -600 && Math.max(...xs) > 600);
  }
  assert.equal(layBotPaths(mapWith(room, spawns([0, -10, 0], [40, -10, 0]))), undefined);
});

test('what cannot be done on a map is said for each team, and only where the search knows enough', () => {
  const says = (map: PmsMapData, mode: Parameters<typeof flagProblems>[1] = 'ctf') => flagProblems(map, mode)?.map(({ what, team, flag, x }) => [what, team, flag, x].join(' '));
  assert.deepEqual(says(mapWith(room, bases, 60)), []);
  const wall = (type: number) => mapWith([...room, ...block(-30, -500, 30, 0, type)], bases, 60);
  assert.deepEqual(says(wall(0)), ['take 1 6 700', 'take 2 5 -700']);
  // Alpha attacks in infiltration, Bravo only guards
  assert.deepEqual(says(wall(0), 'inf'), ['take 1 6 700']);
  // Nobody passes this wall with a flag
  assert.deepEqual(says(wall(21)), ['home 1 6 -700', 'home 2 5 700']);
  assert.equal(says(wall(0), 'climb'), undefined);
  assert.equal(says(mapWith(room, bases), 'ctf'), undefined, 'without fuel players know more ways');
  assert.deepEqual(says(mapWith(room, bases), 'trenchwars'), []);
  assert.equal(says(mapWith(room, bases.slice(0, 3), 60)), undefined, 'a flag is missing');
});

test('a start in a closed pocket moves to the nearest good one of its team, and nothing else of the drawing changes', () => {
  const pocket = [...block(-400, -200, -300, -190), ...block(-400, -300, -300, -290), ...block(-410, -300, -400, -190), ...block(-300, -300, -290, -190)];
  const starts = spawns([-350, -210, 1], [-600, -10, 1], [500, -10, 1], [600, -10, 2], [-700, -10, 5], [700, -10, 6]);
  const map = parsePmsFull(serializePms(mapWith([...room, ...pocket], starts, 60)));
  const checked = checkDrawing(map, 'ctf', 'normal');
  assert.deepEqual(checked.check.moved, [[0, -600, -10]]);
  assert.deepEqual(checked.check.problems, []);
  assert.equal(checked.check.points, checked.waypoints.length);

  const whole = finishDrawing(map, checked, true), bare = finishDrawing(map, checked, false);
  assert.deepEqual(whole.spawnpoints.map(({ x, y, team }) => [x, y, team]), [[-600, -10, 1], ...map.spawnpoints.slice(1).map(({ x, y, team }) => [x, y, team])]);
  assert.equal(whole.waypoints.length, checked.waypoints.length);
  assert.equal(bare.waypoints.length, 0);
  assert.equal(whole.polygons, map.polygons);
  assert.notEqual(whole.crc32, map.crc32);
  // The file holds them as they were laid
  const read = parsePmsFull(serializePms(whole)).waypoints;
  assert.deepEqual(read.map(({ x, y, left, right, up, down, jetpack, pathNum, connections }) => ({ x, y, left, right, up, down, jetpack, pathNum, connections })),
    checked.waypoints.map(({ x, y, left, right, up, down, jetpack, pathNum, connections }) => ({ x, y, left, right, up, down, jetpack, pathNum, connections })));
  assert.equal(finishDrawing(map, undefined, true), map);
});
