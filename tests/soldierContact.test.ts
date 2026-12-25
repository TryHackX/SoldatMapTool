import test from 'node:test';
import assert from 'node:assert/strict';
import { createPolygonFromPoints } from '../src/shared/pmsCompiler';
import { ContactGround, Walker } from '../src/shared/soldierContact';

type Corner = [number, number];
const ground = (...triangles: [Corner, Corner, Corner][]) => new ContactGround(triangles.map((points) =>
  createPolygonFromPoints(points.map(([x, y]) => ({ x, y })) as Parameters<typeof createPolygonFromPoints>[0], { polyType: 0 })));
/** Sets a soldier down, lets him run and answers his speeds, places and how often his feet touched the ground. */
function run(on: ContactGround, x: number, y: number, ticks: number) {
  const soldier = new Walker(on, x, y), speeds: number[] = [];
  let touched = 0;
  for (let i = 0; i < ticks; i++) {
    const { x, y } = soldier;
    soldier.tick({ move: 1 });
    speeds.push(Math.hypot(soldier.x - x, soldier.y - y));
    if (soldier.grounded) touched++;
  }
  return { soldier, speeds, share: touched / ticks };
}

test('on one large polygon a soldier runs as recorded players do', () => {
  const { speeds, share } = run(ground([[-5000, 0], [5000, 0], [0, 4000]]), 0, -2.5, 600);
  assert.ok(Math.abs(speeds.at(-1)! - 2.97) < 0.1, `top speed ${speeds.at(-1)}`);
  assert.ok(Math.abs(share - 0.7) < 0.05, `feet on the ground in ${share} of the ticks`);
  const up = run(ground([[-5000, 5000], [5000, -5000], [5000, 5000]]), 0, -3, 600);
  assert.ok(up.speeds.at(-1)! > 1 && up.speeds.at(-1)! < 1.6, `uphill ${up.speeds.at(-1)}`);
});

test('a slope over a thin wedge stops him again and again, the same slope over a deep triangle does not', () => {
  // Nearly level ground that begins to rise at 0. A corner close under the slope makes the triangle there a wedge.
  const level: [Corner, Corner, Corner] = [[-600, 52], [0, 0], [5, 400]];
  const wedge = ground(level, [[0, 0], [84, -44], [90, -18]], [[0, 0], [90, -18], [5, 400]]), deep = ground(level, [[0, 0], [84, -44], [5, 400]]);
  const stops = (on: ContactGround) => Array.from({ length: 24 }, (_, i) => {
    const soldier = new Walker(on, -300 + i, 23);
    let slowest = Infinity;
    for (let t = 0; t < 400 && soldier.x < 70; t++) {
      const x = soldier.x;
      soldier.tick({ move: 1 });
      if (x > -10) slowest = Math.min(slowest, soldier.x - x);
    }
    return slowest < 0.3;
  }).filter(Boolean).length;
  assert.ok(stops(wedge) >= 12, `${stops(wedge)} of 24 runs stop on the wedge`);
  assert.ok(stops(deep) <= 2, `${stops(deep)} of 24 runs stop on the deep triangle`);
});

test('a standing soldier stays where he is, and bullets-only polygons do not carry him', () => {
  const on = ground([[-100, 0], [100, 10], [0, 200]]), soldier = new Walker(on, 0, 0);
  for (let i = 0; i < 60; i++) soldier.tick({ move: 0 });
  const { x, y } = soldier;
  for (let i = 0; i < 120; i++) soldier.tick({ move: 0 });
  assert.ok(Math.hypot(soldier.x - x, soldier.y - y) < 0.2);
  const through = new Walker(new ContactGround([createPolygonFromPoints([{ x: -100, y: 0 }, { x: 100, y: 0 }, { x: 0, y: 200 }], { polyType: 1 })]), 0, -5);
  for (let i = 0; i < 60; i++) through.tick({ move: 0 });
  assert.ok(through.y > 20);
});
