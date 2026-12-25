import { circle, mapOf, openEditor, picture, spawn, triangle } from './openEditor';
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_EDITOR_LOCKS, type EditorLayerLocks, type EditorSelection } from '../src/client/editor/types';
import { emptySelection } from '../src/client/editor/EditorDocument';

const everything = () => mapOf({
  polygons: [triangle([0, 0], [200, 0], [200, 200])], props: [picture(600, 100, 100, 100), picture(900, 100, 100, 100, { index: 1, level: 2 })],
  spawnpoints: [spawn(1200, 100), spawn(1300, 100, 5, 1)], colliders: [circle(1500, 100, 100)],
});
const lock = (editor: Awaited<ReturnType<typeof openEditor>>, part: Partial<EditorLayerLocks>) =>
  editor.act(() => editor.now.setLocks({ ...DEFAULT_EDITOR_LOCKS, ...part }));

test('a layer that is locked or hidden drops its objects from the selection', async t => {
  const editor = await openEditor(t, everything());
  const all = { polygons: [0], vertices: [{ polyIndex: 0, vertexIndex: 1 as const }], props: [0, 1], spawns: [0, 1], colliders: [0] };
  await editor.select(all);
  await lock(editor, { polygons: true, sceneryMid: true, flags: true });
  assert.deepEqual(editor.selection, { ...emptySelection(), props: [1], spawns: [0], colliders: [0] });
  await editor.show({ showColliders: false, frontSceneryOpacity: 0 });
  assert.deepEqual(editor.selection, { ...emptySelection(), spawns: [0] });
});

test('keys, handles and the wheel leave locked and hidden objects alone and name the layer', async t => {
  const cases: Array<[Partial<EditorSelection>, Partial<EditorLayerLocks>, RegExp, [number, number]]> = [
    [{ polygons: [0] }, { polygons: true }, /Unlock.*Polygons/, [200, 200]],
    [{ props: [0] }, { sceneryMid: true }, /Unlock.*Middle scenery/, [650, 150]],
    [{ colliders: [0] }, { colliders: true }, /Unlock.*Colliders/, [1550, 100]],
  ];
  for (const [part, locks, message, handle] of cases) {
    const editor = await openEditor(t, everything());
    const before = editor.map;
    await lock(editor, locks);
    // The object list and the check results select also what is locked
    for (const [key, more] of [['Delete'], ['ArrowRight'], [']'], ["'"], ['PageUp'], ['PageUp', { shiftKey: true }], ['d', { ctrlKey: true }]] as Array<[string, KeyboardEventInit?]>) {
      await editor.select(part);
      await editor.key(key, more);
      assert.equal(editor.map, before, `${key} on ${Object.keys(part)[0]}`);
      if (!(key === 'PageUp' && part.colliders)) assert.match(editor.said.at(-1) ?? 'nothing', message, key);
    }
    await editor.select(part);
    await editor.drag(handle, [handle[0] + 60, handle[1] + 60]);
    assert.equal(editor.map, before, `handle of ${Object.keys(part)[0]}`);
    await editor.select(part);
    await editor.act(() => { editor.now.viewportBridge.onWheel!({ deltaY: -100, altKey: true, shiftKey: false }); });
    assert.equal(editor.map, before, 'wheel');
  }
  const editor = await openEditor(t, everything());
  await editor.show({ showSceneryMid: false });
  const before = editor.map;
  await editor.select({ props: [0] });
  await editor.key('Delete');
  assert.equal(editor.map, before);
  assert.match(editor.said.at(-1)!, /Show.*Middle scenery/);
});

test('of a mixed selection only what is free moves, and the locked rest drops out of it', async t => {
  const editor = await openEditor(t, everything());
  await lock(editor, { polygons: true });
  await editor.select({ polygons: [0], props: [0] });
  await editor.key('ArrowRight');
  await editor.key('ArrowRight');
  assert.equal(editor.map.props[0].x, 552);
  assert.equal(editor.map.polygons[0].vertices[0].x, 0);
  assert.deepEqual(editor.selection, { ...emptySelection(), props: [0] });
  assert.equal(editor.steps, 1);
  await editor.select({ polygons: [0], props: [0] });
  await editor.drag([620, 110], [720, 110]);
  assert.equal(editor.map.props[0].x, 652);
  assert.equal(editor.map.polygons[0].vertices[0].x, 0);
});

test('an edit of a panel does not reach a locked layer', async t => {
  const editor = await openEditor(t, everything());
  await lock(editor, { sceneryMid: true });
  const before = editor.map;
  const faded = (index: number) => ({ ...editor.map, props: editor.map.props.map((p, i) => (i === index ? { ...p, alpha: 40 } : p)) });
  await editor.act(() => { editor.now.commitMutation('set_scenery_opacity', faded(0)); });
  assert.equal(editor.map, before);
  assert.match(editor.said.at(-1)!, /Unlock.*Middle scenery/);
  await editor.act(() => { editor.now.commitMutation('set_scenery_opacity', faded(1)); });
  assert.equal(editor.map.props[1].alpha, 40, 'the front scenery is free');
});

