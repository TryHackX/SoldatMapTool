import assert from 'node:assert/strict';
import test from 'node:test';
import { findOutline, outlineFollower, terrainOutline } from '../src/client/renderer/terrainOutline';
import { makeQuadPolys } from '../src/shared/emptyMap';
import { createPolygonFromPoints } from '../src/shared/pmsCompiler';
import type { PmsPolygon } from '../src/shared/pmsParser';

type Point = [number, number];
const triangle = (a: Point, b: Point, c: Point, polyType = 0): PmsPolygon =>
  createPolygonFromPoints([a, b, c].map(([x, y]) => ({ x, y })) as Parameters<typeof createPolygonFromPoints>[0],
    { polyType, bounciness: 1, color: { r: 0, g: 0, b: 0, a: 255 } });
const cut = (lines: number[]) => Array.from({ length: lines.length / 4 }, (_, i) => lines.slice(i * 4, i * 4 + 4));
const pieces = (polygons: PmsPolygon[]) => [...findOutline(polygons).values()].flatMap(cut);

/** The outline runs along these closed lines and nowhere else; a place may lie `by` from the next one */
const isOutline = (polygons: PmsPolygon[], loops: Point[][], by = 0.03) => {
  const drawn = pieces(polygons), wanted = loops.flatMap((loop) => loop.map((p, i) => [...p, ...loop[(i + 1) % loop.length]]));
  const covers = (lines: number[][], others: number[][], what: string) => {
    for (const [x0, y0, x1, y1] of lines) {
      const steps = Math.ceil(Math.hypot(x1 - x0, y1 - y0) * 2);
      for (let i = 0; i <= steps; i++) {
        const x = x0 + (x1 - x0) * i / steps, y = y0 + (y1 - y0) * i / steps;
        const next = Math.min(...others.map(([ax, ay, bx, by]) => {
          const dx = bx - ax, dy = by - ay, t = Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
          return Math.hypot(x - ax - dx * t, y - ay - dy * t);
        }));
        assert.ok(next <= by, `${what} at ${x.toFixed(2)}, ${y.toFixed(2)}`);
      }
    }
  };
  covers(drawn, wanted, 'a line that does not belong there');
  covers(wanted, drawn, 'a gap in the outline');
};
const box = (left: number, top: number, right: number, bottom: number): Point[] => [[left, top], [right, top], [right, bottom], [left, bottom]];

test('triangles that share a whole side, a part of it or overlap have one outline and nothing inside', () => {
  isOutline(makeQuadPolys(0, 0, 100, 100), [box(0, 0, 100, 100)]);
  // Deadly terrain overlaps a plain square and stands out above and below it
  isOutline([...makeQuadPolys(0, 0, 50, 100), ...makeQuadPolys(40, -10, 100, 110, { polyType: 5 })],
    [[[0, 0], [40, 0], [40, -10], [100, -10], [100, 110], [40, 110], [40, 100], [0, 100]]]);
  // The long side of one triangle meets two short ones
  isOutline([triangle([0, 0], [100, 0], [50, 80]), triangle([0, 0], [40, 0], [20, -30]), triangle([40, 0], [100, 0], [70, -40])],
    [[[0, 0], [20, -30], [40, 0], [70, -40], [100, 0], [50, 80]]]);
  // A fan around one point, as on ctf_mayanmagma
  const rim: Point[] = [[0, 0], [30, -20], [60, -25], [90, -10], [120, 5]];
  const fan = rim.slice(1).map((p, i) => triangle(rim[i], p, [60, 90]));
  isOutline(fan, [[...rim, [60, 90]]]);
  // The corners of a triangle may follow each other in either direction, also in one map
  isOutline(fan.map((p, i): PmsPolygon => i % 2 ? p : { ...p, vertices: [p.vertices[0], p.vertices[2], p.vertices[1]] }), [[...rim, [60, 90]]]);
});

test('sharp corners and tiny holes leave no dots inside the terrain', () => {
  // The diagonal of a long strip: near its ends the other triangle is thinner than any rounding
  isOutline(makeQuadPolys(0, 0, 400, 20), [box(0, 0, 400, 20)]);
  // Forty narrow triangles around one point inside the terrain
  const rim = Array.from({ length: 40 }, (_, i): Point => [Math.cos(i * Math.PI / 20) * 200, Math.sin(i * Math.PI / 20) * 200]);
  isOutline(rim.map((p, i) => triangle(p, rim[(i + 1) % 40], [3, 2])), [rim]);
  // Six triangles around a hole: a tiny one is a dot, a larger one belongs to the outline
  const [p, q, r]: Point[] = [[-100, -60], [100, -60], [0, 120]];
  for (const size of [1.5, 15]) {
    const hole: Point[] = [[0, 0], [size, 0], [size / 2, size * 0.87]], [a, b, c] = hole;
    isOutline([triangle(p, q, b), triangle(p, b, a), triangle(q, r, c), triangle(q, c, b), triangle(r, p, a), triangle(r, a, c)],
      size > 4 ? [[p, q, r], hole] : [[p, q, r]]);
  }
});

