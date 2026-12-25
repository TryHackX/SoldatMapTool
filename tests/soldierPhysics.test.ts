import assert from 'node:assert/strict';
import test from 'node:test';
import { EditorSpatialIndex } from '../src/client/editor/spatialIndex';
import { createSoldierPlaytestState, stepSoldierPlaytest, type SoldierPlaytestInput, type SoldierPlaytestState } from '../src/client/editor/soldierPlaytest';
import { createEmptyMap } from '../src/shared/emptyMap';
import { createPolygonFromPoints } from '../src/shared/pmsCompiler';

// Medians of 754 level jumps, 52 starts from standing and 55 runs up a slope of 45 degrees, all from recorded play on a server.
const RECORDED = {
  high: { height: 82, ticks: 109 }, side: { height: 15, ticks: 48 },
  runFromStanding: [[8, 2.5], [24, 20.9], [48, 69.3]], topSpeed: 2.97, uphill: 1.5,
};
const near = (value: number, expected: number, tolerance: number, what: string) =>
  assert.ok(Math.abs(value - expected) <= tolerance, `${what}: ${value.toFixed(2)}, recorded ${expected}`);

/** A soldier at rest on endless ground that rises to the right by `slope`. */
function standing(slope = 0, tank = 0) {
  const map = createEmptyMap();
  map.startJetGame = tank;
  map.polygons = [createPolygonFromPoints([{ x: -3000, y: 3000 * slope }, { x: 3000, y: -3000 * slope }, { x: 0, y: 6000 }])];
  const index = new EditorSpatialIndex(map);
  const step = (s: SoldierPlaytestState, keys: Partial<SoldierPlaytestInput>) =>
    stepSoldierPlaytest(s, { left: false, right: false, jump: false, crouch: false, jetpack: false, ...keys }, index);
  let soldier = createSoldierPlaytestState(0, -12, map);
  for (let i = 0; i < 40; i++) soldier = step(soldier, {});
  assert.ok(soldier.grounded);
  const play = (ticks: number, keys: (tick: number) => Partial<SoldierPlaytestInput>, from = soldier) => {
    const path = [from];
    for (let tick = 0; tick < ticks; tick++) path.push(step(path.at(-1)!, keys(tick)));
    return path;
  };
  return { soldier, play };
}

/** Height and the ticks from leaving the ground to landing. */
function jump(path: SoldierPlaytestState[]) {
  const left = path.findIndex((s, i) => i > 0 && !s.grounded);
  const landed = path.findIndex((s, i) => i > left && s.grounded);
  return { height: path[0].y - Math.min(...path.map(s => s.y)), ticks: landed - left + 1 };
}

test('the two jumps are as high and as long as in the game', () => {
  const { play } = standing();
  const high = jump(play(170, tick => ({ jump: tick < 20 })));
  near(high.height, RECORDED.high.height, 4, 'height of the high jump');
  near(high.ticks, RECORDED.high.ticks, 4, 'ticks of the high jump');
  const side = jump(play(100, tick => ({ jump: tick < 12, right: true })));
  near(side.height, RECORDED.side.height, 3, 'height of the side jump');
  near(side.ticks, RECORDED.side.ticks, 4, 'ticks of the side jump');
});

test('letting go of the jump key before the push means no jump', () => {
  const { soldier, play } = standing();
  assert.ok(play(60, tick => ({ jump: tick < 6 })).every(s => Math.abs(s.y - soldier.y) < 0.5));
});

test('a runner speeds up, climbs a slope and stops as recorded', () => {
  const { soldier, play } = standing();
  const run = play(160, () => ({ right: true }));
  for (const [ticks, way] of RECORDED.runFromStanding) near(run[ticks].x - soldier.x, way, 2, `way after ${ticks} ticks`);
  near(run[160].x - run[159].x, RECORDED.topSpeed, 0.05, 'top speed');
  assert.ok(Math.abs(play(2, () => ({}), run[160]).at(-1)!.vx) < 0.01, 'stands at once without a key');

  const uphill = standing(1).play(200, () => ({ right: true }));
  near(Math.hypot(uphill[200].x - uphill[180].x, uphill[200].y - uphill[180].y) / 20, RECORDED.uphill, 0.2, 'speed on 45 degrees');
});

test('the jets lift slowly, never faster than the drag allows, and only as high as the tank lasts', () => {
  const { soldier, play } = standing(0, 119);
  const flight = play(420, () => ({ jetpack: true }));
  near(soldier.y - Math.min(...flight.map(s => s.y)), 248, 5, 'height with the smallest usual tank');
  assert.ok(flight.every(s => s.vy > -4));
  assert.ok(flight.at(-1)!.jetFuel < 1);
  const rested = play(30, () => ({}), { ...soldier, jetFuel: 0 });
  assert.equal(rested.at(-1)!.jetFuel, 30);
  const sideways = standing(0, 1000).play(400, tick => ({ jetpack: true, right: tick > 5 }));
  assert.ok(Math.max(...sideways.map(s => s.vx)) < 3.01);
});
