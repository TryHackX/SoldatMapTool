import assert from 'node:assert/strict';
import test from 'node:test';
import { EditorSpatialIndex } from '../src/client/editor/spatialIndex';
import { createSoldierPlaytestState, stepSoldierPlaytest, type SoldierPlaytestInput } from '../src/client/editor/soldierPlaytest';
import { createEmptyMap, makeQuadPolys } from '../src/shared/emptyMap';
import type { PmsMapData, PmsPolygon } from '../src/shared/pmsParser';
import { SoldierGround, type SoldierTeam } from '../src/shared/soldierMotion';
import { exploreReach, reachOfTeams, wayToFlag } from '../src/shared/soldierReach';

const spawn = (x: number, y: number, team = 1, index = 0) => ({ index, active: true, x, y, team });
function mapWith(polygons: PmsPolygon[], jet = 0, spawnpoints = [spawn(0, -10)]): PmsMapData {
  return { ...createEmptyMap(), polygons, props: [], colliders: [], waypoints: [], spawnpoints, startJet: jet, startJetGame: jet };
}
const block = (left: number, top: number, right: number, bottom: number, polyType = 0) => makeQuadPolys(left, top, right, bottom, { polyType });
const reachIn = (map: PmsMapData, { team = 1, carryingFlag = false, start = { x: 0, y: -10 } }: { team?: SoldierTeam; carryingFlag?: boolean; start?: { x: number; y: number } } = {}) =>
  exploreReach({ ground: new SoldierGround(map), team, starts: [start], carryingFlag });
/** A closed room, 800 wide, whose floor is at y = 0 */
const room = (height = 400) => [...block(-440, 0, 440, 40), ...block(-440, -height - 40, 440, -height),
  ...block(-440, -height - 40, -400, 40), ...block(400, -height - 40, 440, 40)];

/** The playtest itself, as the yardstick: the height and the length of the furthest jump of a runner */
function furthest() {
  const map = mapWith(block(-4000, 0, 4000, 40)), index = new EditorSpatialIndex(map);
  const play = (keys: (tick: number) => Partial<SoldierPlaytestInput>) => {
    let s = createSoldierPlaytestState(0, -8, map), left = NaN, best = { height: 0, length: 0 };
    for (let tick = 0; tick < 600; tick++) {
      const next = stepSoldierPlaytest(s, { left: false, right: false, jump: false, crouch: false, jetpack: false, ...keys(tick) }, index);
      if (s.grounded && !next.grounded && tick > 20) left = s.x;
      if (!s.grounded && next.grounded && left) best = { ...best, length: Math.max(best.length, next.x - left) };
      best.height = Math.max(best.height, -7 - next.y);
      s = next;
    }
    return best;
  };
  const side = play(tick => ({ right: true, jump: tick >= 300 && tick < 310 }));
  const high = play(tick => ({ right: tick < 300 || tick >= 314, jump: tick >= 300 && tick < 314 }));
  return { height: high.height, length: Math.max(side.length, high.length) };
}

test('nobody leaves a sealed room, and every place in it is reached with jets', () => {
  const reach = reachIn(mapWith([...room(), ...block(500, 0, 900, 40)], 226));
  for (const [x, y] of [[-390, -10], [390, -10], [0, -390], [-390, -390], [390, -390]]) assert.ok(reach.has(x, y, 8), `${x} ${y}`);
  for (const [x, y] of [[600, -10], [0, -460], [-460, -10], [0, 60]]) assert.equal(reach.has(x, y, 8), false, `${x} ${y}`);
  assert.deepEqual(reach.way(600, -10), []);
});

test('a ledge within the highest jump is reached, one just above it only with jets', () => {
  const { height } = furthest();
  const on = (rise: number, jet: number) => reachIn(mapWith([...room(900), ...block(200, -rise, 400, 0)], jet)).has(300, -rise - 7, 6);
  assert.equal(on(height - 4, 0), true);
  // His round feet slide over an edge up to half his width higher
  assert.equal(on(height + 12, 0), false);
  assert.equal(on(height + 12, 60), true);
  // 60 units of fuel lift him higher, but not everywhere
  assert.equal(on(600, 60), false);
  assert.equal(on(600, 226), true);
});

