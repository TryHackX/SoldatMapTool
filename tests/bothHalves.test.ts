import { all, click, get, render, type } from './dom';
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { createElement } from 'react';
import { circle, FREE, mapOf, openEditor, picture, spawn, triangle } from './openEditor';
import { EditorSymmetryModal } from '../src/client/editor/components/EditorSymmetryModal';
import { renderEditorOverlay } from '../src/client/editor/EditorOverlayPainter';
import { deleteSelection, EditorDocument, emptySelection, reorderSelectedPolygons, reorderSelectedProps, toggleWaypointConnection, translateSelection } from '../src/client/editor/EditorDocument';
import { ORDER_STEPS } from '../src/client/editor/choiceHistory';
import { DEFAULT_EDITOR_LOCKS } from '../src/client/editor/types';
import { subdividePolygons } from '../src/shared/terrainGenerator';
import { compareHalves, cutAtAxis, editBothHalves, likelyAxis } from '../src/shared/bothHalves';
import { makeQuadPolys } from '../src/shared/emptyMap';
import { imagePoint, uprightAxis, type HalvesMirror } from '../src/shared/mirrorAxis';
import { hasInwardNormals, prepareMapForSave } from '../src/shared/pmsCompiler';
import { computePropAabb, parsePmsFull, serializePms, type PmsMapData, type PmsPolygon, type PmsProp, type PmsWaypoint } from '../src/shared/pmsParser';
import { mirrorScenery, propSide, symmetrizeMap } from '../src/shared/symmetrizeMap';

type Chosen = Partial<ReturnType<typeof emptySelection>>;
const UPRIGHT: HalvesMirror = { ...uprightAxis(0), swapTeams: true };
const AXES: HalvesMirror[] = [UPRIGHT, { kind: 'level', x: 0, y: 0, swapTeams: true }, { kind: 'turn', x: 0, y: 0, swapTeams: true }];
const point = (x: number, y: number, connections: number[] = [], more: Partial<PmsWaypoint> = {}): PmsWaypoint => ({ index: 0, id: 0, active: true, x, y,
  left: false, right: true, up: false, down: false, jetpack: false, pathNum: 1, action: 0, connections, ...more });

/** One half of a map, with something of every kind; `symmetrizeMap` makes the other one. */
function half(): PmsMapData {
  const map = mapOf({
    polygons: [...makeQuadPolys(-400, -200, -200, -160, { polyType: 10 }), triangle([-150, -90], [-60, -90], [-60, -40])],
    props: [picture(-300, -240, 40, 60, { rotation: 0.2 }), picture(-120, -120, 30, 30)],
    spawnpoints: [spawn(-350, -230, 1), spawn(-250, -230, 5), spawn(-100, -120, 8)],
    colliders: [circle(-220, -260, 30)],
  });
  map.waypoints = [point(-300, -220, [2]), point(-200, -210, [])].map((w, i) => ({ ...w, index: i + 1, id: i + 1 }));
  return map;
}
const whole = (mirror: HalvesMirror) => parsePmsFull(serializePms(symmetrizeMap(half(), { axis: mirror, side: 'left', swapTeams: mirror.swapTeams })!.map));
const lonely = (map: PmsMapData, mirror: HalvesMirror) => Object.values(compareHalves(map, mirror).alone).flat().length;
const corners = (poly: PmsPolygon) => poly.vertices.map(({ x, y }) => [Math.round(x), Math.round(y)]);
const middle = (p: PmsProp) => { const b = computePropAabb(p); return [Math.round((b.left + b.right) / 2), Math.round((b.top + b.bottom) / 2)]; };
const places = (map: PmsMapData) => map.props.map(middle).sort(([a], [b]) => a - b);
const has = (map: PmsMapData, wanted: [number, number][]) =>
  map.polygons.some((poly) => { const found = corners(poly); return wanted.every(([x, y]) => found.some((c) => c[0] === x && c[1] === y)); });

/** A document that edits both halves, with the edits the editor makes. */
function document(map: PmsMapData, mirror = UPRIGHT) {
  const doc = new EditorDocument({ map });
  doc.setMirror(mirror);
  const select = (part: Chosen) => ({ ...emptySelection(), ...part });
  return {
    doc,
    get map() { return doc.getSnapshot().map; },
    get selection() { return doc.getSnapshot().selection; },
    get steps() { return doc.getSnapshot().undoStack.length; },
    edit: (change: (map: PmsMapData) => PmsMapData, near?: { x: number; y: number }) => doc.commit({ label: 'move_selection', nextMap: change(doc.getSnapshot().map), near }).map,
    move: (part: Chosen, dx: number, dy: number, near?: { x: number; y: number }) => {
      doc.setSelection(select(part));
      return doc.commit({ label: 'move_selection', nextMap: translateSelection(doc.getSnapshot().map, select(part), dx, dy), nextSelection: select(part), near }).map;
    },
  };
}

