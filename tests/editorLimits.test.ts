import './dom';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { circle, mapOf, openEditor, picture, spawn, triangle } from './openEditor';
import { emptySelection, extractSelectionBundle } from '../src/client/editor/EditorDocument';
import { validateMapDocument } from '../src/shared/mapValidator';
import { wallSourceProblem } from '../src/shared/wallProtection';
import { SOLDAT_MAP_LIMITS, type PmsMapData } from '../src/shared/pmsParser';

const rows = <T>(count: number, make: (i: number) => T) => Array.from({ length: count }, (_, i) => make(i));
const polygons = (count: number) => rows(count, () => triangle([0, 0], [100, 0], [100, 80]));
const all = (count: number) => rows(count, i => i);
const point = (i: number) => ({ index: i + 1, active: true, id: i + 1, x: i, y: 900, left: false, right: false, up: false, down: false,
  jetpack: false, pathNum: 1, action: 0, connections: [] as number[] });

test('duplicating and pasting stop at every limit of the game and say which one', async t => {
  const editor = await openEditor(t, mapOf({ polygons: polygons(3000) }));
  await editor.select({ polygons: all(3000) });
  await editor.act(() => editor.now.handleDuplicateSelection());
  assert.deepEqual([editor.map.polygons.length, editor.steps], [3000, 0]);
  assert.match(editor.said.at(-1)!, /Polygons: 6000, at most 5000/);
  await editor.key('c', { ctrlKey: true });
  await editor.key('v', { ctrlKey: true });
  assert.deepEqual([editor.map.polygons.length, editor.steps], [3000, 0]);
  assert.ok(!editor.said.some(line => /Pasted/.test(line)));
  // What fits is still taken, up to the last free place
  await editor.select({ polygons: all(2000) });
  await editor.act(() => editor.now.handleDuplicateSelection());
  assert.equal(editor.map.polygons.length, SOLDAT_MAP_LIMITS.maxPolys);
});

test('a start, a collider, a scenery and a waypoint are not placed on a full map', async t => {
  const full: PmsMapData = { ...mapOf({ spawnpoints: rows(255, i => spawn(i, 900, 0, i)), colliders: rows(128, i => circle(i * 9, 900, 8)),
    props: rows(500, i => picture(i, 900, 20, 20)) }), waypoints: rows(5000, point) };
  const editor = await openEditor(t, full);
  await editor.act(() => editor.now.setPlacement(now => ({ ...now, sceneryFilename: 'plank.png' })));
  const counts = () => [editor.map.spawnpoints.length, editor.map.colliders.length, editor.map.props.length, editor.map.waypoints.length];
  for (const [tool, said] of [['spawn', /Spawn points: 256, at most 255/], ['collider', /Colliders: 129, at most 128/],
    ['scenery', /Sceneries placed: 501, at most 500/], ['waypoint', /Bot waypoints: 5001, at most 5000/]] as const) {
    await editor.tool(tool);
    await editor.act(() => new Promise<void>(done => { setTimeout(done, 0); }) as never);
    await editor.drag([0, 0], [60, 60]);
    assert.match(editor.said.at(-1)!, said, tool);
    assert.deepEqual([counts(), editor.steps], [[255, 128, 500, 5000], 0], tool);
  }
});

test('the checks and the wall protection count the bot waypoints too', () => {
  const map: PmsMapData = { ...mapOf({ polygons: polygons(1) }), waypoints: rows(5001, point) };
  const sectors = { version: 11, sectorsNum: 1, sectorsDivision: 100, sectorsPolys: rows(9, () => new Uint16Array()), parseWarnings: [] };
  assert.equal(wallSourceProblem({ ...map, ...sectors, waypoints: rows(5000, point) }), undefined);
  assert.match(wallSourceProblem({ ...map, ...sectors })!, /over the limits of the game already/);
  assert.deepEqual(validateMapDocument(map).filter(issue => issue.id.startsWith('limit_')).map(issue => [issue.id, issue.messageParams]),
    [['limit_maxWaypoints', { label: 'Bot waypoints', value: 5001, limit: 5000 }]]);
});

test('a prefab, a finer mesh and a split edge stop at the limit as well', async t => {
  const map = mapOf({ polygons: polygons(4999) });
  const editor = await openEditor(t, map);
  const piece = extractSelectionBundle(map, { ...emptySelection(), polygons: [0, 1] })!;
  await editor.act(() => editor.now.setActivePrefab({ id: 'p', name: 'Two', updatedAt: 0, ...piece } as never));
  await editor.click(300, 300);
  assert.match(editor.said.at(-1)!, /Polygons: 5001/);
  await editor.act(() => editor.now.setActivePrefab(null));
  await editor.select({ polygons: [0] });
  await editor.act(() => editor.now.handleSubdividePolygons());
  assert.match(editor.said.at(-1)!, /Polygons: 5002/);
  await editor.tool('vertex');
  await editor.act(() => { editor.now.viewportBridge.onDoubleClick({ worldX: 50, worldY: 0, zoom: 1 }); });
  assert.match(editor.said.at(-1)!, /Polygons: 9998/);
  assert.deepEqual([editor.map.polygons.length, editor.steps], [4999, 0]);
});

test('a map that is already too large can be moved, thinned out and decorated', async t => {
  const editor = await openEditor(t, mapOf({ polygons: polygons(5200) }));
  await editor.select({ polygons: all(100) });
  await editor.key('ArrowLeft');
  assert.equal(editor.steps, 1);
  await editor.act(() => editor.now.handleDeleteSelection());
  assert.equal(editor.map.polygons.length, 5100);
  await editor.tool('spawn');
  await editor.click(10, 300);
  assert.equal(editor.map.spawnpoints.length, 1);
  assert.deepEqual(editor.said, []);
  await editor.select({ polygons: [0] });
  await editor.act(() => editor.now.handleDuplicateSelection());
  assert.equal(editor.map.polygons.length, 5100);
  assert.match(editor.said.at(-1)!, /Polygons: 5101/);
});

test('unused scenery entries of the file do not stop a new scenery, a mirrored pair counts as two', async t => {
  const map = { ...mapOf({ props: rows(499, i => picture(-300 - i, 900, 20, 20)) }),
    scenery: rows(500, i => ({ index: i + 1, filename: i ? `old_${i}.png` : 'plank.png', date: 0, usedCount: i ? 0 : 499 })) };
  const editor = await openEditor(t, map);
  const place = async () => {
    await editor.act(() => editor.now.setPlacement(now => ({ ...now, sceneryFilename: 'new.png' })));
    await editor.tool('scenery');
    await editor.click(60, 0);
    await editor.act(() => new Promise<void>(done => { setTimeout(done, 0); }) as never);
  };
  await place();
  assert.deepEqual([editor.map.props.length, editor.map.scenery.length], [500, 501]);
  await editor.act(() => editor.now.undo());
  await editor.act(() => { editor.now.matchHalves({ kind: 'upright', x: 0, y: 0, swapTeams: true }, 'left', true); });
  assert.match(editor.said.at(-1)!, /Sceneries placed: 998, at most 500/);
  assert.equal(editor.map.props.length, 499);
  assert.equal(editor.now.snapshot!.mirror, null);
});
