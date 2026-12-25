import { gif } from './fixtures/gif';
import { settle } from './dom';
import { circle, FREE, LAYERS, mapOf, openEditor, picture, spawn, triangle } from './openEditor';
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { transformGizmo, hitTestTransformGizmo } from '../src/client/editor/transformGizmo';
import { computeSelectionSummary, emptySelection } from '../src/client/editor/EditorDocument';
import { EditorSpatialIndex } from '../src/client/editor/spatialIndex';
import { clearVirtualAssets, registerVirtualAsset } from '../src/client/renderer/assetLoader';
import { DEFAULT_EDITOR_LOCKS, DEFAULT_EDITOR_SNAP, type EditorSelection } from '../src/client/editor/types';
import type { PmsMapData } from '../src/shared/pmsParser';

const near = (actual: number, expected: number, message?: string) =>
  assert.ok(Math.abs(actual - expected) < 1e-6, `${message ?? ''} ${actual} instead of ${expected}`);

test('a selected spawn follows the pointer wherever its marker is pressed, at the zoom that shows a whole map', async t => {
  for (const [dx, dy] of [[0, 0], [4, 0], [-7, 5], [9, 2]]) {
    const zoom = 0.34;
    const editor = await openEditor(t, mapOf({ spawnpoints: [spawn(300, 200)] }), zoom);
    await editor.click(300, 200);
    assert.deepEqual(editor.selection.spawns, [0]);
    const from: [number, number] = [300 + dx / zoom, 200 + dy / zoom];
    await editor.drag(from, [from[0] + 100, from[1]]);
    assert.deepEqual([editor.map.spawnpoints[0].x, editor.map.spawnpoints[0].y], [400, 200], `pressed ${dx}, ${dy} px beside the middle`);
  }
});

test('a press on a selected object takes a handle only where the object leaves room for it', () => {
  const handleAt = (map: PmsMapData, part: Partial<EditorSelection>, zoom: number, x: number, y: number) => {
    const selection = { ...emptySelection(), ...part };
    return hitTestTransformGizmo(x, y, zoom, transformGizmo(map, selection, computeSelectionSummary(map, selection).bounds, zoom));
  };
  const handles = (map: PmsMapData, part: Partial<EditorSelection>, zoom: number) => {
    const selection = { ...emptySelection(), ...part };
    return transformGizmo(map, selection, computeSelectionSummary(map, selection).bounds, zoom)!.handles.map(([kind]) => kind).sort();
  };
  const all = ['scale_e', 'scale_n', 'scale_ne', 'scale_nw', 'scale_s', 'scale_se', 'scale_sw', 'scale_w'];
  // [width, height, zoom, handles]: 40 px on the screen are enough for a side
  for (const [w, h, zoom, expected] of [
    [24, 24, 0.5, []], [60, 60, 0.34, []], [200, 20, 0.34, ['scale_e', 'scale_w']], [20, 200, 0.34, ['scale_n', 'scale_s']],
    [200, 200, 0.34, all], [24, 24, 2, all],
  ] as const) {
    const map = mapOf({ props: [picture(500, 500, w, h)], polygons: [triangle([500 - w / 2, 500 - h / 2], [500 + w / 2, 500 - h / 2], [500 + w / 2, 500 + h / 2])] });
    for (const part of [{ props: [0] }, { polygons: [0] }]) {
      const name = `${Object.keys(part)[0]} ${w}x${h} at zoom ${zoom}`;
      assert.deepEqual(handles(map, part, zoom), [...expected], name);
      // From side to side through the middle line nothing but the drawn squares at the ends may stretch it
      let stretched = 0;
      for (let step = 1; step < 100; step++) {
        if (handleAt(map, part, zoom, 500 - w / 2 + (w * step) / 100, 500)?.startsWith('scale_')) stretched++;
      }
      assert.ok(stretched <= 28, `${name}: ${stretched} % of the middle line stretch it`);
    }
  }
  // Points have no size: neither one spawn, one waypoint nor corners lying on each other can be stretched or turned
  const corners = mapOf({ spawnpoints: [spawn(0, 0), spawn(400, 0)], polygons: [triangle([0, 0], [50, 0], [0, 50]), triangle([0, 0], [0, 50], [-50, 0])] });
  const shared = corners.polygons.map((poly, polyIndex) => ({ polyIndex, vertexIndex: poly.vertices.findIndex(v => v.x === 0 && v.y === 0) as 0 | 1 | 2 }));
  for (const part of [{ spawns: [0] }, { vertices: shared }]) {
    for (const zoom of [0.25, 1, 8]) {
      assert.deepEqual(handles(corners, part, zoom), []);
      assert.equal(handleAt(corners, part, zoom, 0, 0), 'move');
      for (const [x, y] of [[8, 0], [0, -8], [8, 8], [0, -34]]) assert.notEqual(handleAt(corners, part, zoom, x, y)?.startsWith('scale_'), true);
    }
  }
  assert.deepEqual(handles(corners, { spawns: [0, 1] }, 1), ['scale_e', 'scale_w'], 'two spawns can be moved apart');
  // The rim of a small collider would cover the whole circle
  assert.deepEqual(handles(mapOf({ colliders: [circle(0, 0, 32)] }), { colliders: [0] }, 0.34), []);
  assert.deepEqual(handles(mapOf({ colliders: [circle(0, 0, 200)] }), { colliders: [0] }, 0.34), ['collider_rim']);
});