test('every kind of object takes its counterpart along, about an upright and a level axis and in a map turned by 180°', () => {
  for (const mirror of AXES) {
    const map = whole(mirror), work = document(map, mirror);
    assert.equal(lonely(map, mirror), 0, mirror.kind);
    const image = (x: number, y: number) => { const p = imagePoint(mirror, { x, y }); return [Math.round(p.x), Math.round(p.y)]; };
    work.move({ polygons: [2], props: [0], spawns: [0], colliders: [0], waypoints: [0] }, -13, 21);
    assert.ok(has(work.map, [image(-163, -69), image(-73, -69), image(-73, -19)] as [number, number][]), 'polygon');
    assert.ok(work.map.props.some((p) => String(middle(p)) === String(image(...(middle(work.map.props[0]) as [number, number])))), 'scenery');
    assert.deepEqual(middle(work.map.props[0]), middle(map.props[0]).map((v, i) => v + [-13, 21][i]));
    assert.deepEqual(work.map.spawnpoints.filter((s) => s.team === 2).map((s) => [s.x, s.y]), [image(-363, -209)], 'the start of the other team');
    assert.ok(work.map.colliders.some((c) => String([c.x, c.y]) === String(image(-233, -239))), 'collider');
    assert.ok(work.map.waypoints.some((w) => w.pathNum === 2 && String([w.x, w.y]) === String(image(-313, -199))), 'bot point');
    assert.equal(lonely(work.map, mirror), 0, mirror.kind);
    assert.equal(work.steps, 1);
    // What was not touched is the very same object, and the map can be saved
    assert.equal(work.map.polygons.filter((poly) => map.polygons.includes(poly)).length, map.polygons.length - 2);
    assert.ok(work.map.polygons.every((poly) => hasInwardNormals(poly)));
    assert.equal(parsePmsFull(serializePms(prepareMapForSave(work.map, { geometryDirty: true }))).parseWarnings.length, 0);
    assert.equal(work.doc.undo().map, map);
  }
});

test('a corner, a colour, a texture and a type go to the other half, teams swapped, and what differs there stays', () => {
  const base = whole(UPRIGHT), twin = base.polygons.findIndex((poly) => corners(poly).every(([x]) => x >= 60 && x <= 150));
  // The other half has a texture of its own and one colour more
  const map = { ...base, polygons: base.polygons.map((poly, i) => (i !== twin ? poly : { ...poly,
    vertices: poly.vertices.map((v, k) => ({ ...v, u: v.u + 7, ...(k === 0 && { color: { r: 1, g: 2, b: 3, a: 255 } }) })) as PmsPolygon['vertices'] })) };
  assert.deepEqual([compareHalves(base, UPRIGHT).different, compareHalves(map, UPRIGHT).different], [0, 1]);
  const work = document(map), before = map.polygons[2].vertices[1];
  const change = (part: Partial<typeof before>) => work.edit((now) => ({ ...now, polygons: now.polygons.map((poly, i) => (i !== 2 ? poly
    : { ...poly, vertices: poly.vertices.map((v, k) => (k === 1 ? { ...v, ...part } : v)) as PmsPolygon['vertices'] })) }));
  const at = map.polygons[twin].vertices.findIndex((v) => v.x === -before.x && v.y === before.y), here = () => work.map.polygons[twin].vertices[at];
  change({ color: { r: 200, g: 100, b: 50, a: 90 } });
  assert.deepEqual(here().color, { r: 200, g: 100, b: 50, a: 90 });
  assert.equal(work.map.polygons[twin].raw, map.polygons[twin].raw, 'a colour leaves the edges of the file alone');
  change({ u: before.u + 0.25, v: before.v + 0.5 });
  assert.ok(Math.abs(here().u - (map.polygons[twin].vertices[at].u - 0.25)) < 1e-6 && Math.abs(here().v - (map.polygons[twin].vertices[at].v + 0.5)) < 1e-6);
  assert.deepEqual(work.map.polygons[twin].vertices[0].color, { r: 1, g: 2, b: 3, a: 255 }, 'the colour that differed is still there');
  work.move({ vertices: [{ polyIndex: 2, vertexIndex: 1 }] }, 5, -12);
  assert.deepEqual([here().x, here().y], [-before.x - 5, before.y - 12]);
  assert.ok(hasInwardNormals(work.map.polygons[twin]));

  const typed = work.edit((now) => ({ ...now, polygons: now.polygons.map((poly, i) => (i === 0 ? { ...poly, polyType: 11, raw: undefined } : poly)) }));
  assert.deepEqual(typed.polygons.map((poly) => poly.polyType).filter((type) => type > 9).sort(), [10, 11, 12, 13]);
});