test('a gap is crossed as far as a runner jumps and no further', () => {
  const { length } = furthest();
  const over = (gap: number) => reachIn(mapWith([...block(-300, 0, 60, 40), ...block(60, 200, 60 + gap, 240, 5), ...block(60 + gap, 0, 900, 40)])).has(100 + gap, -7, 6);
  assert.equal(over(length - 20), true, `${length}`);
  // Two side jumps one after the other make him faster than a runner, for at most 75 units more
  assert.equal(over(length + 90), false, `${length}`);
});

test('a hole lets him through when his body fits, on his feet or crouched', () => {
  const shaft = (width: number) => reachIn(mapWith([...block(-300, 0, 100, 40), ...block(100 + width, 0, 400, 40), ...block(-300, 200, 400, 240),
    ...block(-340, -400, -300, 240), ...block(400, -400, 440, 240)])).has(0, 190, 6);
  assert.equal(shaft(11), true);
  assert.equal(shaft(6), false);
  const passage = (height: number) => reachIn(mapWith([...room(), ...block(100, -400, 140, -height)])).has(250, -7, 6);
  assert.equal(passage(16), true);
  assert.equal(passage(11), true, 'crouched');
  assert.equal(passage(8), false);
});

test('walls count as in the game: by team, by flag, and not at all for bullets', () => {
  const behind = (polyType: number, who: { team?: SoldierTeam; carryingFlag?: boolean } = {}) =>
    reachIn(mapWith([...room(), ...block(150, -400, 170, 0, polyType)], 226), who).has(300, -7, 6);
  assert.deepEqual([behind(0), behind(1), behind(2), behind(3)], [false, true, false, true]);
  assert.deepEqual([behind(11), behind(11, { team: 2 }), behind(13), behind(13, { team: 2 })], [false, true, true, false]);
  assert.deepEqual([behind(21), behind(21, { carryingFlag: true }), behind(22), behind(22, { carryingFlag: true })], [true, false, false, true]);
});

test('deadly ground ends the way, ice and bouncy ground carry on', () => {
  const across = (polyType: number) => reachIn(mapWith([...block(-300, 0, 100, 40), ...block(100, 0, 600, 40, polyType), ...block(600, 0, 900, 40),
    ...block(-300, -400, 900, -30), ...block(-340, -400, -300, 40), ...block(900, -400, 940, 40)])).has(800, -7, 6);
  assert.deepEqual([across(0), across(4), across(18), across(5)], [true, true, true, false]);
});

test('colliders stop bullets and no soldier', () => {
  const map = mapWith(room());
  map.colliders = Array.from({ length: 12 }, (_, i) => ({ index: i, active: true, x: 100, y: -i * 30, radius: 60 }));
  assert.ok(reachIn(map).has(300, -7, 6));
});

test('the way to a place can be played with the keys it names', () => {
  const map = mapWith([...room(), ...block(100, -60, 180, 0), ...block(260, -130, 400, -110)], 40);
  const reach = reachIn(map), way = reach.way(330, -137, 6), index = new EditorSpatialIndex(map);
  assert.ok(way.length > 3);
  let soldier = createSoldierPlaytestState(way[0].x, way[0].y, map);
  for (const { keys, ticks } of way.slice(1)) for (let i = 0; i < ticks; i++) soldier = stepSoldierPlaytest(soldier, keys, index);
  assert.ok(Math.hypot(soldier.x - way.at(-1)!.x, soldier.y - way.at(-1)!.y) < 2, `${soldier.x} ${soldier.y} instead of ${way.at(-1)!.x} ${way.at(-1)!.y}`);
  assert.ok(Math.hypot(soldier.x - 330, soldier.y + 137) < 40);
});