test('Scenery tool: a selected scenery is dragged, and only a click without moving goes on to the one below', async t => {
  for (const tool of ['scenery', 'select'] as const) {
    const editor = await openEditor(t, mapOf({ props: [picture(100, 100, 120, 120), picture(130, 100, 120, 120)] }), 1);
    await editor.tool(tool);
    await editor.click(115, 130);
    assert.deepEqual(editor.selection.props, [1]);
    await editor.drag([115, 130], [165, 130]);
    assert.deepEqual(editor.map.props.map(p => p.x), [40, 120], `${tool}: the selected one moved, the one below did not`);
    assert.deepEqual(editor.selection.props, [1]);
    const seen: number[][] = [];
    for (let i = 0; i < 3; i++) {
      await editor.click(140, 130);
      seen.push(editor.selection.props);
    }
    assert.deepEqual(seen, [[1], [0], [1]], `${tool}: each further click takes the next one`);
    assert.equal(editor.map.props.length, 2, 'no click placed a new scenery');
  }
});

test('a repeated click on stacked markers reaches the lower one, also in the middle of the selection', async t => {
  const editor = await openEditor(t, mapOf({ spawnpoints: [spawn(300, 200, 5), spawn(300, 200, 0, 1)] }), 0.34);
  const seen: number[][] = [];
  for (let i = 0; i < 3; i++) {
    await editor.click(300, 200);
    seen.push(editor.selection.spawns);
  }
  assert.deepEqual(seen, [[1], [0], [1]]);
  await editor.drag([300, 200], [420, 200]);
  assert.deepEqual(editor.map.spawnpoints.map(s => s.x), [300, 420]);
});

test('a small selected object stays in the hand under a larger one, and a smaller one on top is taken at once', async t => {
  const parts = {
    props: [picture(0, 0, 60, 60, { level: 0 }), picture(0, 0, 400, 400, { level: 2 })],
    polygons: [triangle([900, 0], [1500, 0], [1500, 600])], spawnpoints: [spawn(1400, 200)],
  };
  const editor = await openEditor(t, mapOf(parts), 0.5);
  await editor.select({ props: [0] });
  await editor.drag([10, 5], [110, 5]);
  assert.deepEqual(editor.map.props.map(p => p.x), [70, -200], 'the small one below moved');
  await editor.click(90, 5);
  assert.deepEqual(editor.selection.props, [1], 'a click without moving takes the one on top');

  await editor.select({ polygons: [0] });
  await editor.drag([1400, 200], [1400, 100]);
  assert.equal(editor.map.spawnpoints[0].y, 100, 'the spawn in front of the selected ground moved');
  assert.equal(editor.map.polygons[0].vertices.some(v => v.x === 900 && v.y === 0), true, 'the ground did not');
});

