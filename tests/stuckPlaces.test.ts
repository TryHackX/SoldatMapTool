import { all, get, render, settle } from './dom';
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { EditorChecksPanel } from '../src/client/editor/components/EditorChecksPanel';
import { compareHalves } from '../src/shared/bothHalves';
import { rasteriseMap } from '../src/shared/mapgen/raster';
import { uprightAxis } from '../src/shared/mirrorAxis';
import { polygonSignedArea2 } from '../src/shared/polygonGeometry';
import type { PmsPolygon } from '../src/shared/pmsParser';
import { smoothFloors, stuckPlaces, type FloorsToSmooth } from '../src/shared/stuckPlaces';
import { symmetrizeMap } from '../src/shared/symmetrizeMap';
import { mapOf, openEditor, triangle } from './openEditor';

type Corner = [number, number];
/** Ground that begins to rise at `left`, with a corner close under the slope that makes the triangle there a thin wedge. */
const slope = (left: number): PmsPolygon[] => ([
  [[-600, 52], [0, 0], [5, 400]], [[0, 0], [84, -44], [90, -18]], [[0, 0], [90, -18], [5, 400]], [[84, -44], [400, -44], [90, -18]], [[90, -18], [400, -44], [5, 400]],
] as [Corner, Corner, Corner][]).map((corners) => triangle(...corners.map(([x, y]): Corner => [x + left, y]) as [Corner, Corner, Corner]));
const solid = (polygons: readonly PmsPolygon[]) => polygons.filter((p) => p.polyType !== 3);
const area = (polygons: readonly PmsPolygon[]) => solid(polygons).reduce((sum, { vertices: [a, b, c] }) => sum + Math.abs(polygonSignedArea2(a, b, c)) / 2, 0);
const smoothed = (request: FloorsToSmooth) => {
  const { polygons, ...rest } = smoothFloors(request);
  return { ...rest, list: polygons, polygons: polygons.map((p) => typeof p === 'number' ? request.polygons[p] : p) };
};
/** What a map shows: the colours of its polygons in the order of the game. */
const seen = (polygons: PmsPolygon[]) => rasteriseMap({ ...mapOf({ polygons }) }, { left: -640, top: -80, width: 272, height: 128 }, 128)!.planes.slice(3 * 272 * 128, 7 * 272 * 128);

test('a wedge under a slope is found, and laying the ground anew takes it away without a trace in the picture', () => {
  const polygons = [...slope(0), triangle([-600, 300], [-500, 300], [-550, 380])];
  // A corner in the ground of another colour, so that turning an edge would show
  for (const p of polygons) for (const v of p.vertices) if (v.x === 90) v.color = { r: 20, g: 40, b: 200, a: 255 };
  const [place, ...more] = stuckPlaces(polygons);
  assert.ok(place && Math.hypot(place.x - 20, place.y + 10) < 60, JSON.stringify([place, ...more]));
  const result = smoothed({ polygons });
  assert.ok(result.places.length > 0 && result.after < result.before, JSON.stringify(result));
  assert.equal(stuckPlaces(result.polygons).length, result.after);
  assert.ok(Math.abs(area(result.polygons) - area(polygons)) < 1, 'the ground keeps its shape');
  assert.ok(result.polygons.some((p) => p.polyType === 3), 'the old polygons stay for their colours');
  const before = seen(polygons), after = seen(result.polygons);
  assert.ok(before.every((value, i) => Math.abs(value - after[i]) <= 1));
  assert.ok(result.list.includes(5), 'what lies apart is not touched');
  // Under a texture with transparent places the new ground does not show through the old one
  const drawn = (list: (number | PmsPolygon)[]) => list.filter((p) => typeof p !== 'number' && p.polyType === 0).map((p) => Math.max(...(p as PmsPolygon).vertices.map((v) => v.color.a)));
  assert.ok(drawn(result.list).every((alpha) => alpha === 255));
  assert.ok(drawn(smoothFloors({ polygons, seeThrough: true }).polygons).every((alpha) => alpha === 0));
});

test('plain ground needs no old polygons over the new ones, and deep ground is left as it is', () => {
  const flat = smoothed({ polygons: slope(0) });
  assert.ok(flat.places.length > 0 && flat.polygons.every((p) => p.polyType === 0));
  const deep = [triangle([-600, 0], [600, 0], [0, 500])];
  assert.deepEqual(smoothFloors({ polygons: deep }), { polygons: [0], places: [], before: 0, after: 0 });
});

