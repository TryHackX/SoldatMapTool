import assert from 'node:assert/strict';
import test from 'node:test';
import { mapMove, type MapMove } from '../src/shared/mapMove';

type Spot = { x: number; y: number };
type Triangle = { vertices: Spot[] };
const triangle = (...corners: Array<[number, number]>): Triangle => ({ vertices: corners.map(([x, y]) => ({ x, y })) });
/** A box of two triangles */
const box = (x: number, y: number, w: number, h: number) => [triangle([x, y], [x + w, y], [x + w, y + h]), triangle([x, y], [x + w, y + h], [x, y + h])];
const placed = (polygons: Triangle[], to: (p: Spot) => Spot) => polygons.map(({ vertices }) => ({ vertices: vertices.map(to) }));
const at = (move?: MapMove) => move && [move.dx, move.dy];

const map = [...box(0, 0, 350, 100), ...box(400, 50, 220, 250), ...box(700, -80, 60, 490), triangle([10, 600], [900, 640], [420, 900]), ...box(-300, 500, 80, 33)];

test('a copy saved somewhere else is found, whatever the order of its triangles and corners', () => {
  const copy = placed(map, (p) => ({ x: p.x + 1404, y: p.y - 211 })).reverse().map(({ vertices: [a, b, c] }) => ({ vertices: [c, a, b] }));
  assert.deepEqual(mapMove(map, copy), { dx: 1404, dy: -211, share: 1 });
  assert.deepEqual(mapMove(copy, map), { dx: -1404, dy: 211, share: 1 });
  const still = mapMove(map, map);
  assert.deepEqual(still, { dx: 0, dy: 0, share: 1 });
  assert.ok(!Object.is(still?.dx, -0) && !Object.is(mapMove(map, placed(map, (p) => ({ x: -p.x, y: p.y })), true)?.dx, -0), 'no "-0 px" in a list');
});

test('a room added or removed does not hide the move', () => {
  const copy = placed(map, (p) => ({ x: p.x - 80, y: p.y + 40 }));
  const grown = [...box(2000, 0, 111, 222), ...copy, ...box(-2000, 0, 90, 44)], shrunk = copy.slice(4);
  assert.deepEqual(mapMove(map, grown), { dx: -80, dy: 40, share: 1 });
  assert.deepEqual(mapMove(map, shrunk), { dx: -80, dy: 40, share: 1 });
  assert.deepEqual(mapMove(shrunk, map), { dx: 80, dy: -40, share: 1 });
  // Half of the smaller map was drawn anew
  const redrawn = [...copy.slice(0, 5), ...box(900, 900, 41, 77), ...box(1200, 300, 501, 20)];
  assert.deepEqual(at(mapMove(map, redrawn)), [-80, 40]);
  assert.ok(Math.abs(mapMove(map, redrawn)!.share - 5 / 9) < 1e-9);
});

test('a mirrored copy has its places at dx - x', () => {
  const copy = placed(map, (p) => ({ x: 1700 - p.x, y: p.y + 12.5 }));
  assert.deepEqual(mapMove(map, copy, true), { dx: 1700, dy: 12.5, share: 1 });
  assert.deepEqual(mapMove(copy, map, true), { dx: 1700, dy: -12.5, share: 1 });
  assert.equal(mapMove(map, copy), undefined, 'not mirrored, it shares no shape');
});

test('a wall of equal tiles does not pull the move by a tile', () => {
  const wall = Array.from({ length: 30 }, (_, i) => box(i * 32, 1000, 32, 32)).flat();
  // The copy goes on for ten tiles to the right: a move by one to ten tiles lays the whole old wall on the new one too
  const longer = Array.from({ length: 40 }, (_, i) => box(i * 32, 1000, 32, 32)).flat();
  assert.deepEqual(at(mapMove([...map, ...wall], placed([...longer, ...map], (p) => ({ x: p.x + 7, y: p.y })))), [7, 0]);
  // With nothing but tiles every one of them is as good: the shortest one is taken
  assert.deepEqual(at(mapMove(wall, longer)), [0, 0]);
  // Twelve equal boxes on one spot of the right map are one place for the box of the left map
  const stack = Array.from({ length: 12 }, () => box(550, 50, 20, 20)).flat();
  assert.deepEqual(at(mapMove([...map, ...box(50, 50, 20, 20)], [...map, ...stack])), [0, 0]);
});