test('of markers close together the one nearest to the pointer is taken', async t => {
  const editor = await openEditor(t, mapOf({ spawnpoints: [spawn(300, 200, 5), spawn(320, 200, 0, 1)] }), 0.5);
  await editor.click(300, 200);
  assert.deepEqual(editor.selection.spawns, [0], 'pressed exactly on the first');
  await editor.drag([322, 200], [322, 300]);
  assert.deepEqual(editor.map.spawnpoints.map(s => s.y), [200, 300], 'pressed exactly on the second');

  const map = { ...mapOf({ colliders: [circle(0, 0, 32), circle(30, 0, 32)] }) };
  map.waypoints = [0, 14].map((x, index) => ({
    index, active: true, id: index + 1, x: 500 + x, y: 0, left: false, right: false, up: false, down: false, jetpack: false, pathNum: 1, action: 0, connections: [],
  }));
  const index = new EditorSpatialIndex(map);
  const first = (x: number) => index.pickObjectsAtPoint(x, 0, 0.5, LAYERS, DEFAULT_EDITOR_LOCKS)[0];
  assert.deepEqual([first(1), first(29), first(499), first(515)].map(hit => `${hit.kind} ${hit.index}`),
    ['collider 0', 'collider 1', 'waypoint 0', 'waypoint 1']);
});

test('Lasso and corner tools move a small selection by its middle', async t => {
  for (const tool of ['lasso', 'vertex'] as const) {
    const editor = await openEditor(t, mapOf({ props: [picture(300, 300, 40, 40)] }), 0.34);
    await editor.tool(tool);
    await editor.select({ props: [0] });
    await editor.drag([310, 300], [410, 300]);
    assert.equal(editor.map.props[0].x, 380, tool);
  }
});

test('a click on a handle changes nothing until the pointer moves', async t => {
  const map = mapOf({ props: [picture(0, 0, 200, 100)], colliders: [circle(500, 0, 200)] });
  for (const [part, x, y] of [[{ props: [0] }, 100, 50], [{ props: [0] }, 0, -76], [{ colliders: [0] }, 600, 0]] as Array<[Partial<EditorSelection>, number, number]>) {
    const editor = await openEditor(t, map, 1);
    const before = editor.map;
    await editor.select(part);
    await editor.down(x, y);
    await editor.move(x + 1, y + 1);
    await editor.up(x + 1, y + 1);
    assert.equal(editor.map, before, 'a trembling hand');
    await editor.drag([x, y], [x + 30, y + 30]);
    const [prop, collider] = [editor.map.props[0], editor.map.colliders[0]];
    if (y === 50) assert.ok(prop.scaleX > 1.1 && prop.scaleY > 1.1, 'stretched');
    else if (y === -76) assert.ok(prop.scaleX === 1 && Math.abs(prop.rotation) > 0.2, 'turned');
    else assert.ok(collider.radius > 250, 'larger circle');
  }
});

test('with the grid on, points land on it unless a corner is close by', () => {
  // Corners everywhere, so that a guide or an edge is always near
  const polygons = Array.from({ length: 12 }, (_, i) => triangle([i * 90 + 5, i * 37 + 3], [i * 90 + 75, i * 37 + 9], [i * 90 + 41, i * 37 + 71]));
  const index = new EditorSpatialIndex(mapOf({ polygons }));
  const corners = polygons.flatMap(p => p.vertices);
  const snap = { ...DEFAULT_EDITOR_SNAP, snapToGrid: true, angleSnap: true };
  let byCorner = 0;
  for (let i = 0; i < 400; i++) {
    const x = (i * 71) % 1080, y = (i * 53) % 480;
    const at = index.snapPoint(x, y, 1, snap, { anchorPoint: { x: 7, y: 9 } });
    if (corners.some(c => Math.hypot(c.x - x, c.y - y) <= 10)) {
      byCorner++;
      assert.equal(at.indicator?.kind, 'vertex');
    } else {
      assert.deepEqual([at.x, at.y], [Math.round(x / 16) * 16, Math.round(y / 16) * 16]);
    }
  }
  assert.ok(byCorner > 5);
});

