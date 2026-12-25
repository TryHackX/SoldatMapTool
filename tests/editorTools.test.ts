import { settle } from './dom';
import test from 'node:test';
import assert from 'node:assert/strict';
import { polygonSignedArea2 } from '../src/shared/polygonGeometry';
import { computePropCorners } from '../src/shared/pmsParser';
import { emptySelection } from '../src/client/editor/EditorDocument';
import { putStamp, stampGhosts } from '../src/client/editor/sceneryStamp';
import { dragTunnel, dropTunnel, pressTunnel } from '../src/client/editor/tunnelGestures';
import { DEFAULT_PLACEMENT_SETTINGS } from '../src/client/editor/types';
import { mapOf, openEditor, picture, spawn, triangle } from './openEditor';

// What each tool of the editor does to the map, used through the hook as the map view and the panels use it

const red = { r: 255, g: 0, b: 0, a: 255 };
const near = (a: number, b: number, by = 1e-6) => assert.ok(Math.abs(a - b) <= by, `${a} is not ${b}`);

test('the brush colours the corners and sceneries it reaches, weaker towards its edge, and a stroke is one step', async t => {
  const editor = await openEditor(t, mapOf({ polygons: [triangle([0, 0], [100, 0], [0, 100]), triangle([0, 0], [-300, 0], [0, -300])], props: [picture(10, 10, 20, 20), picture(300, 300, 20, 20)] }));
  await editor.tool('color_brush');
  await editor.act(() => editor.now.setBrush(now => ({ ...now, color: red, radius: 50, strength: 1, blendMode: 'replace', affectSceneries: true, affectSelectedOnly: false })));
  await editor.drag([0, 0], [1, 1]);
  assert.equal(editor.steps, 1);
  const [painted, other] = editor.map.polygons;
  assert.deepEqual(painted.vertices.map(v => v.color.g), [0, 255, 255], 'only the corner in reach');
  assert.equal(other.vertices.find(v => v.x === 0 && v.y === 0)!.color.g, 0, 'the corner of the neighbour on the same spot too');
  assert.ok(editor.map.props[0].color.g < 255 && editor.map.props[0].color.r === 255);
  assert.equal(editor.map.props[1].color.g, 255);
  assert.equal(painted.raw, undefined);
  // Only the selected polygon
  await editor.act(() => editor.now.undo());
  await editor.select({ polygons: [1] });
  await editor.act(() => editor.now.setBrush(now => ({ ...now, affectSelectedOnly: true })));
  await editor.click(0, 0);
  assert.deepEqual(editor.map.polygons.map(p => p.vertices.some(v => v.color.g === 0)), [false, true]);
  assert.equal(editor.map.props[0].color.g, 255);
});

test('the modes of the brush mix the colour each in its own way, and Alt takes a colour from the map', async t => {
  const grey = triangle([0, 0], [100, 0], [0, 100]);
  for (const v of grey.vertices) v.color = { r: 100, g: 100, b: 100, a: 200 };
  const editor = await openEditor(t, mapOf({ polygons: [grey], props: [{ ...picture(400, 0, 40, 40), color: { r: 1, g: 2, b: 3, a: 255 }, alpha: 77 }] }));
  await editor.tool('color_brush');
  const corner = async (blendMode: 'replace' | 'multiply' | 'screen' | 'alpha_only') => {
    await editor.act(() => editor.now.setBrush(now => ({ ...now, color: { r: 200, g: 50, b: 0, a: 100 }, radius: 30, strength: 1, blendMode })));
    await editor.click(0, 0);
    const { r, g, b, a } = editor.map.polygons[0].vertices[0].color;
    await editor.act(() => editor.now.undo());
    return [r, g, b, a];
  };
  assert.deepEqual(await corner('replace'), [200, 50, 0, 100]);
  assert.deepEqual(await corner('multiply'), [78, 20, 0, 200]);
  assert.deepEqual(await corner('screen'), [222, 130, 100, 200]);
  assert.deepEqual(await corner('alpha_only'), [100, 100, 100, 100]);
  await editor.click(0, 0, { altKey: true });
  assert.deepEqual(editor.now.brush.color, { r: 100, g: 100, b: 100, a: 200 });
  await editor.click(400, 0, { altKey: true });
  assert.deepEqual(editor.now.brush.color, { r: 1, g: 2, b: 3, a: 77 });
  assert.equal(editor.steps, 0);
});