test('short real edges stay in the outline', () => {
  isOutline([triangle([0, 0], [0.6, 0], [0.3, 40])], [[[0, 0], [0.6, 0], [0.3, 40]]]);
  // The bit of the floor beside a block that stands on it
  isOutline([...makeQuadPolys(0, 0, 100, 20), ...makeQuadPolys(0.7, -30, 100, 0)], [[[0, 0], [0.7, 0], [0.7, -30], [100, -30], [100, 20], [0, 20]]]);
  // The blunt end of a notch, one pixel wide
  isOutline([...makeQuadPolys(-60, 0, 60, 40), triangle([-60, 0], [-0.5, 0], [-60, -59.5]), triangle([0.5, 0], [60, 0], [60, -59.5])],
    [[[-60, -59.5], [-0.5, 0], [0.5, 0], [60, -59.5], [60, 40], [-60, 40]]]);
  // A blunt tip almost touches the middle of a long side: the side stays whole
  isOutline([...makeQuadPolys(0, 0, 200, 50), triangle([0, -20], [200, -20], [100, -0.1])], [box(0, 0, 200, 50), [[0, -20], [200, -20], [100, -0.1]]]);
});

test('a covered part is cut out of a side, and a tunnel keeps its inner walls', () => {
  // A narrow block stands on the middle of a wide one
  isOutline([...makeQuadPolys(0, 0, 100, 20), ...makeQuadPolys(40, -30, 60, 0)],
    [[[0, 0], [40, 0], [40, -30], [60, -30], [60, 0], [100, 0], [100, 20], [0, 20]]]);
  // Four walls around a room; one lets the soldier with the flag through, but stops the others
  isOutline([...makeQuadPolys(-100, -100, 100, -50), ...makeQuadPolys(-100, 50, 100, 100),
    ...makeQuadPolys(-100, -50, -50, 50), ...makeQuadPolys(50, -50, 100, 50, { polyType: 21 })], [box(-100, -100, 100, 100), box(-50, -50, 50, 50)]);
  // One side carries three blocks that overlap and come in no order
  isOutline([...makeQuadPolys(0, 0, 100, 20), ...makeQuadPolys(60, -10, 90, 0), ...makeQuadPolys(10, -10, 70, 0), ...makeQuadPolys(20, -10, 30, 0)],
    [[[0, 0], [10, 0], [10, -10], [90, -10], [90, 0], [100, 0], [100, 20], [0, 20]]]);
});

test('a crack between two triangles is closed, but an opening and a sharp corner are not', () => {
  const floor = makeQuadPolys(0, 0, 200, 50);
  // One pixel apart: one piece of terrain. The ends of the crack stay open, so a pixel of each short side is missing.
  isOutline([...floor, ...makeQuadPolys(0, -51, 200, -1)], [box(0, -51, 200, 50)], 0.51);
  // Three pixels apart: two pieces, with both their sides
  isOutline([...floor, ...makeQuadPolys(0, -53, 200, -3)], [box(0, 0, 200, 50), box(0, -53, 200, -3)]);
  // The vertex of a neighbour lies one pixel off the side it should lie on, as in many maps drawn by hand
  isOutline([triangle([0, 0], [100, 0], [50, 80]), triangle([0, 0], [50, -1], [25, -30]), triangle([50, -1], [100, 0], [75, -30])],
    [[[0, 0], [25, -30], [50, -1], [75, -30], [100, 0], [50, 80]]]);
  // Two walls meet at 30 degrees: both are drawn up to their common corner
  isOutline([triangle([0, 0], [100, 0], [100, 40]), triangle([0, 0], [100, -57.735], [0, -60])],
    [[[0, 0], [100, 0], [100, 40]], [[0, 0], [100, -57.735], [0, -60]]]);
});

test('only terrain that stops a soldier has an outline', () => {
  for (const polyType of [1, 3, 10, 12, 14, 16, 23, 24, 25]) assert.deepEqual(pieces(makeQuadPolys(0, 0, 10, 10, { polyType })), []);
  for (const polyType of [0, 2, 4, 5, 9, 13, 18, 21, 22]) isOutline(makeQuadPolys(0, 0, 10, 10, { polyType }), [box(0, 0, 10, 10)]);
  // A background face in front of a wall hides nothing of it
  isOutline([...makeQuadPolys(0, 0, 10, 10), ...makeQuadPolys(5, -5, 20, 20, { polyType: 24 })], [box(0, 0, 10, 10)]);
  assert.deepEqual(pieces([]), []);
});