test('moved polygons snap by the grabbed corner, sceneries and markers only to the grid', async t => {
  const still = triangle([200, 0], [300, 0], [300, 100]);
  const moving = triangle([0, 0], [100, 0], [100, 100]);
  const snapping = { ...FREE, snapToVertices: true };
  const editor = await openEditor(t, mapOf({ polygons: [still, moving], props: [picture(600, 300, 50, 30)], spawnpoints: [spawn(607, 409)] }), 1, snapping);
  await editor.select({ polygons: [1] });
  await editor.drag([90, 10], [186, 13]);
  assert.ok(editor.map.polygons[1].vertices.some(v => v.x === 200 && v.y === 0), 'the grabbed corner meets its neighbour');
  assert.ok(editor.map.polygons[1].vertices.some(v => v.x === 100 && v.y === 0));

  await editor.act(() => editor.now.setSnap(() => DEFAULT_EDITOR_SNAP));
  await editor.select({ props: [0], spawns: [0] });
  await editor.drag([610, 305], [297, 4]);
  near(editor.map.props[0].x, 575 - 313, 'a picture stays where it is put, also beside a corner');
  near(editor.map.props[0].y, 285 - 301, 'a picture stays where it is put, also beside a corner');
  await editor.act(() => editor.now.undo());

  await editor.act(() => editor.now.setSnap(current => ({ ...current, ...FREE, snapToGrid: true })));
  await editor.drag([610, 305], [651, 335]);
  near(editor.map.props[0].x + 25, 640, 'middle of the scenery');
  near(editor.map.props[0].y + 15, 336, 'middle of the scenery');
  assert.deepEqual([editor.map.spawnpoints[0].x, editor.map.spawnpoints[0].y], [647, 445], 'the rest keeps its distance');
  await editor.select({ spawns: [0] });
  await editor.drag([647, 445], [670, 450]);
  assert.deepEqual([editor.map.spawnpoints[0].x, editor.map.spawnpoints[0].y], [672, 448], 'an object beside the grid gets onto it');

  // Two corners selected: the one under the pointer lands on the grid, not the first of the list
  await editor.tool('vertex');
  const [a, b] = [0, 1].map(vertexIndex => ({ polyIndex: 0, vertexIndex: vertexIndex as 0 | 1 | 2 }));
  const grabbed = still.vertices[1];
  await editor.select({ vertices: [a, b] });
  await editor.drag([grabbed.x, grabbed.y], [grabbed.x + 21, grabbed.y - 60]);
  const moved = editor.map.polygons[0].vertices[1];
  assert.deepEqual([moved.x % 16, moved.y % 16].map(Math.abs), [0, 0]);
});

test('a flat box survives 15 degree steps, and a ramp still follows them', async t => {
  for (const [mode, polygons] of [['rect', 2], ['spike', 1]] as const) {
    const editor = await openEditor(t, mapOf({}), 1, { ...FREE, angleSnap: true });
    await editor.tool('poly_shape');
    await editor.act(() => editor.now.setPlacement(current => ({ ...current, polyShapeMode: mode })));
    await editor.drag([0, 0], [200, 20]);
    assert.equal(editor.map.polygons.length, polygons, mode);
    const corners = editor.map.polygons.flatMap(p => p.vertices);
    near(Math.max(...corners.map(v => v.x)), 200, mode);
    near(Math.max(...corners.map(v => v.y)), 20, mode);
  }
  const editor = await openEditor(t, mapOf({}), 1, { ...FREE, angleSnap: true });
  await editor.tool('poly_shape');
  await editor.act(() => editor.now.setPlacement(current => ({ ...current, polyShapeMode: 'ramp' })));
  await editor.drag([0, 0], [200, 60]);
  const corners = editor.map.polygons.flatMap(p => p.vertices);
  const [w, h] = [Math.max(...corners.map(v => v.x)), Math.max(...corners.map(v => v.y))];
  near((Math.atan2(h, w) * 180) / Math.PI, 15, 'slope of the ramp');
});

test('shared corners move together, or alone when welding is off', async t => {
  const map = mapOf({ polygons: [triangle([0, 0], [100, 0], [0, 100]), triangle([100, 0], [100, 100], [0, 100])] });
  const at = (m: PmsMapData, x: number, y: number) => m.polygons.map(p => p.vertices.filter(v => v.x === x && v.y === y).length);
  for (const weldSharedVertices of [true, false]) {
    const editor = await openEditor(t, map, 1, { ...FREE, weldSharedVertices });
    await editor.tool('vertex');
    await editor.drag([97, 1], [147, 1]); // inside the first triangle, three units beside the shared corner
    assert.deepEqual(at(editor.map, 150, 0), weldSharedVertices ? [1, 1] : [1, 0]);
    assert.deepEqual(at(editor.map, 100, 0), weldSharedVertices ? [0, 0] : [0, 1]);
  }
});