test('the light brightens what is near and leaves the opacity alone', async t => {
  const dark = triangle([0, 0], [100, 0], [0, 100]);
  for (const v of dark.vertices) v.color = { r: 40, g: 40, b: 40, a: 90 };
  const editor = await openEditor(t, mapOf({ polygons: [dark] }));
  await editor.tool('light');
  await editor.act(() => editor.now.setBrush(now => ({ ...now, color: { r: 200, g: 200, b: 200, a: 255 }, lightRadius: 200, lightIntensity: 0.5 })));
  await editor.click(0, 0);
  const [lit, far] = editor.map.polygons[0].vertices.map(v => v.color);
  assert.deepEqual(lit, { r: 145, g: 145, b: 145, a: 90 });
  assert.ok(far.r > 40 && far.r < lit.r && far.a === 90);
});

test('the texture tool moves, scales and turns the texture of the pressed polygon', async t => {
  const editor = await openEditor(t, mapOf({ polygons: [triangle([0, 0], [128, 0], [0, 128])] }));
  await editor.tool('uv');
  const before = editor.map.polygons[0].vertices.map(v => ({ u: v.u, v: v.v }));
  const uv = () => editor.map.polygons[0].vertices.map(v => ({ u: v.u, v: v.v }));
  const drag = async (keys: { altKey?: boolean; shiftKey?: boolean }) => {
    await editor.down(20, 20, keys);
    await editor.move(84, 20, keys);
    await editor.up(84, 20);
  };
  await drag({});
  assert.deepEqual(editor.selection.polygons, [0]);
  uv().forEach((now, i) => { near(now.u, before[i].u - 0.5); near(now.v, before[i].v); });
  await editor.act(() => editor.now.undo());
  const middle = (list: typeof before) => [list.reduce((sum, p) => sum + p.u, 0) / 3, list.reduce((sum, p) => sum + p.v, 0) / 3];
  const size = (list: typeof before) => Math.hypot(list[0].u - list[1].u, list[0].v - list[1].v);
  await drag({ shiftKey: true });
  near(size(uv()), size(before) / 1.32);
  await editor.act(() => editor.now.undo());
  await drag({ altKey: true });
  near(size(uv()), size(before));
  middle(uv()).forEach((value, i) => near(value, middle(before)[i]));
  assert.notDeepEqual(uv(), before);
  assert.equal(editor.steps, 1);
});

test('spawns, colliders and waypoints are put where the pointer is, and Shift joins waypoints', async t => {
  const editor = await openEditor(t, mapOf({}));
  await editor.tool('spawn');
  await editor.act(() => editor.now.setPlacement(now => ({ ...now, spawnTeam: 2 })));
  await editor.click(10.4, 20.6);
  assert.deepEqual(editor.map.spawnpoints, [{ index: 0, active: true, x: 10, y: 21, team: 2 }]);
  assert.deepEqual(editor.selection.spawns, [0]);
  await editor.tool('collider');
  await editor.drag([100, 100], [140, 100]);
  assert.equal(editor.steps, 2, 'placing and sizing is one step');
  assert.deepEqual([editor.map.colliders.length, editor.map.colliders[0].x, editor.map.colliders[0].radius], [1, 100, 80]);
  await editor.tool('waypoint');
  await editor.click(0, 0);
  await editor.click(200, 0, { shiftKey: true });
  await editor.click(400, 0);
  assert.deepEqual(editor.map.waypoints.map(w => [w.id, w.x, w.connections]), [[1, 0, [2]], [2, 200, []], [3, 400, []]]);
  await editor.click(200, 0);
  await editor.click(400, 0, { shiftKey: true });
  assert.deepEqual(editor.map.waypoints[1].connections, [3]);
});

test('a double click on an edge splits it and its neighbour and holds the new corner', async t => {
  const editor = await openEditor(t, mapOf({ polygons: [triangle([0, 0], [100, 0], [0, 100]), triangle([100, 0], [100, 100], [0, 100])] }));
  await editor.tool('vertex');
  await editor.act(() => { editor.now.viewportBridge.onDoubleClick({ worldX: 50, worldY: 50, zoom: 1 }); });
  assert.equal(editor.map.polygons.length, 4);
  assert.equal(editor.selection.vertices.length, 4);
  for (const { polyIndex, vertexIndex } of editor.selection.vertices) {
    const { x, y } = editor.map.polygons[polyIndex].vertices[vertexIndex];
    near(x, 50); near(y, 50);
  }
});