test('what is new gets its image, what is deleted goes on both halves, and links of the bots are made and cut on both', () => {
  const work = document(whole(UPRIGHT));
  const count = (map: PmsMapData) => [map.polygons.length, map.props.length, map.spawnpoints.length, map.colliders.length, map.waypoints.length];
  assert.deepEqual(count(work.map), [6, 4, 6, 2, 4]);
  work.edit((map) => ({ ...map, polygons: [...map.polygons, triangle([-90, 0], [-40, 0], [-40, 30])], spawnpoints: [...map.spawnpoints, spawn(-90, -20, 3, 6)] }));
  assert.deepEqual(count(work.map), [8, 4, 8, 2, 4]);
  assert.ok(has(work.map, [[90, 0], [40, 0], [40, 30]]));
  assert.deepEqual([work.map.spawnpoints[7].x, work.map.spawnpoints[7].team, work.map.spawnpoints[7].index], [90, 4, 7]);

  const links = () => work.map.waypoints.map((w) => [w.x, w.connections.map((c) => work.map.waypoints[c - 1].x)]);
  assert.deepEqual(links(), [[-300, [-200]], [-200, []], [300, [200]], [200, []]]);
  work.edit((map) => toggleWaypointConnection(map, 1, 0));
  assert.deepEqual(links().map(([, to]) => to), [[-200], [-300], [200], [300]]);
  work.edit((map) => toggleWaypointConnection(map, 0, 1));
  assert.deepEqual(links().map(([, to]) => to), [[], [-300], [], [300]]);
  // A new point linked from an old one, then the old one goes
  work.edit((map) => ({ ...map, waypoints: [...map.waypoints.map((w, i) => (i === 0 ? { ...w, connections: [5] } : w)), { ...point(-120, -100), index: 5, id: 5 }] }));
  assert.deepEqual(links(), [[-300, [-120]], [-200, [-300]], [300, [120]], [200, [300]], [-120, []], [120, []]]);
  work.edit((map) => deleteSelection(map, { ...emptySelection(), polygons: [2], props: [0], spawns: [1], waypoints: [0] }));
  assert.deepEqual(count(work.map), [6, 2, 6, 2, 4]);
  assert.deepEqual(links(), [[-200, []], [200, []], [-120, []], [120, []]]);
  assert.deepEqual(work.map.spawnpoints.filter((s) => [5, 6].includes(s.team)), [], 'both flags are gone');
  assert.equal(lonely(work.map, UPRIGHT), 0);
});

test('what lies on the axis is there once: pushed onto it two become one, pulled off it one becomes two', () => {
  const map = mapOf({ props: [picture(-100, 0, 40, 40), picture(100, 0, 40, 40)], spawnpoints: [spawn(0, 0, 8), spawn(-60, 0, 5, 1), spawn(60, 0, 6, 2)], colliders: [circle(0, 50, 20)] });
  map.waypoints = [point(-80, 0, [2]), point(0, 0, [], { right: false }), point(80, 0, [2], { left: true, right: false, pathNum: 2 })].map((w, i) => ({ ...w, index: i + 1, id: i + 1 }));
  const work = document(map);
  work.move({ props: [0] }, 100, 0);
  assert.deepEqual(places(work.map), [[0, 0]]);
  assert.deepEqual(work.selection.props, [0], 'the picture that was moved stays selected');
  work.move({ props: [0] }, 0, 30);
  assert.deepEqual(places(work.map), [[0, 30]]);
  work.move({ props: [0] }, 70, 0);
  assert.deepEqual(places(work.map), [[-70, 30], [70, 30]]);
  // Across the axis both change sides
  work.move({ props: [0] }, -120, 0);
  assert.deepEqual(places(work.map), [[-50, 30], [50, 30]]);

  work.move({ spawns: [0], colliders: [0], waypoints: [1] }, -20, 0);
  assert.deepEqual([work.map.spawnpoints.filter((s) => s.team === 8).map((s) => s.x), work.map.colliders.map((c) => c.x)], [[-20, 20], [-20, 20]]);
  assert.deepEqual(work.map.waypoints.map((w) => [w.x, w.connections.map((c) => work.map.waypoints[c - 1].x).sort((a, b) => a - b)]).sort(([a], [b]) => Number(a) - Number(b)),
    [[-80, [-20, 20]], [-20, []], [20, []], [80, [-20, 20]]], 'both send the bots to both');
  // A flag on the axis is no flag of the other team
  work.move({ spawns: [work.map.spawnpoints.findIndex((s) => s.team === 5)] }, 60, 0);
  assert.deepEqual(work.map.spawnpoints.filter((s) => s.team > 4 && s.team < 7).map((s) => [s.team, s.x]).sort(), [[5, 0], [6, 0]]);
});

test('terrain at the axis: a shared corner slides along it, a polygon across it stays its own image, a polygon moved as a whole keeps its shape', () => {
  const left = triangle([-100, 0], [0, 0], [0, 50]), right = triangle([100, 0], [0, 50], [0, 0]), roof = triangle([-80, -60], [80, -60], [0, -20]);
  const work = document(mapOf({ polygons: [left, right, roof] }));
  assert.equal(lonely(work.map, UPRIGHT), 0);
  const top = (poly: PmsPolygon) => poly.vertices.findIndex((v) => v.x === 0 && v.y === 0);
  work.move({ vertices: [{ polyIndex: 0, vertexIndex: top(left) as 0 }, { polyIndex: 1, vertexIndex: top(right) as 0 }] }, 12, -9);
  assert.ok(has(work.map, [[-100, 0], [0, -9], [0, 50]]) && has(work.map, [[100, 0], [0, -9], [0, 50]]));

  const side = work.map.polygons[2].vertices.findIndex((v) => v.x === 80) as 0;
  work.move({ vertices: [{ polyIndex: 2, vertexIndex: side }] }, 25, 5);
  assert.deepEqual(corners(work.map.polygons[2]).sort(), [[-105, -55], [0, -20], [105, -55]].sort());
  work.move({ polygons: [2] }, 30, -10);
  assert.deepEqual(corners(work.map.polygons[2]).sort(), [[-105, -65], [0, -30], [105, -65]].sort(), 'it only moves along the axis');

  work.move({ polygons: [0] }, -20, 0);
  assert.ok(has(work.map, [[-120, 0], [-20, -9], [-20, 50]]) && has(work.map, [[120, 0], [20, -9], [20, 50]]));
});