test('a scenery over the whole map can be clicked and boxed, and lets everything on it be taken first', () => {
  const map = mapOf({ props: [picture(0, 0, 100, 100, { x: -6000, y: -6000, scaleX: 120, scaleY: 120, level: 2 }), picture(0, 0, 80, 80, { level: 0 })], polygons: [triangle([500, 0], [600, 0], [600, 100])] });
  const index = new EditorSpatialIndex(map);
  const hits = (x: number, y: number) => index.pickObjectsAtPoint(x, y, 1, LAYERS, DEFAULT_EDITOR_LOCKS).map(hit => `${hit.kind} ${hit.index}`);
  assert.deepEqual(hits(3000, 3000), ['prop 0']);
  assert.deepEqual(hits(0, 0), ['prop 1', 'prop 0']);
  assert.deepEqual(hits(590, 20), ['polygon 0', 'prop 0']);
  assert.deepEqual(hits(7000, 0), []);
  assert.deepEqual(index.selectInBox(2000, 2000, 2100, 2100, LAYERS, DEFAULT_EDITOR_LOCKS).props, [0]);
});

test('a lasso takes a scenery it crosses, but not a large one all around it', () => {
  const map = mapOf({ props: [picture(0, 0, 900, 40)], polygons: [triangle([-400, 500], [400, 500], [0, 1300])] });
  const index = new EditorSpatialIndex(map);
  const lasso = (x: number, y: number, w: number, h: number) =>
    index.selectInLasso([{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }], LAYERS, DEFAULT_EDITOR_LOCKS);
  assert.deepEqual(lasso(200, -100, 60, 200).props, [0], 'across the plank beside its middle');
  assert.deepEqual(lasso(200, -100, 60, 60).props, [], 'above it');
  assert.deepEqual(lasso(200, -8, 30, 16).props, [], 'inside it');
  assert.deepEqual(lasso(-40, 560, 60, 60).polygons, [], 'inside a large polygon');
  assert.deepEqual(lasso(-40, 450, 60, 100).polygons, [0], 'across its edge');
});

test('the brush circle follows the pointer while painting', async t => {
  for (const tool of ['color_brush', 'light'] as const) {
    const editor = await openEditor(t, mapOf({ polygons: [triangle([0, 0], [100, 0], [100, 100])] }), 1);
    await editor.tool(tool);
    await editor.move(0, 0);
    await editor.down(0, 0);
    await editor.move(80, 40);
    assert.deepEqual(editor.now.cursor.get(), { x: 80, y: 40 });
    await editor.up(80, 40);
  }
});

test('Escape while the button is held drops the drag, whatever it does, and the release adds nothing', async t => {
  const ground = triangle([0, 0], [100, 0], [100, 100]);
  for (const tool of ['select', 'poly_laser', 'poly_shape', 'color_brush', 'lasso'] as const) {
    for (const drop of [true, false]) {
      const editor = await openEditor(t, mapOf({ polygons: [ground] }), 1);
      await editor.select({ polygons: [0] });
      await editor.tool(tool);
      await editor.act(() => editor.now.setPlacement(now => ({ ...now, polyShapeMode: 'rect', strokeMode: 'course' })));
      await editor.act(() => editor.now.setBrush(now => ({ ...now, color: { r: 200, g: 10, b: 10, a: 255 } })));
      const before = editor.map, start: [number, number] = tool === 'lasso' ? [250, -50] : [80, 40];
      await editor.down(...start);
      for (const [x, y] of [[300, 40], [600, 80], [600, 400]]) await editor.move(x, y);
      if (drop) await editor.key('Escape');
      await editor.move(700, 400);
      await editor.up(700, 400);
      if (drop) {
        assert.equal(editor.map, before, tool);
        assert.deepEqual(editor.selection.polygons, [0], tool);
        assert.deepEqual([editor.now.snapshot!.undoStack.length, editor.map.polygons.length], [0, 1], tool);
      } else {
        assert.ok(tool === 'lasso' ? !editor.selection.polygons.length : editor.map !== before, `${tool} without Escape`);
      }
    }
  }
});

