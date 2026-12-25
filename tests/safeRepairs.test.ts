import { settle } from './dom';
import test from 'node:test';
import assert from 'node:assert/strict';
import { safeRepairs } from '../src/client/editor/safeRepairs';
import { compileMapSectors, hasInwardNormals } from '../src/shared/pmsCompiler';
import type { PmsPolygon } from '../src/shared/pmsParser';
import { smoothEdges } from '../src/shared/smoothEdges';
import { mapOf, openEditor, picture, triangle } from './openEditor';

const ground = [triangle([0, 0], [400, 0], [0, 400]), triangle([400, 0], [400, 400], [0, 400])];
const inside = () => triangle([50, 50], [150, 50], [50, 150]);
const seeThrough = (p: PmsPolygon): PmsPolygon => ({ ...p, vertices: p.vertices.map(v => ({ ...v, color: { ...v.color, a: 120 } })) as PmsPolygon['vertices'] });
const outward = (p: PmsPolygon): PmsPolygon => ({ ...p, normals: p.normals.map(n => ({ ...n, x: -n.x, y: -n.y })) as PmsPolygon['normals'] });
const line = () => triangle([200, 50], [250, 50], [225, 50]);
const never = () => false;

test('empty and double polygons under the ground go, the copy on top stays', () => {
  const between = triangle([60, 60], [120, 60], [60, 120]);
  const below = inside(), above = inside();
  const found = safeRepairs(mapOf({ polygons: [...ground, below, between, above, line()] }), never);
  assert.deepEqual([found.normals, found.empty, found.copies, found.scenery], [0, 1, 1, 0]);
  assert.deepEqual(found.map.polygons, [...ground, between, above]);
  assert.equal(found.map.polygons.at(-1), above, 'what lay between the two copies stays hidden');
});

test('nothing goes that would be missed in the picture', () => {
  const inAir = () => triangle([1000, 0], [1100, 0], [1000, 100]);
  const map = mapOf({ polygons: [...ground, inAir(), inAir(), seeThrough(inside()), seeThrough(inside()), triangle([700, 0], [701, 0], [700, 1]), triangle([600, 0], [650, 0], [625, 0])] });
  const found = safeRepairs(map, never);
  assert.equal(found.map, map, 'the soft edges in the air, the denser colour and the dot would be gone');
  // Under a texture with holes even the ground hides nothing
  const covered = mapOf({ polygons: [...ground, inside(), inside()] });
  assert.equal(safeRepairs(covered, never, true).copies, 1);
  assert.equal(safeRepairs(covered, never, false).map, covered);
});

test('a line that a triangle without area covers does not come out', () => {
  // The middle of the slanted side lies in a sliver that is thinner than any dot
  const wall = triangle([0, 0], [100, 0], [0, 100]);
  for (const reach of [0.004, -0.004]) {
    const map = mapOf({ polygons: [wall, triangle([20, 80], [80, 20], [50 + reach, 50 + reach])] });
    const places = (m: typeof map) => smoothEdges(m, true).map(e => [e.a.x, e.a.y, e.b.x, e.b.y].join()).sort();
    assert.deepEqual(places(safeRepairs(map, never).map), places(map));
  }
});

test('wrong collision edges are repaired first, one-way walls stay, only unused entries of missing pictures go', () => {
  const { vertices, ...rest } = inside();
  const oneWay: PmsPolygon = { ...rest, vertices, normals: [rest.normals[0], rest.normals[0], rest.normals[0]] };
  const map = {
    ...mapOf({ polygons: [...ground, outward(inside()), inside(), oneWay], props: [picture(10, 10, 20, 20, { style: 3 })] }),
    scenery: ['gone.bmp', 'rock.bmp', 'lost.bmp'].map((filename, i) => ({ index: i + 1, filename, date: 0, usedCount: 0 })),
  };
  const found = safeRepairs(map, file => file !== 'rock.bmp');
  assert.deepEqual([found.normals, found.empty, found.copies, found.scenery], [1, 0, 1, 1]);
  assert.ok(hasInwardNormals(found.map.polygons[2]));
  assert.equal(found.map.polygons[3], oneWay);
  assert.deepEqual(found.map.scenery.map(s => s.filename), ['rock.bmp', 'lost.bmp']);
  assert.equal(found.map.props[0].style, 2, 'the placed scenery still shows its own picture');
  assert.equal(safeRepairs(found.map, file => file !== 'rock.bmp').map, found.map, 'a second time finds nothing');
});

test('an empty polygon that is the outermost one stays, because the sky is fitted to it', () => {
  const dot = (x: number) => triangle([x, 0], [x, 0], [x, 0]);
  const map = mapOf({ polygons: [...ground, dot(200), dot(5000)] });
  const found = safeRepairs(map, never);
  assert.equal(found.empty, 1);
  assert.equal(compileMapSectors(found.map.polygons).sectorsDivision, compileMapSectors(map.polygons).sectorsDivision);
});

test('a placed scenery with a wrong picture number stops only the repair of the scenery list', () => {
  const map = {
    ...mapOf({ polygons: [...ground, line()], props: [picture(10, 10, 20, 20, { style: 7 })] }),
    scenery: [{ index: 1, filename: 'gone.bmp', date: 0, usedCount: 0 }],
  };
  const found = safeRepairs(map, () => true);
  assert.deepEqual([found.empty, found.scenery], [1, 0]);
  assert.deepEqual(found.map.scenery, map.scenery);
});

test('in the editor it is one step with one message, and one undo brings everything back', async t => {
  const map = mapOf({ polygons: [...ground, inside(), outward(inside()), line()] });
  const editor = await openEditor(t, map);
  await settle();
  await editor.select({ polygons: [4] });
  await editor.act(() => editor.now.repairEverythingSafe());
  assert.equal(editor.steps, 1);
  assert.equal(editor.map.polygons.length, 3);
  assert.deepEqual(editor.selection.polygons, []);
  assert.equal(editor.said.at(-1), 'Repaired: 1 polygon with wrong collision edges, 1 polygon without area, 1 double polygon. Undo with Ctrl+Z.');
  await editor.act(() => editor.now.undo());
  assert.deepEqual(editor.map.polygons, map.polygons);
  // Locked polygons stay as they are
  await editor.act(() => editor.now.setLocks(now => ({ ...now, polygons: true })));
  await editor.act(() => editor.now.repairEverythingSafe());
  assert.deepEqual(editor.map.polygons, map.polygons);
});