test('all corners of a polygon at the axis are moved and take the corners that are joined with them along on their own half', () => {
  const map = symmetrizeMap(mapOf({ polygons: makeQuadPolys(-100, 0, 0, 50) }), { axis: UPRIGHT, side: 'left' })!.map;
  for (const side of [-1, 1]) for (const near of [undefined, { x: side * 60, y: 20 }]) {
    const work = document(map), polyIndex = map.polygons.findIndex((poly) => poly.vertices.every((v) => v.x * side >= 0));
    const chosen = { ...emptySelection(), vertices: ([0, 1, 2] as const).map((vertexIndex) => ({ polyIndex, vertexIndex })) };
    const after = work.doc.commit({ label: 'move_selection', nextMap: translateSelection(map, chosen, side * 20, -5, { weldSharedVertices: true }), nextSelection: chosen, near }).map;
    assert.equal(lonely(after, UPRIGHT), 0);
    // Two triangles on each half, and the side they share is still one
    const places = new Set(after.polygons.flatMap((poly) => corners(poly).map(String)));
    assert.equal(places.size, 8, `${side} ${near?.x}: ${[...places].join(' ')}`);
    assert.ok([...places].every((at) => Math.abs(Number(at.split(',')[0])) >= 20 || at.startsWith('0,')));
  }
});

test('with both halves selected the half that was pressed leads, otherwise the left one', () => {
  for (const [near, moved] of [[{ x: 90, y: 0 }, [[-110, 0], [110, 0]]], [{ x: -90, y: 0 }, [[-90, 0], [90, 0]]], [undefined, [[-90, 0], [90, 0]]]] as const) {
    const work = document(mapOf({ props: [picture(-100, 0, 40, 40), picture(100, 0, 40, 40)] }));
    work.move({ props: [0, 1] }, 10, 0, near);
    assert.deepEqual(places(work.map), moved);
    assert.deepEqual(work.selection.props, [0, 1]);
  }
});

test('an object without a counterpart is changed alone, and one that is put where its image already lies pairs with it', () => {
  const work = document(mapOf({ polygons: [triangle([-90, 0], [30, 0], [30, 40]), triangle([200, 0], [260, 0], [260, 40])], props: [picture(120, 0, 40, 40)] }));
  const { alone, across } = compareHalves(work.map, UPRIGHT);
  assert.deepEqual([alone.polygons, alone.props, across], [[0, 1], [0], [0]]);
  work.move({ polygons: [0], props: [0] }, 5, 5);
  assert.deepEqual([work.map.polygons.length, work.map.props.length], [2, 1]);
  work.edit((map) => ({ ...map, props: [...map.props, picture(-125, 5, 40, 40, { index: 1 })] }));
  assert.equal(work.map.props.length, 2, 'the picture on the right is its image');
  work.move({ props: [1] }, -20, 0);
  assert.deepEqual(places(work.map), [[-145, 5], [145, 5]]);

  // Cut at the axis the map covers the same ground, and each part lies on one side
  const cut = cutAtAxis(work.map, UPRIGHT), area = (map: PmsMapData) => map.polygons.reduce((sum, { vertices: [a, b, c] }) => sum + Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)), 0);
  assert.ok(Math.abs(area(cut) - area(work.map)) < 1e-6 && cut.polygons.length > 2);
  assert.deepEqual(compareHalves(cut, UPRIGHT).across, []);
});

test('the order in which things are drawn is the same on both halves', () => {
  const at = [-300, -200, -100];
  const map = mirrorScenery(mapOf({ props: at.map((x, index) => picture(x, 0, 150, 40, { index })) }), UPRIGHT, 'left');
  const sides = (props: PmsProp[]) => (['left', 'right'] as const).map((side) => props.filter((p) => propSide(p, UPRIGHT) === side).map((p) => Math.abs(middle(p)[0])));
  for (const direction of ['front', 'back', 'forward', 'backward'] as const) for (const i of [0, 1, 2, 4]) {
    const work = document(map), made = reorderSelectedProps(map, [i], direction);
    const next = work.doc.commit({ label: ORDER_STEPS[direction], nextMap: made.nextMap, nextSelection: { ...emptySelection(), props: made.nextSelectedProps } });
    const [left, right] = sides(next.map.props);
    assert.deepEqual(left, right, `${direction} ${i}`);
    assert.deepEqual(sides(made.nextMap.props)[i < 3 ? 0 : 1], left, 'the half that was edited is as it was asked for');
    assert.deepEqual(next.selection.props.map((k) => middle(next.map.props[k])), [middle(map.props[i])]);
  }
  const polygons = at.flatMap((x) => [triangle([x, 0], [x + 90, 0], [x, 50]), triangle([-x, 0], [-x, 50], [-x - 90, 0])]), work = document(mapOf({ polygons }));
  const front = work.edit((now) => reorderSelectedPolygons(now, [0], 'front').nextMap);
  assert.deepEqual(front.polygons.slice(-2).map((poly) => Math.abs(poly.vertices[0].x)), [300, 300]);
});