test('with polygons selected only they are laid anew', () => {
  const polygons = [...slope(0), ...slope(3000)], whole = smoothed({ polygons }), part = smoothed({ polygons, selected: [5, 6, 7, 8, 9] });
  assert.equal(whole.before, 2 * part.before);
  assert.deepEqual(part.list.slice(0, 5), [0, 1, 2, 3, 4]);
  assert.ok(part.places.length > 0 && part.places.every(({ x }) => x > 2000));
});

/** Hills cut into columns, with shaded corners close under the floor. */
function hills(seed: number, step: number): PmsPolygon[] {
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const row = (y: (x: number) => number, red: (i: number) => number) => Array.from({ length: 800 / step + 1 }, (_, i) => ({ x: step * i - 400, y: Math.round(y(step * i)), red: red(i) }));
  const floor = (x: number) => 30 * Math.sin(x / 120), plain = () => 200;
  const top = row(floor, plain), middle = row((x) => floor(x) + step / 5 + step / 2 * random(), (i) => i % 14 < 9 ? 200 : 200 - Math.round(150 * random())), low = row(() => 300, plain);
  return top.slice(1).flatMap((_, i) => [[top, middle], [middle, low]].flatMap(([a, b]) => [[a[i], a[i + 1], b[i + 1]], [a[i], b[i + 1], b[i]]].map((corners) => {
    const polygon = triangle(...corners.map(({ x, y }): Corner => [x, y]) as [Corner, Corner, Corner]);
    for (const v of polygon.vertices) v.color = { r: corners.find(({ x, y }) => x === v.x && y === v.y)!.red, g: 100, b: 100, a: 255 };
    return polygon;
  })));
}

test('ground that is laid anew twice keeps its colours', () => {
  const polygons = hills(112, 20), result = smoothed({ polygons }), before = seen(polygons), after = seen(result.polygons);
  assert.ok(result.after < result.before, JSON.stringify(result.places));
  assert.ok(before.every((value, i) => Math.abs(value - after[i]) <= 6));
});

test('nothing changes and no place is offered when as many places would be left', () => {
  const polygons = hills(36, 40);
  assert.ok(stuckPlaces(polygons).length > 0);
  const { polygons: list, places, before, after } = smoothFloors({ polygons });
  assert.deepEqual([list, places, after], [polygons.map((_, i) => i), [], before]);
});

test('walls that stop nobody, or only from one side, are no ground and stay as they are', () => {
  const turned = (polygon: PmsPolygon): PmsPolygon => ({ ...polygon, normals: polygon.normals.map((n) => ({ ...n, x: -n.x, y: -n.y })) as unknown as PmsPolygon['normals'] });
  const oneWay = (polygon: PmsPolygon): PmsPolygon => ({ ...polygon, normals: polygon.normals.map((n) => ({ ...n, x: 0, y: -1 })) as unknown as PmsPolygon['normals'] });
  for (const change of [turned, oneWay]) {
    const polygons = slope(0).map(change);
    assert.deepEqual(smoothFloors({ polygons }), { polygons: [0, 1, 2, 3, 4], places: [], before: 0, after: 0 });
  }
});

/** The worker of the page does the real work, but answers only when the test waits for it. */
function workers(t: TestContext) {
  const before = globalThis.Worker, waiting: (() => void)[] = [];
  globalThis.Worker = class {
    onmessage: ((event: { data: unknown }) => void) | null = null;
    over = false;
    // The checks also ask where a soldier gets to, which is another worker
    postMessage(request: FloorsToSmooth) { if (request.polygons) waiting.push(() => { if (!this.over) this.onmessage?.({ data: smoothFloors(request) }); }); }
    terminate() { this.over = true; }
  } as unknown as typeof Worker;
  t.after(() => { globalThis.Worker = before; });
  return waiting;
}