test('a handle pressed a few pixels beside it does not make the size jump', async t => {
  const zoom = 0.5, beside = 14; // 7 px outside
  for (const more of [{}, { rotation: Math.PI / 2 }, { scaleX: -1 }]) {
    const prop = { ...picture(0, 0, 200, 100), ...more };
    const editor = await openEditor(t, mapOf({ props: [prop] }), zoom);
    await editor.select({ props: [0] });
    const box = editor.now.selectionSummary.bounds!;
    await editor.down(box.right + beside, (box.top + box.bottom) / 2);
    await editor.move(box.right + beside + 6, (box.top + box.bottom) / 2);
    const after = editor.now.selectionSummary.bounds!;
    near(after.right, box.right + 6, `${JSON.stringify(more)}: the side goes with the pointer`);
    near(after.left, box.left, 'the other side stays');
    await editor.up(0, 0);
  }
  const editor = await openEditor(t, mapOf({ polygons: [triangle([0, 0], [200, 0], [200, 200]), triangle([300, 0], [400, 0], [400, 200])] }), zoom);
  await editor.select({ polygons: [0, 1] });
  await editor.down(400 + beside, 200 + beside);
  await editor.move(400 + beside + 100, 200 + beside + 50);
  const box = editor.now.selectionSummary.bounds!;
  near(box.right, 500, 'corner of a selection');
  near(box.bottom, 250, 'corner of a selection');
});

/** plank.png with an empty left half */
function halfEmpty(t: TestContext) {
  const picture = { rows: ['0011', '0011'], transparent: 0 };
  registerVirtualAsset('scenery-gfx', 'plank.png', gif(4, 2, [picture, { ...picture, rows: ['0022', '0022'] }]) as Uint8Array<ArrayBuffer>, 'image/gif');
  t.after(() => clearVirtualAssets('plank.png'));
}

test('a click on the empty part of a picture takes what is seen through it, and the picture stays in reach', async t => {
  halfEmpty(t);
  // A tree of 400 × 400 in front of ground and of a small box
  const editor = await openEditor(t, mapOf({
    polygons: [triangle([-600, -600], [600, -600], [0, 900])], props: [picture(-120, 0, 60, 60, { level: 0 }), picture(0, 0, 400, 400, { level: 2 })],
  }), 1);
  const taken = () => [editor.selection.polygons, editor.selection.props];
  // The pointer over it reads the picture
  await editor.move(-50, 100);
  await settle(20);
  await editor.click(100, 100);
  assert.deepEqual(taken(), [[], [1]], 'its filled part');
  await editor.select({});
  await editor.click(-50, 100);
  assert.deepEqual(taken(), [[0], []], 'the ground behind the empty part');
  await editor.click(-50, 100);
  assert.deepEqual(taken(), [[], [1]], 'the same place again');
  await editor.click(-50, 100);
  assert.deepEqual(taken(), [[0], []]);
  await editor.select({});
  await editor.click(-50, 100, { altKey: true });
  assert.deepEqual(taken(), [[], [1]], 'Alt goes to the picture at once');
  await editor.click(-50, 100, { altKey: true });
  assert.deepEqual(taken(), [[], []], 'and takes it out again');

  // A selected picture is still dragged by its empty part, and a click there goes to what is behind
  await editor.select({ props: [1] });
  await editor.drag([-50, 100], [-40, 100]);
  assert.equal(editor.map.props[1].x, -190);
  assert.deepEqual(editor.map.polygons[0].vertices.map(v => v.x).sort((a, b) => a - b), [-600, 0, 600]);
  await editor.click(-50, 100);
  assert.deepEqual(taken(), [[0], []]);
  // Nothing else there: the picture is taken as before
  const alone = await openEditor(t, mapOf({ props: [picture(0, 0, 400, 400)] }), 1);
  await alone.click(-50, 100);
  assert.deepEqual(alone.selection.props, [0]);
});

const xs = (map: PmsMapData, i: number) => map.polygons[i].vertices.map(v => [v.x, v.y]);
const SNAP = { snapToVertices: true, weldSharedVertices: true };