test('a drag is one step for both halves, going back to the start leaves none, and the editing of both halves survives undo', () => {
  const work = document(whole(UPRIGHT)), start = work.map, chosen = { ...emptySelection(), polygons: [0, 1], props: [1] };
  work.doc.setSelection(chosen);
  const frame = (dx: number, id = 'move_1797000000000') => work.doc.commit({ label: 'move_selection', nextMap: translateSelection(start, chosen, dx, 0), nextSelection: chosen, transactionId: id, fromStart: true });
  for (const dx of [10, 180, 420, 30]) assert.equal(lonely(frame(dx).map, UPRIGHT), 0);
  assert.deepEqual([work.steps, work.map.polygons.length, work.map.props.length], [1, 6, 4]);
  assert.ok(has(work.map, [[-370, -200], [-170, -200]]) && has(work.map, [[370, -200], [170, -200]]));
  const once = work.map;
  // Keys go on from the last state
  for (let i = 0; i < 3; i++) work.doc.commit({ label: 'nudge_selection', nextMap: translateSelection(work.map, work.selection, 0, 1), nextSelection: work.selection, transactionId: 'arrow_nudge' });
  assert.equal(work.steps, 2);
  assert.ok(has(work.map, [[-370, -197], [-170, -197]]) && has(work.map, [[370, -197], [170, -197]]));
  assert.equal(work.doc.undo().map, once);
  assert.equal(work.doc.undo().map, start);
  assert.equal(frame(25, 'move_1797000000001').undoStack.length, 1);
  assert.equal(frame(0, 'move_1797000000001').undoStack.length, 0);
  assert.equal(work.map, start);
  work.move({ props: [1] }, 0, 9);
  work.doc.undo();
  work.doc.redo();
  assert.deepEqual(work.doc.getSnapshot().mirror, UPRIGHT);
  work.move({ props: [1] }, 0, 9);
  assert.equal(lonely(work.map, UPRIGHT), 0);
});

test('an edit that names no object does nothing on the other half', () => {
  const map = whole(UPRIGHT);
  assert.equal(editBothHalves(map, { ...map, mapName: 'other' }, UPRIGHT), undefined);
  assert.equal(editBothHalves(map, map, UPRIGHT), undefined);
});

test('one half can be made the image of the other about every axis, and the window finds the axis again', () => {
  for (const mirror of AXES) for (const side of ['left', 'right'] as const) {
    const lopsided = { ...half(), polygons: [...makeQuadPolys(-300, -150, 260, 170), ...half().polygons], spawnpoints: [spawn(-90, -100, 1), spawn(80, 90, 1, 1), spawn(40, -80, 5, 2)] };
    const { map } = symmetrizeMap(lopsided, { axis: mirror, side })!;
    assert.equal(lonely(map, mirror), 0, `${mirror.kind} ${side}`);
    assert.deepEqual([map.waypoints, map.polygons, map.spawnpoints].map((list) => list.length > 1), [side === 'left', true, true]);
  }
  for (const { swapTeams: _, ...axis } of AXES) assert.equal(likelyAxis(whole({ ...axis, swapTeams: true }))?.kind, axis.kind);
  assert.equal(likelyAxis(half()), undefined);
});

/** The editor with the editing of both halves on */
async function bothHalves(t: TestContext, map: PmsMapData, ...more: [number?, Parameters<typeof openEditor>[3]?]) {
  const editor = await openEditor(t, map, ...more);
  await editor.act(() => editor.now.setMirror(UPRIGHT));
  return editor;
}

test('in the editor a drawn polygon, a start, a collider dragged to its size and a stamp appear on the other half', async (t) => {
  const editor = await bothHalves(t, mapOf({}));
  await editor.tool('poly_tri');
  for (const [x, y] of [[-200, 0], [-100, 0], [-100, 60]] as const) await editor.click(x, y);
  assert.deepEqual([editor.map.polygons.length, editor.steps], [2, 1]);
  assert.ok(has(editor.map, [[200, 0], [100, 0], [100, 60]]));
  await editor.act(() => editor.now.setPlacement((now) => ({ ...now, spawnTeam: 6 })));
  await editor.tool('spawn');
  await editor.click(-150, -30);
  assert.deepEqual(editor.map.spawnpoints.map((s) => [s.team, s.x]), [[6, -150], [5, 150]]);
  await editor.tool('collider');
  await editor.drag([-300, 0], [-300, 45]);
  assert.deepEqual(editor.map.colliders.map((c) => [c.x, c.radius]), [[-300, 90], [300, 90]]);
  assert.equal(editor.steps, 3);
  await editor.act(() => editor.now.undo());
  assert.equal(editor.map.colliders.length, 0);
});