test('the way to a flag is found with a fraction of the search, and a no is only said after all of it', () => {
  const flag = { x: 350, y: -10 }, step = block(-20, -60, 20, 0), start = { x: -350, y: -10 };
  const ground = new SoldierGround(mapWith([...room(), ...step], 0)), found = wayToFlag({ ground, team: 1, starts: [start], to: [flag] });
  const end = found.arrived!.at(-1)!;
  assert.ok(Math.hypot(end.x - flag.x, end.y - flag.y) < 24, `${end.x} ${end.y}`);
  assert.ok(found.ticks * 5 < exploreReach({ ground, team: 1, starts: [start] }).ticks);
  assert.ok(found.arrived!.filter((way) => way.keys.jump).length <= 6, 'he runs where he can run');

  const closed = new SoldierGround(mapWith([...room(), ...block(-20, -400, 20, 0)], 0)), none = wayToFlag({ ground: closed, team: 1, starts: [start], to: [flag] });
  assert.deepEqual([none.arrived, none.complete, none.has(-300, -10, 8)], [undefined, true, true]);
});

test('one point far off the map does not move the search away from it', () => {
  const spawns = [spawn(-350, -10, 1), spawn(-300, -10, 5), spawn(300, -10, 6)];
  for (const far of [spawn(1e6, 0, 7), spawn(0, -1e6, 7)]) {
    const [alpha] = reachOfTeams(new SoldierGround(mapWith(room(), 226, [...spawns, far])));
    assert.deepEqual(alpha.missedFlags, [], `${far.x} ${far.y}`);
  }
});

test('the teams of a map: who gets where, and which flags are out of reach', () => {
  const spawns = [spawn(-350, -10, 1), spawn(350, -10, 2), spawn(-300, -10, 5), spawn(300, -200, 6)];
  const open = reachOfTeams(new SoldierGround(mapWith(room(), 226, spawns)));
  assert.deepEqual(open.map(t => [t.team, t.everybody, t.missedFlags]), [[1, false, []], [2, false, []]]);
  assert.ok(open[1].reach.joined, 'Bravo came to the start of Alpha, so the rest was known');
  const way = open[1].reach.way(-390, -390, 8);
  assert.deepEqual([way[0].x, way[0].y], [350, -10], 'his way begins at his own start');
  assert.ok(way.some(step => Math.abs(step.x + 350) < 40 && step.grounded) && Math.hypot(way.at(-1)!.x + 390, way.at(-1)!.y + 390) < 20);

  // A ledge only jets get up to, and a one-way drop: Bravo starts on the ledge
  const ledge = [...room(), ...block(200, -200, 400, 0)], onLedge = [spawn(-350, -10, 1), spawn(350, -210, 2), spawn(-300, -10, 5), spawn(300, -210, 6)];
  const split = reachOfTeams(new SoldierGround(mapWith(ledge, 0, onLedge)));
  assert.deepEqual(split.map(t => t.missedFlags), [[6], []]);

  // The door of Alpha: the answer for one team says nothing about the other
  const door = reachOfTeams(new SoldierGround(mapWith([...room(), ...block(0, -400, 20, 0, 11)], 226, spawns)));
  assert.deepEqual(door.map(t => t.missedFlags), [[6], []]);

  const general = reachOfTeams(new SoldierGround(mapWith(room(), 226, [spawn(0, -10, 0)])));
  assert.deepEqual(general.map(t => [t.everybody, t.missedFlags]), [[true, []]]);
  assert.deepEqual(reachOfTeams(new SoldierGround(mapWith(room(), 226, []))), []);
});

test('a map with a point far away or a broken number gives an answer at once', () => {
  const map = mapWith([...room(), ...block(1e7, 0, 1e7 + 40, 40)], 226);
  map.polygons.push({ ...map.polygons[0], vertices: map.polygons[0].vertices.map(v => ({ ...v, x: NaN })) as PmsPolygon['vertices'] });
  assert.ok(reachIn(map).has(300, -7, 6));
});