test('any corner of moved ground catches a corner of the ground that stays', async t => {
  // The press is far from the corner that meets the other piece
  const standing = triangle([0, 0], [100, 0], [100, 100]), moved = triangle([300, 0], [600, 0], [600, 300]);
  const editor = await openEditor(t, mapOf({ polygons: [standing, moved] }), 1, { ...FREE, ...SNAP });
  await editor.select({ polygons: [1] });
  await editor.down(580, 200);
  await editor.move(500, 200);
  assert.deepEqual(xs(editor.map, 1), [[220, 0], [520, 0], [520, 300]], 'nothing near');
  await editor.move(386, 205);
  assert.deepEqual(xs(editor.map, 1), [[100, 0], [400, 0], [400, 300]], 'the left corner caught, 6 units before it');
  await editor.up(386, 205);
  assert.equal(editor.steps, 1);
  assert.deepEqual(xs(editor.map, 0), [[0, 0], [100, 0], [100, 100]]);

  // From where it now touches it can be moved by a little, and with the switch off nothing catches
  await editor.drag([390, 200], [394, 200]);
  assert.equal(editor.map.polygons[1].vertices[0].x, 104);
  await editor.act(() => { editor.now.undo(); editor.now.undo(); });
  await editor.act(() => editor.now.setSnap(now => ({ ...now, snapToVertices: false })));
  await editor.select({ polygons: [1] });
  await editor.drag([580, 200], [386, 205]);
  assert.equal(editor.map.polygons[1].vertices[0].x, 106);
});

test('when one corner has met, the others that all but fit are closed too, and no polygon is flattened', async t => {
  // Two halves of a box, the right one 1 unit too high, with a thin polygon that hangs on its corner
  const left = [triangle([0, 0], [100, 0], [0, 100]), triangle([100, 0], [100, 100], [0, 100])];
  const right = [triangle([300, 0], [400, 0], [300, 101]), triangle([400, 0], [400, 100], [300, 101])];
  const editor = await openEditor(t, mapOf({ polygons: [...left, ...right] }), 1, { ...FREE, ...SNAP });
  await editor.select({ polygons: [2, 3] });
  await editor.drag([310, 5], [113, 8]);
  assert.deepEqual([xs(editor.map, 2), xs(editor.map, 3)], [[[100, 0], [200, 0], [100, 100]], [[200, 0], [200, 100], [100, 100]]], 'both pieces share both corners');
  assert.equal(editor.steps, 1);

  const kept = await openEditor(t, mapOf({ polygons: [...left, triangle([300, 0], [400, 0], [300, 1.5])] }), 1, { ...FREE, ...SNAP });
  await kept.select({ polygons: [2] });
  await kept.drag([310, 0.5], [112, 0.5]);
  assert.deepEqual(xs(kept.map, 2), [[100, 0], [200, 0], [100, 1.5]], 'a corner shared already is not taken twice');
});

test('corners of the moved piece that lie on each other but for a hair go to the same place', async t => {
  // The two moved triangles share a corner that was rounded differently in each: 300 and 300.3
  const standing = triangle([0, 0], [100, 0], [0, 100]);
  const editor = await openEditor(t, mapOf({ polygons: [standing, triangle([300, 0], [400, 0], [400, 100]), triangle([300.3, 0.2], [400, 100], [300, 101])] }), 1, { ...FREE, ...SNAP });
  await editor.select({ polygons: [1, 2] });
  await editor.drag([390, 10], [191, 10]);
  assert.deepEqual([xs(editor.map, 1)[0], xs(editor.map, 2)[0]], [[100, 0], [100, 0]], 'no seam opens between them');

  // The same distance inside one polygon stays, or the polygon would be flat
  const thin = await openEditor(t, mapOf({ polygons: [standing, triangle([300, 0], [400, 0], [300, 0.4])] }), 1, { ...FREE, ...SNAP });
  await thin.select({ polygons: [1] });
  await thin.drag([380, 0.05], [181, 0.05]);
  assert.deepEqual(xs(thin.map, 1), [[100, 0], [200, 0], [100, 0.4]].map(([x, y]) => [x, y]));
});

test('a broken corner far outside does not stop the search for corners that meet', async t => {
  const editor = await openEditor(t, mapOf({ polygons: [triangle([0, 0], [1e20, 0], [0, 1e20]), triangle([300, 0], [400, 0], [300, 100])] }), 1, { ...FREE, ...SNAP });
  await editor.select({ polygons: [1] });
  await editor.drag([380, 10], [84, 10]);
  assert.deepEqual(xs(editor.map, 1)[0], [0, 0]);
});