test('a counterpart on a locked layer is neither moved, reordered nor deleted, and the editor says so once', async (t) => {
  const pair = [picture(-300, 0, 40, 40), picture(300, 0, 40, 40, { index: 1, level: 2 }), picture(-100, 0, 40, 40, { index: 2 }), picture(100, 0, 40, 40, { index: 3 })];
  const editor = await bothHalves(t, mapOf({ props: pair }));
  await editor.act(() => editor.now.setLocks({ ...DEFAULT_EDITOR_LOCKS, sceneryFront: true }));
  const told = () => editor.said.filter((text) => /other half lies on a locked layer.*Front scenery/.test(text)).length;
  await editor.select({ props: [0] });
  await editor.drag([-300, 0], [-300, 50]);
  assert.deepEqual([editor.map.props.map(middle).slice(0, 2), editor.steps, told()], [[[-300, 50], [300, 0]], 1, 1]);
  await editor.select({ props: [0, 2] });
  await editor.key('Delete');
  assert.deepEqual([editor.map.props.map(middle), told()], [[[300, 0]], 1], 'the pair is none any more, the open one goes on both halves');
  await editor.act(() => editor.now.undo());
  await editor.act(() => editor.now.undo());
  await editor.select({ props: [0] });
  await editor.key('Delete');
  assert.deepEqual([places(editor.map).map(([x]) => x), told()], [[-100, 100, 300], 1]);
  // Unlocked it follows again
  await editor.act(() => editor.now.undo());
  await editor.act(() => editor.now.setLocks(DEFAULT_EDITOR_LOCKS));
  await editor.select({ props: [0] });
  await editor.key('Delete');
  assert.deepEqual(places(editor.map).map(([x]) => x), [-100, 100]);

  const doc = new EditorDocument({ map: mapOf({ props: pair }) }), [first, ...rest] = pair;
  doc.setMirror(UPRIGHT);
  const { map } = doc.commit({ label: 'scenery_order_front', nextMap: mapOf({ props: [...rest, first] }), closed: (list, item) => list === 'props' && (item as PmsProp).level === 2 });
  assert.deepEqual(map.props.map((p) => middle(p)[0]), [300, -100, 100, -300], 'only the one he works on comes forward');
});

test('too many new polygons are refused before the other half gets any, many new ones find their place quickly', () => {
  const rows = (n: number) => mapOf({ polygons: Array.from({ length: n }, (_, i) => [-1, 1].map((side) => {
    const x = side * (100 + (i % 40) * 50), y = Math.floor(i / 40) * 50;
    return triangle([x, y], [x + side * 40, y], [x + side * 40, y + 40]);
  })).flat() });
  const map = rows(600), chosen = map.polygons.flatMap((poly, i) => (poly.vertices[0].x < 0 ? [i] : [])), doc = new EditorDocument({ map });
  doc.setMirror(UPRIGHT);
  const { nextMap } = subdividePolygons(map, chosen), seen: number[] = [];
  const split = (most: number) => doc.commit({ label: 'divide_polygons', nextMap, fits: ({ polygons }) => { seen.push(polygons.length); return polygons.length <= most; } }).map;
  assert.equal(split(2900), map);
  assert.deepEqual(seen, [3000]);
  const start = performance.now(), { polygons } = split(5000);
  assert.ok(performance.now() - start < 1500);
  assert.equal(polygons.length, 4800);
  // Each image is drawn beside its original: the order of one half is that of the other
  const order = (side: number) => polygons.filter((poly) => poly.vertices[0].x * side > 0).map((poly) => corners(poly).map(([x, y]) => [Math.abs(x), y]).sort().join());
  assert.deepEqual(order(-1), order(1));
});

test('a brush that reaches over the axis paints both halves alike', async (t) => {
  const quad = (l: number, r: number) => makeQuadPolys(l, 0, r, 20, { topColor: { r: 255, g: 255, b: 255, a: 255 }, bottomColor: { r: 255, g: 255, b: 255, a: 255 } });
  const map = symmetrizeMap(mapOf({ polygons: [...quad(-90, -45), ...quad(-45, 0)] }), { axis: UPRIGHT, side: 'left' })!.map;
  for (const x of [-20, 20]) {
    const editor = await bothHalves(t, map);
    await editor.act(() => editor.now.setBrush((now) => ({ ...now, radius: 80, color: { r: 200, g: 20, b: 20, a: 255 } })));
    await editor.tool('color_brush');
    await editor.drag([x, 10], [x * 1.5, 10]);
    const shades = (side: number) => editor.map.polygons.flatMap((poly) => poly.vertices.filter((v) => v.x * side > 0).map((v) => [Math.abs(v.x), v.y, v.color.g].join())).sort();
    assert.deepEqual(shades(-1), shades(1));
    assert.ok(new Set(shades(1)).size > 2 && editor.map.polygons.some((poly) => poly.vertices.some((v) => v.color.g < 200)));
    assert.equal(editor.steps, 1);
  }
});