test('the terrain effects work on the selection, and on the whole map only after a question', async t => {
  const editor = await openEditor(t, mapOf({ polygons: [triangle([0, 0], [200, 0], [100, 100]), triangle([500, 0], [700, 0], [600, 100])] }));
  let answer = false;
  const confirm = window.confirm;
  window.confirm = () => answer;
  t.after(() => { window.confirm = confirm; });
  const crust = { thickness: 10, topColor: red, bottomColor: { ...red, r: 90 }, polyType: 0 };
  await editor.act(() => editor.now.applySurfaceCrust(crust));
  await editor.act(() => editor.now.applyReliefShading({ lightAngleDeg: -90, contrast: 0.4 }));
  assert.equal(editor.steps, 0, 'not without a yes');
  await editor.select({ polygons: [0] });
  await editor.act(() => editor.now.applySurfaceCrust(crust));
  assert.deepEqual([editor.map.polygons.length, editor.selection.polygons], [4, [2, 3]]);
  assert.ok(editor.map.polygons.slice(2).every(p => p.vertices.every(v => v.y >= -4.1 && v.y <= 6.1 && v.x >= -10 && v.x <= 210)));
  await editor.act(() => editor.now.undo());
  answer = true;
  await editor.select({});
  await editor.act(() => editor.now.applyReliefShading({ lightAngleDeg: -90, contrast: 0.4 }));
  assert.ok(editor.map.polygons.every(p => p.vertices[0].color.r === 255 && p.vertices.some(v => v.color.r < 255)));
  await editor.select({ polygons: [0] });
  await editor.act(() => editor.now.handleSubdividePolygons());
  assert.deepEqual([editor.map.polygons.length, editor.selection.polygons], [5, [0, 1, 2, 3]]);
  const before = editor.map.polygons.length;
  await editor.act(() => editor.now.handleGenerateProceduralIsland({ width: 200, height: 100, segments: 12, roughness: 0.3, seed: 5, flatTop: true, addGrassCrust: false }));
  const island = editor.selection.polygons.map(i => editor.map.polygons[i]);
  assert.equal(island.length, editor.map.polygons.length - before);
  assert.ok(island.length > 5 && island.every(p => polygonSignedArea2(...p.vertices) > 0));
});

test('textures are laid straight again, triangles turned clockwise and reported faults repaired', async t => {
  const confirm = window.confirm;
  window.confirm = () => true;
  t.after(() => { window.confirm = confirm; });
  const twisted = triangle([0, 0], [128, 0], [0, 128]), [a, b, c] = twisted.vertices;
  const editor = await openEditor(t, mapOf({ polygons: [{ ...twisted, vertices: [a, c, b] }, { ...triangle([500, 0], [628, 0], [500, 128]) }] }));
  await editor.act(() => editor.now.flipSelectedPolygonsWinding());
  assert.ok(editor.said.at(-1)!.includes('1'), editor.said.at(-1));
  assert.ok(polygonSignedArea2(...editor.map.polygons[0].vertices) > 0);
  await editor.select({ polygons: [1] });
  await editor.act(() => editor.now.resetSelectedPolygonsUvWorldAligned());
  const [p, q] = editor.map.polygons[1].vertices;
  near(q.u - p.u, 1);
  await editor.act(() => editor.now.applyValidationFix({ kind: 'delete_polygons', polygons: [1, 9] }));
  assert.equal(editor.map.polygons.length, 1);
});

test('copy, paste, duplicate, select all, the same kind and the rest', async t => {
  const map = mapOf({ polygons: [triangle([0, 0], [50, 0], [0, 50])], props: [picture(200, 0, 20, 20), picture(260, 0, 20, 20, { style: 2 }), picture(320, 0, 20, 20)], spawnpoints: [spawn(500, 0)] });
  const editor = await openEditor(t, { ...map, scenery: ['plank.png', 'rock.png'].map((filename, i) => ({ index: i + 1, filename, date: 0, usedCount: 1 })) });
  await editor.select({ props: [0] });
  await editor.act(() => editor.now.selectSimilar());
  assert.deepEqual(editor.selection.props, [0, 2]);
  await editor.act(() => editor.now.invertSelection());
  assert.deepEqual([editor.selection.props, editor.selection.polygons, editor.selection.spawns], [[1], [], []], 'the rest of the kind that is selected');
  await editor.act(() => editor.now.handleSelectAll());
  assert.deepEqual([editor.selection.polygons, editor.selection.props, editor.selection.spawns], [[0], [0, 1, 2], [0]]);
  await editor.select({ props: [1] });
  await editor.key('c', { ctrlKey: true, code: 'KeyC' });
  await editor.move(900, 300);
  await editor.key('v', { ctrlKey: true, code: 'KeyV' });
  assert.deepEqual([editor.map.props.length, editor.map.props[3].x, editor.map.props[3].y, editor.selection.props], [4, 890, 290, [3]]);
  await editor.act(() => editor.now.handleDuplicateSelection());
  assert.deepEqual([editor.map.props.length, editor.selection.props], [5, [4]]);
  await editor.act(() => editor.now.handlePropDrawOrder('back'));
  assert.deepEqual([editor.map.props[0].x > 800, editor.selection.props], [true, [0]]);
  await editor.act(() => editor.now.jumpToHistory(0));
  assert.equal(editor.map.props.length, 3);
});