test('every piece belongs to the type of its polygon, and normal terrain comes first', () => {
  // A deadly block and an icy one stand on the floor, and the map lists the floor last
  const [deadly, ice, floor] = [makeQuadPolys(10, -10, 20, 0, { polyType: 5 }), makeQuadPolys(20, -10, 30, 0, { polyType: 4 }), makeQuadPolys(0, 0, 100, 20)];
  const outline = findOutline([...deadly, ...ice, ...floor]);
  assert.deepEqual([...outline.keys()], [0, 4, 5]);
  const lines = (type: number) => cut(outline.get(type)!).filter(([x0, y0, x1, y1]) => Math.hypot(x1 - x0, y1 - y0) > 1)
    .map(([x0, y0, x1, y1]) => [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)].map(Math.round).join(' ')).sort();
  assert.deepEqual(lines(0), ['0 0 0 20', '0 0 10 0', '0 20 100 20', '100 0 100 20', '30 0 100 0']);
  assert.deepEqual(lines(5), ['10 -10 10 0', '10 -10 20 -10']);
  assert.deepEqual(lines(4), ['20 -10 30 -10', '30 -10 30 0']);
  // Two polygons on the same place both have their whole outline, so the drawing can put the special one on top
  const twice = findOutline([...makeQuadPolys(0, 0, 10, 10, { polyType: 5 }), ...makeQuadPolys(0, 0, 10, 10)]);
  assert.deepEqual([...twice].map(([type, all]) => [type, all.length]), [[0, 16], [5, 16]]);
});

test('triangles without a body have no outline and hide nothing', () => {
  const flat = [triangle([0, 0], [100, 0], [50, 0]), triangle([10, 10], [10, 10], [10, 10]), triangle([0, 0], [50, 0.004], [100, 0])];
  assert.deepEqual(pieces(flat), []);
  // A damaged file may hold places that are no numbers
  for (const x of [NaN, Infinity]) {
    const broken = triangle([0, 0], [10, 0], [0, 10]);
    broken.vertices[1].x = x;
    assert.deepEqual(pieces([broken]), []);
  }
  isOutline([...makeQuadPolys(0, 0, 100, 100), ...flat], [box(0, 0, 100, 100)]);
  // Hundreds of them on one spot, as in ctf_boosacrifice, do not slow the rest down
  const many = [...makeQuadPolys(0, 0, 100, 100), ...Array.from({ length: 4000 }, () => triangle([5, 5], [5, 5], [5, 5.001]))];
  const started = performance.now();
  isOutline(many, [box(0, 0, 100, 100)]);
  assert.ok(performance.now() - started < 1000);
});

test('the same polygons are worked out once; the editor hands over a new list after every change', () => {
  const polygons = makeQuadPolys(0, 0, 10, 10) as PmsPolygon[];
  assert.equal(terrainOutline(polygons), terrainOutline(polygons));
  assert.notEqual(terrainOutline([...polygons]), terrainOutline(polygons));
  assert.equal(terrainOutline([...polygons, ...makeQuadPolys(20, 0, 30, 10)]).get(0)?.length, 32);
});

test('while a drag changes the terrain in every frame a slow outline is renewed now and then, a fast one always', () => {
  const step = (x: number) => [triangle([x, 0], [x + 100, 0], [x, 100])];
  for (const [cost, expected] of [[100, 2], [0, 70]] as const) {
    // A frame every 16 ms; the second question for the time comes after the outline and tells how long it took
    let frame = 0, asked = 0;
    const follow = outlineFollower(() => frame * 16 + (asked++ ? cost : 0));
    const shown = new Set<readonly PmsPolygon[]>();
    let last = step(0), answer = { polygons: last as readonly PmsPolygon[], wait: 0 };
    for (; frame < 70; frame++) {
      asked = 0;
      answer = follow(last = step(frame));
      shown.add(answer.polygons);
    }
    assert.equal(shown.size, expected, `${cost} ms`);
    if (cost) {
      assert.ok(answer.wait > 0 && answer.wait <= 1000 && answer.polygons !== last);
      frame += Math.ceil(answer.wait / 16);
      asked = 0;
      assert.equal(follow(last).polygons, last, 'the last state is shown after the wait');
    }
    asked = 0;
    assert.deepEqual(follow(last), { polygons: last, wait: 0 });
  }
});