test('a polygon that is its own mirror image follows the arrow keys and a brush that goes over both of its corners', async (t) => {
  const editor = await bothHalves(t, mapOf({ polygons: [triangle([-50, 0], [50, 0], [0, 60])] }));
  const corner = (side: number) => editor.map.polygons[0].vertices.findIndex((v) => Math.sign(v.x) === side) as 0 | 1 | 2;
  await editor.act(() => editor.now.updateSelection({ ...emptySelection(), vertices: [{ polyIndex: 0, vertexIndex: corner(-1) }] }));
  for (let i = 0; i < 3; i++) await editor.act(() => { const { map, selection } = editor.now.snapshot!; editor.now.commitMutation('nudge_selection', translateSelection(map, selection, -10, 0), selection, 'arrow_nudge'); });
  assert.deepEqual([editor.map.polygons[0].vertices[corner(-1)].x, editor.map.polygons[0].vertices[corner(1)].x, editor.steps], [-80, 80, 1]);
  for (const [side, g] of [[-1, 10], [1, 20]]) await editor.act(() => {
    const { map } = editor.now.snapshot!, at = corner(side);
    editor.now.commitMutation('paint_corner_colours', { ...map, polygons: map.polygons.map((poly) => ({ ...poly, vertices: poly.vertices.map((v, k) => (k === at ? { ...v, color: { r: 0, g, b: 0, a: 255 } } : v)) as PmsPolygon['vertices'] })) }, undefined, 'brush_1797000000000');
  });
  assert.deepEqual([-1, 1].map((side) => editor.map.polygons[0].vertices[corner(side)].color.g), [20, 20]);
});

test('a shape drawn evenly across the axis is cut there instead of lying double, and points catch the axis', async (t) => {
  const editor = await bothHalves(t, mapOf({}), 1, { ...FREE, snapToEdges: true });
  await editor.act(() => { editor.now.insertGeneratedPolygons(makeQuadPolys(-80, 0, 80, 40), 'create_polygon'); });
  assert.ok(editor.map.polygons.every((poly) => poly.vertices.every((v) => v.x <= 0) || poly.vertices.every((v) => v.x >= 0)));
  assert.equal(lonely(editor.map, UPRIGHT), 0);
  const sum = editor.map.polygons.reduce((area, { vertices: [a, b, c] }) => area + Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) / 2, 0);
  assert.equal(sum, 160 * 40);
  await editor.tool('spawn');
  await editor.act(() => editor.now.setPlacement((now) => ({ ...now, spawnTeam: 8 })));
  await editor.click(7, -60);
  assert.deepEqual(editor.map.spawnpoints.map((s) => [s.x, s.team]), [[0, 8]]);
});

test('an edit whose image would pass a limit of the game is refused before anything changes', async (t) => {
  const editor = await bothHalves(t, mapOf({ props: Array.from({ length: 499 }, (_, index) => picture(-300 - index, 900, 20, 20, { index })) }));
  const pasted = { ...editor.map, props: [...editor.map.props, picture(-90, 0, 20, 20, { index: 499 })] };
  await editor.act(() => { editor.now.commitMutation('place_scenery', pasted); });
  assert.deepEqual([editor.map.props.length, editor.steps], [499, 0]);
  assert.match(editor.said.at(-1)!, /Sceneries placed: 501, at most 500/);
});

test('a crust over the whole map lies once on each half, and a repair of double polygons leaves one of them', async (t) => {
  globalThis.window.confirm = () => true;
  const floor = symmetrizeMap(mapOf({ polygons: makeQuadPolys(-200, 0, 0, 40) }), { axis: UPRIGHT, side: 'left' })!.map;
  const editor = await bothHalves(t, floor);
  await editor.act(() => editor.now.applySurfaceCrust({ thickness: 10, topColor: { r: 0, g: 255, b: 0, a: 255 }, bottomColor: { r: 0, g: 90, b: 0, a: 255 }, polyType: 0 }));
  const alone = await openEditor(t, floor);
  await alone.act(() => alone.now.applySurfaceCrust({ thickness: 10, topColor: { r: 0, g: 255, b: 0, a: 255 }, bottomColor: { r: 0, g: 90, b: 0, a: 255 }, polyType: 0 }));
  assert.equal(editor.map.polygons.length, alone.map.polygons.length);
  assert.equal(lonely(editor.map, UPRIGHT), 0);

  const [one, other] = [triangle([-90, 0], [-40, 0], [-40, 30]), triangle([90, 0], [40, 30], [40, 0])];
  const double = await bothHalves(t, mapOf({ polygons: [one, other, { ...other }, { ...one }] }));
  await double.act(() => double.now.applyValidationFix({ kind: 'delete_polygons', polygons: [1, 3] } as never));
  assert.equal(double.map.polygons.length, 2);
  assert.equal(lonely(double.map, UPRIGHT), 0);
});

test('the axis is drawn while both halves are edited, and an outline that is being drawn shows on both', () => {
  const drawn = (axis: HalvesMirror | null, draftPoints: { x: number; y: number }[] = []) => {
    const lines: string[] = [];
    let from = '';
    const context = new Proxy({} as Record<string, unknown>, {
      get: (kept, name: string) => name === 'moveTo' ? (x: number, y: number) => { from = `${x},${y}`; }
        : name === 'lineTo' ? (x: number, y: number) => { lines.push(`${from} ${x},${y}`); from = `${x},${y}`; } : kept[name] ?? (() => {}),
      set: (kept, name: string, value) => { kept[name] = value; return true; },
    });
    renderEditorOverlay(context as never, 200, 100, mapOf({}), { left: -100, right: 100, top: -50, bottom: 50 }, {
      activeTool: 'poly_shape', selection: emptySelection(), selectionSummary: { totalObjects: 0, vertexCount: 0, bounds: null }, gridSize: 16, showEditorGrid: false,
      cursorWorld: null, snapIndicator: null, smartGuides: [], marqueeBox: null, lassoPoints: null, laserPoints: null, laserPreview: [], draftPoints, brushRadius: null,
      axis, bothHalves: !!axis, validationFocus: null, ghostBounds: null, playtest: null,
    });
    return lines;
  };
  assert.deepEqual(drawn(null), []);
  assert.deepEqual(AXES.map((axis) => drawn({ ...axis, x: axis.kind === 'level' ? 0 : 20 }).at(-1)), ['120,0 120,100', '0,50 200,50', '120,0 120,100']);
  assert.ok(drawn(UPRIGHT, [{ x: -60, y: 0 }, { x: -30, y: 20 }]).includes('160,50 130,70'));
});