test('scenery and markers are put in another order or removed beside a locked layer, whose own order stays', async t => {
  const editor = await openEditor(t, mapOf({
    props: [picture(600, 100, 100, 100, { level: 2 }), picture(900, 100, 100, 100, { index: 1 }), picture(1200, 100, 100, 100, { index: 2 })],
    spawnpoints: [spawn(1200, 100), spawn(1300, 100, 5, 1)],
  }));
  await lock(editor, { sceneryMid: true, flags: true });
  const inOrder = (...order: number[]) => ({ ...editor.map, props: order.map((i, index) => ({ ...editor.map.props[i], index })) });
  await editor.act(() => { editor.now.commitMutation('bring_to_front', inOrder(1, 2, 0)); });
  assert.deepEqual(editor.map.props.map((p) => p.level), [1, 1, 2]);
  const before = editor.map;
  await editor.act(() => { editor.now.commitMutation('bring_to_front', inOrder(1, 0, 2)); });
  assert.equal(editor.map, before, 'the order inside the locked layer');
  assert.match(editor.said.at(-1)!, /Unlock.*Middle scenery/);
  await editor.act(() => { editor.now.commitMutation('delete', { ...editor.map, spawnpoints: [{ ...editor.map.spawnpoints[1], index: 0 }] }); });
  assert.deepEqual(editor.map.spawnpoints.map((s) => s.team), [5]);
});

test('the corner tool does not split an edge of locked or hidden polygons', async t => {
  for (const [locks, show] of [[{ polygons: true }, {}], [{}, { showPolygons: false }]] as const) {
    const editor = await openEditor(t, everything());
    await editor.tool('vertex');
    await lock(editor, locks);
    await editor.show(show);
    const before = editor.map;
    await editor.act(() => { editor.now.viewportBridge.onDoubleClick({ worldX: 100, worldY: 0, zoom: 1 }); });
    assert.equal(editor.map, before);
    await lock(editor, {});
    await editor.show({ showPolygons: true });
    await editor.act(() => { editor.now.viewportBridge.onDoubleClick({ worldX: 100, worldY: 0, zoom: 1 }); });
    assert.equal(editor.map.polygons.length, 2);
  }
});

const PREFAB = {
  id: 'p', name: 'Hut', bounds: { left: 0, right: 100, top: 0, bottom: 100, width: 100, height: 100 },
  bundle: {
    polygons: [{ vertices: [[0, 0], [100, 0], [100, 100]].map(([x, y]) => ({ x, y, color: { r: 1, g: 2, b: 3, a: 255 }, u: 0, v: 0 })), polyType: 0, bounciness: 1 }],
    props: [], spawns: [], colliders: [], waypoints: [],
  },
} as never;

test('nothing is placed on a locked layer, and a hidden one is switched on first', async t => {
  type Editor = Awaited<ReturnType<typeof openEditor>>;
  const cases: Array<[string, (editor: Editor) => Promise<void>, Partial<EditorLayerLocks>, Record<string, boolean>, (map: Editor['map']) => number]> = [
    ['scenery', e => e.tool('scenery'), { sceneryFront: true }, { showSceneryFront: false }, m => m.props.length],
    ['spawn', e => e.tool('spawn'), { spawns: true }, { showSpawns: false }, m => m.spawnpoints.length],
    ['flag', async e => { await e.tool('spawn'); await e.act(() => e.now.setPlacement(p => ({ ...p, spawnTeam: 5 }))); }, { flags: true }, { showFlags: false }, m => m.spawnpoints.length],
    ['collider', e => e.tool('collider'), { colliders: true }, { showColliders: false }, m => m.colliders.length],
    ['waypoint', e => e.tool('waypoint'), { waypoints: true }, { showWaypoints: false }, m => m.waypoints.length],
    ['prefab', e => e.act(() => e.now.setActivePrefab(PREFAB)), { polygons: true }, { showPolygons: false }, m => m.polygons.length],
  ];
  for (const [name, choose, locks, hidden, count] of cases) {
    const editor = await openEditor(t, mapOf({}));
    await editor.act(() => editor.now.setPlacement(p => ({ ...p, sceneryFilename: 'plank.png', sceneryLevel: 2 })));
    await choose(editor);
    await lock(editor, locks);
    await editor.click(400, 400);
    assert.equal(count(editor.map), 0, `${name} on a locked layer`);
    assert.match(editor.said.at(-1) ?? 'nothing', /Unlock/, name);
    await lock(editor, {});
    await editor.show(hidden);
    await editor.click(400, 400);
    assert.equal(count(editor.map), 1, name);
    for (const layer of Object.keys(hidden)) assert.equal(editor.layers[layer as 'showSpawns'], true, `${name} can be seen`);
  }
  const editor = await openEditor(t, everything());
  await editor.show({ showSceneryMid: false, showPolygons: false });
  await editor.tool('scenery');
  assert.equal(editor.layers.showSceneryMid, true, 'choosing the tool shows its layer');
  await editor.tool('poly_tri');
  assert.equal(editor.layers.showPolygons, true);
});

test('a paste and generated terrain keep off a locked layer', async (t: TestContext) => {
  const editor = await openEditor(t, everything());
  await editor.select({ polygons: [0] });
  await editor.key('c', { ctrlKey: true });
  await lock(editor, { polygons: true });
  const before = editor.map;
  await editor.key('v', { ctrlKey: true });
  assert.equal(editor.map, before);
  assert.match(editor.said.at(-1)!, /Unlock.*Polygons/);
  let inserted: boolean | undefined;
  await editor.act(() => { inserted = editor.now.insertGeneratedPolygons([triangle([0, 300], [50, 300], [50, 350])], 'create_polygon'); });
  assert.equal(inserted, false);
  assert.equal(editor.map, before);
});