test('a wall of very many tiles is found from the rare shapes, and quickly', () => {
  const tiles = (n: number) => Array.from({ length: n }, (_, i) => triangle([i % 100 * 10, Math.floor(i / 100) * 10], [i % 100 * 10 + 10, Math.floor(i / 100) * 10], [i % 100 * 10, Math.floor(i / 100) * 10 + 10]));
  const wall = tiles(2400), rare = Array.from({ length: 900 }, (_, i) => triangle([0, i * 3], [40 + i, i * 3], [7, i * 3 + 50 + i % 13]));
  const started = performance.now();
  assert.deepEqual(at(mapMove([...wall, ...rare], placed([...rare, ...wall], (p) => ({ x: p.x + 90, y: p.y - 5 })))), [90, -5]);
  assert.ok(performance.now() - started < 1500);
});

test('corners on half pixels keep their shape in every copy, also with the rounding of a saved file', () => {
  // Seen from the middle of the triangle these corners lie on halves, thirds and quarters of a pixel
  const fine = [triangle([0, 0], [31.5, 0], [0, 21]), triangle([100, 0], [116.5, 4.5], [103, 33]), triangle([200, 7.25], [260.75, 8], [214, 90.5]), ...map];
  for (const [dx, dy] of [[0, 0], [4096, -4096], [-7000.5, 312.25], [.25, .5]] as const) {
    const copy = placed(fine, (p) => ({ x: Math.fround(p.x + dx), y: Math.fround(p.y + dy) }));
    assert.equal(mapMove(fine, copy)?.share, 1, `${dx},${dy}`);
    assert.equal(mapMove(fine, placed(copy, (p) => ({ x: Math.fround(-p.x), y: p.y })), true)?.share, 1, `mirrored ${dx},${dy}`);
    assert.equal(mapMove(placed(copy, (p) => ({ x: Math.fround(-p.x), y: p.y })), fine, true)?.share, 1, `mirrored back ${dx},${dy}`);
  }
});

test('the move is known to a tenth of a pixel, also when the corners were rounded', () => {
  assert.deepEqual(at(mapMove(map, placed(map, (p) => ({ x: p.x + .5, y: p.y - .75 })))), [.5, -.7]);
  assert.deepEqual(at(mapMove(map, placed(map, (p) => ({ x: p.x - 14.4, y: p.y + 1 })))), [-14.4, 1]);
  // Whole pixels, half of the shapes a little off: the others still tell the place
  const rounded = placed(map, (p) => ({ x: Math.round(p.x * 1.0004) + 30, y: Math.round(p.y) }));
  const found = mapMove(map, rounded)!;
  assert.ok(Math.abs(found.dx - 30) <= 1 && found.dy === 0, JSON.stringify(found));
});

test('maps with too little in common have no move', () => {
  const other = [...box(0, 0, 351, 180), ...box(90, 90, 33, 444), ...box(800, 20, 70, 71), ...box(-90, 10, 12, 99)];
  assert.equal(mapMove(map, other), undefined);
  // One equal triangle is not enough, nor two among many
  assert.equal(mapMove(map, [map[0]]), undefined);
  assert.equal(mapMove(map, [...other, ...placed(map.slice(0, 2), (p) => ({ x: p.x + 60, y: p.y }))]), undefined);
  // The same map in another size shares no shape
  assert.equal(mapMove(map, placed(map, (p) => ({ x: p.x * 1.5, y: p.y * 1.5 }))), undefined);
  assert.equal(mapMove([], map), undefined);
  assert.equal(mapMove(map, []), undefined);
});

test('broken and tiny triangles are passed over', () => {
  const broken = [triangle([NaN, 0], [1, 1], [2, 2]), triangle([Infinity, 0], [1, 1], [2, 2]), triangle([5, 5], [5.1, 5], [5, 5.1])];
  assert.deepEqual(mapMove([...broken, ...map], [...placed(map, (p) => ({ x: p.x + 3, y: p.y })), ...broken])?.dx, 3);
  assert.equal(mapMove(broken, broken), undefined);
});