async function symmetryWindow(t: TestContext, map: PmsMapData) {
  const editor = await openEditor(t, map);
  const show = () => page.rerender(view());
  const view = () => createElement(EditorSymmetryModal, { open: true, onClose: () => { closed++; }, onPreviewAxis: () => {}, onApplyMirror: editor.now.applyMirror,
    onSetMirror: editor.now.setMirror, onMatchHalves: editor.now.matchHalves, onCutHalvesApart: editor.now.cutHalvesApart, onSelect: editor.now.updateSelection,
    snapshot: editor.now.snapshot!, selectionSummary: editor.now.selectionSummary });
  let closed = 0;
  const page = await render(view());
  return { editor, show, get closed() { return closed; }, press: async (name: string) => { await click(get('button', name)); await show(); }, said: () => [...globalThis.document.querySelectorAll('[role=status]')].map((line) => line.textContent).join(' ') };
}

test('the window says what has no counterpart, selects it, cuts at the axis or makes the halves the same before it is turned on', async (t) => {
  const map = { ...mapOf({ polygons: [triangle([-200, 0], [-100, 0], [-100, 60]), triangle([-90, 100], [30, 100], [30, 140])], props: [picture(50, 0, 40, 40)], spawnpoints: [spawn(-150, -20, 1)] }) };
  const view = await symmetryWindow(t, map);
  assert.match(view.said(), /2 polygons, 1 scenery, 1 start, flag or kit/);
  assert.match(document_(), /Room on each half: polygons 2499, sceneries 249/);
  await view.press('Select them');
  assert.deepEqual([view.editor.selection.polygons, view.editor.selection.props, view.editor.selection.spawns, view.editor.steps], [[0, 1], [0], [0], 0]);
  await view.press('Cut at the axis');
  assert.deepEqual([view.editor.steps, all('button', 'Cut at the axis').length], [1, 0]);
  assert.ok(view.editor.map.polygons.length > 2);
  await view.editor.act(() => view.editor.now.undo());
  await view.show();

  await view.press('Turn on');
  assert.deepEqual([view.editor.now.snapshot!.mirror, view.editor.map, view.editor.steps], [UPRIGHT, map, 0], 'turning it on changes nothing in the map');
  await view.press('Turn off');
  assert.equal(view.editor.now.snapshot!.mirror, null);
  await click(get('checkbox', /^Only the scenery/));
  await view.press('← Keep the right half');
  assert.deepEqual([places(view.editor.map), view.editor.map.polygons.length, view.editor.now.snapshot!.mirror], [[[-50, 0], [50, 0]], 2, UPRIGHT]);
  await click(get('checkbox', /^Only the scenery/));
  await view.press('Keep the left half →');
  assert.equal(lonely(view.editor.map, UPRIGHT), 0);
  assert.deepEqual([view.editor.map.spawnpoints.length, view.editor.map.props.length, view.editor.steps], [2, 2, 2]);
  assert.match(view.said(), /Everything has its counterpart/);
  assert.equal(view.closed, 5);
});
const document_ = () => globalThis.document.body.textContent!;

test('the window offers a level axis and a map turned by 180°, and starts at the one that is on', async (t) => {
  const view = await symmetryWindow(t, mapOf({ polygons: [triangle([-200, -90], [-100, -90], [-100, -30])] }));
  await view.press('Turned by 180°');
  await view.press('Custom axis');
  await type(get('field', 'Mirror axis (Y)'), '40');
  await view.press('Turn on');
  assert.deepEqual(view.editor.now.snapshot!.mirror, { kind: 'turn', x: 0, y: 40, swapTeams: true });
  assert.equal(get('button', 'Custom axis').getAttribute('aria-pressed'), 'true');
  await view.press('Level line');
  assert.equal(all('button', 'Keep the upper half ↓').length, 1);
  await view.press('Use this axis');
  assert.deepEqual(view.editor.now.snapshot!.mirror, { kind: 'level', x: 0, y: 40, swapTeams: true });
});

test('a half without terrain cannot be kept, and the window says so once', async (t) => {
  const view = await symmetryWindow(t, mapOf({ polygons: [triangle([-200, -90], [-100, -90], [-100, -30])] }));
  await view.press('← Keep the right half');
  assert.equal(globalThis.document.querySelectorAll('[role=alert]').length, 1);
  assert.deepEqual([view.closed, view.editor.steps, view.editor.now.snapshot!.mirror], [0, 0, null]);
});