test('the soldier starts at a spawn of his team, falls onto the ground and is put where one clicks', async t => {
  const editor = await openEditor(t, mapOf({ polygons: [triangle([-500, 100], [500, 100], [0, 400])], spawnpoints: [spawn(-50, 0, 1), spawn(60, 0, 2, 1)] }));
  await editor.act(() => editor.now.setPlaytestTeam(2));
  await editor.tool('playtest');
  assert.deepEqual([editor.now.playtest!.x, editor.now.playtest!.y], [60, 0]);
  await settle(900);
  assert.ok(editor.now.playtest!.y > 40 && editor.now.playtest!.y < 105, String(editor.now.playtest!.y));
  await editor.click(-200, 20);
  assert.equal(editor.now.playtest!.x, -200);
  await editor.key('d', { code: 'KeyD' });
  await settle(200);
  assert.ok(editor.now.playtest!.x > -200);
  await editor.tool('select');
  assert.equal(editor.now.playtest, null);
  assert.deepEqual(editor.selection, emptySelection());
});

test('a frame and a lasso select what they reach; Shift adds to the selection and Alt takes out of it', async t => {
  const editor = await openEditor(t, mapOf({ props: [picture(0, 0, 20, 20), picture(100, 0, 20, 20), picture(200, 0, 20, 20)] }));
  const around = async (from: number, to: number, keys: Parameters<typeof editor.down>[2] = {}) => {
    await editor.down(from, -40, keys);
    for (const [x, y] of [[to, -40], [to, 40], [from, 40]] as const) await editor.move(x, y, keys);
    if (editor.now.activeTool === 'select') await editor.move(to, 40, keys);
    await editor.up(...(editor.now.activeTool === 'select' ? [to, 40] as const : [from, 40] as const));
    return editor.selection.props;
  };
  for (const tool of ['select', 'lasso'] as const) {
    await editor.tool(tool);
    assert.deepEqual(await around(-40, 140), [0, 1], tool);
    assert.deepEqual(await around(160, 240, { shiftKey: true }), [0, 1, 2], tool);
    assert.deepEqual(await around(60, 140, { altKey: true }), [0, 2], tool);
    assert.deepEqual(await around(160, 240), [2], tool);
  }
});

test('the knots of a tunnel: only a real drag moves the taken one, and a changed one is taken where it is drawn', () => {
  const chosen: number[] = [];
  const set: unknown[] = [];
  const knots = [0, 100, 200, 300].map(x => ({ x, y: 0 }));
  const tunnel = { method: 'draw', path: [], project: { knots }, knotIndex: 1, point: { x: 100, y: 50 }, modified: false, comparing: false,
    selectKnot: (knot: number) => { chosen.push(knot); } } as unknown as Parameters<typeof pressTunnel>[0];
  const target = { setSection: (...change: unknown[]) => { set.push(change); }, setPath: () => {} };
  const at = (x: number, y: number) => ({ worldX: x, worldY: y, clientX: x, clientY: y, zoom: 1, altKey: false, shiftKey: false });
  assert.equal(pressTunnel(tunnel, at(100, 0)), null, 'it is not there any more');
  assert.equal(pressTunnel(tunnel, at(0, 0)), null, 'the ends are fixed');
  const drag = pressTunnel(tunnel, at(102, 51))!;
  assert.deepEqual(dragTunnel(drag, at(112, 61)), [{ x: 110, y: 60 }]);
  dropTunnel(drag, at(103, 52), false, target);
  dropTunnel(drag, at(112, 61), true, target);
  assert.deepEqual([set, chosen], [[], []]);
  dropTunnel(drag, at(112, 61), false, target);
  assert.deepEqual(set, [[1, { point: { x: 110, y: 60 } }]]);
  assert.equal(pressTunnel({ ...tunnel, modified: true }, at(200, 0)), null, 'the change of another section is open');
  assert.equal(pressTunnel({ ...tunnel, comparing: true }, at(200, 0)), null, 'only chosen');
  assert.deepEqual(chosen, [2]);
});