test('the checks show the places, one click smooths the floors in one step, and a map that changed meanwhile stays', async (t) => {
  const waiting = workers(t), nothing = () => {};
  const editor = await openEditor(t, mapOf({ polygons: slope(0) }));
  const answer = () => editor.act(() => { for (const work of waiting.splice(0)) work(); });
  const panel = () => createElement(EditorChecksPanel, { issues: [], pending: false, hintsEnabled: false, solidTexture: true, findSafeRepairs: () => null, floors: editor.now.floors,
    onOpenPolyFixer: nothing, onRemoveUnusedScenery: nothing, onToggleHints: nothing, onRepairEverythingSafe: nothing, onOpenIssue: nothing, onFixIssue: nothing, onMark: nothing });
  assert.equal(waiting.length, 0, 'nothing is looked for while the checks are closed');
  await editor.act(() => editor.now.setRightTab('validation'));
  for (let i = 0; i < 200 && !waiting.length; i++) await settle(10);
  await answer();
  const { length } = editor.now.floors.places;
  assert.ok(length > 0);
  const page = await render(panel());
  await editor.act(() => { get('button', new RegExp(`^Smooth the floors \\(${length} places?\\)$`)).click(); });
  await page.rerender(panel());
  assert.equal((get('button', 'Smoothing the floors…') as HTMLButtonElement).disabled, true);
  await answer();
  assert.equal(editor.steps, 1);
  assert.equal(stuckPlaces(editor.map.polygons).length < stuckPlaces(slope(0)).length, true);
  assert.match(editor.said.at(-1)!, /^A soldier got stuck at \d+ places?, now at \d+\. Undo with Ctrl\+Z\.$/);
  await editor.act(() => editor.now.undo());
  assert.equal(editor.map.polygons.length, 5);

  await editor.act(() => editor.now.floors.smooth());
  await editor.act(() => editor.now.commitMutation('delete_polygons', { ...editor.map, polygons: editor.map.polygons.slice(1) }));
  await answer();
  assert.match(editor.said.at(-1)!, /^You changed the map meanwhile/);
  assert.equal(editor.map.polygons.length, 4);
  // Selected ground without such a place is left alone
  await editor.act(() => editor.now.undo());
  await editor.select({ polygons: [0] });
  await editor.act(() => editor.now.floors.smooth());
  await answer();
  assert.match(editor.said.at(-1)!, /^Nothing (to smooth|was changed)/);
  assert.equal(all('button', /^Smooth the floors/).length <= 1, true);
});

test('ground in a locked group stays as it is, and the rest is smoothed', async (t) => {
  const waiting = workers(t), far = slope(3000), map = mapOf({ polygons: [...slope(0), ...far.map((p) => ({ ...p, group: 1 }))] });
  map.editorGroups = [{ id: 1, name: 'Hill', locked: true }];
  const editor = await openEditor(t, map), answer = () => editor.act(() => { for (const work of waiting.splice(0)) work(); });
  await editor.act(() => editor.now.setRightTab('validation'));
  for (let i = 0; i < 200 && !waiting.length; i++) await settle(10);
  await answer();
  assert.ok(editor.now.floors.places.length > 0);
  assert.ok(editor.now.floors.places.every(({ x }) => x < 2000), 'nothing is offered on the locked hill');
  await editor.act(() => editor.now.floors.smooth());
  await answer();
  assert.match(editor.said.at(-1)!, /^A soldier got stuck/);
  assert.deepEqual(editor.map.polygons.filter((p) => p.group === 1).map((p) => p.vertices), far.map((p) => p.vertices));
});

test('while both halves are edited, the other half gets the same ground', async (t) => {
  const waiting = workers(t), mirror = { ...uprightAxis(0), swapTeams: true };
  const map = symmetrizeMap(mapOf({ polygons: slope(-900) }), { axis: mirror, side: 'left', swapTeams: true })!.map, unpaired = () => compareHalves(editor.map, mirror).alone.polygons.length;
  const editor = await openEditor(t, map);
  await editor.act(() => editor.now.setMirror(mirror));
  for (const polygons of [[], [0, 1, 2, 3, 4], map.polygons.map((_, i) => i)]) {
    await editor.select({ polygons });
    await editor.act(() => editor.now.floors.smooth());
    await editor.act(() => { for (const work of waiting.splice(0)) work(); });
    assert.match(editor.said.at(-1)!, /^A soldier got stuck/);
    assert.equal(unpaired(), 0);
    assert.ok(Math.abs(area(editor.map.polygons) - area(map.polygons)) < 1);
    assert.ok(stuckPlaces(editor.map.polygons).length < stuckPlaces(map.polygons).length);
    await editor.act(() => editor.now.undo());
  }
});