test('the ghost of the stamp lies where a press puts it', () => {
  const at = { x: 40, y: 70 }, size = { w: 30, h: 10 };
  const placement = { ...DEFAULT_PLACEMENT_SETTINGS, sceneryFilename: 'plank.png', sceneryScaleX: 2, sceneryScaleY: -1, sceneryRotationDeg: 30, sceneryRandomize: false };
  const { ghostPropQuad } = stampGhosts(at, null, 'scenery', placement, size);
  const { x, y, width, height, scaleX, scaleY, rotation } = putStamp(mapOf({}), placement, size, at).props[0];
  ghostPropQuad!.forEach((value, i) => near(value, computePropCorners(x, y, width, height, scaleX, scaleY, rotation)[i]));
  assert.deepEqual(stampGhosts(at, null, 'select', placement, size), { ghostBounds: null, ghostPropQuad: null });
  assert.equal(stampGhosts(null, null, 'scenery', placement, size).ghostPropQuad, null);
});

test('a stamped picture goes by the name the map has for it', () => {
  const placement = { ...DEFAULT_PLACEMENT_SETTINGS, sceneryFilename: 'Plank.PNG' };
  const { scenery, props } = putStamp(mapOf({}), placement, { w: 30, h: 10 }, { x: 0, y: 0 });
  assert.deepEqual([scenery.map(s => s.filename), props[0].style], [['plank.png'], 1]);
});

test('the brush for types gives each polygon it passes the type, a quick stroke leaves none out, and a stroke is one step', async t => {
  const strip = Array.from({ length: 6 }, (_, i) => triangle([i * 100, 0], [i * 100 + 90, 0], [i * 100, 90]));
  const behind = triangle([-50, -50], [700, -50], [-50, 700]);
  behind.polyType = 24;
  const editor = await openEditor(t, mapOf({ polygons: [behind, ...strip] }));
  const types = () => editor.map.polygons.map(p => p.polyType);
  await editor.tool('color_brush');
  await editor.act(() => editor.now.setBrush(now => ({ ...now, paints: 'type', polyType: 18 })));
  await editor.show({});
  assert.equal(editor.layers.showPolyTypes, true, 'the types are seen while they are painted');
  await editor.down(20, 20);
  await editor.move(420, 20);
  await editor.up(420, 20);
  assert.deepEqual([types(), editor.steps], [[24, 18, 18, 18, 18, 18, 0], 1], 'not the background behind them');
  assert.equal(editor.map.polygons[1].bounciness, 1);
  await editor.act(() => editor.now.undo());
  assert.deepEqual(types(), [24, 0, 0, 0, 0, 0, 0]);

  // Where the background itself is seen, it is what the stroke changes
  await editor.drag([10, 300], [400, 10]);
  assert.deepEqual(types(), [18, 0, 0, 0, 0, 0, 0]);
  await editor.act(() => editor.now.undo());

  // Alt takes the type of a polygon, "selected only" holds, and so does the lock of the layer
  await editor.click(500, 100, { altKey: true });
  assert.equal(editor.now.brush.polyType, 24);
  await editor.act(() => editor.now.setBrush(now => ({ ...now, polyType: 5, affectSelectedOnly: true })));
  await editor.select({ polygons: [2] });
  await editor.drag([20, 20], [420, 20]);
  assert.deepEqual(types(), [24, 0, 5, 0, 0, 0, 0]);
  await editor.act(() => editor.now.setLocks(now => ({ ...now, polygons: true })));
  await editor.drag([20, 20], [420, 20]);
  assert.equal(editor.steps, 1);
  assert.match(editor.said.at(-1)!, /Unlock the layer first/);

  // The colours are the brush as before, and the map looks as before
  await editor.act(() => editor.now.setBrush(now => ({ ...now, paints: 'color' })));
  assert.equal(editor.layers.showPolyTypes, false);
});
