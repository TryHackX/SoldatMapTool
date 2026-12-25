import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { DrawingChecks, lookOver, type CheckJob } from '../src/server/drawingCheck';
import { DrawingGallery } from '../src/server/drawingGallery';
import { KeptDrawings } from '../src/server/keptDrawings';
import type { SoldatMapScanner } from '../src/server/soldatScanner';
import type { GalleryDrawings, MapAiChecked, MapAiDrawing } from '../src/shared/mapgen/api';
import { DRAWN_PLANE_COUNT } from '../src/shared/mapgen/datasetPlanes';
import type { CheckedDrawing } from '../src/shared/mapgen/drawingCheck';
import { rasteriseMap } from '../src/shared/mapgen/raster';
import { createEmptyMap } from '../src/shared/emptyMap';
import { createPolygonFromPoints } from '../src/shared/pmsCompiler';
import { DRAWS, drawingIn, folder, post, until, withPictures, withRouter } from './mapAiRoutes';

const found = (detail: CheckedDrawing['check']['detail'], points = 3): CheckedDrawing => ({ check: { detail, problems: [], points }, waypoints: [] });
const about = (id: string, mode: MapAiDrawing['request']['mode'] = 'ctf'): MapAiDrawing =>
  ({ id, at: '2026-12-25T10:00:00Z', seed: 1, seconds: 1, device: 'card', detail: 'normal', request: { requestId: id, mode, seed: 1 } });
/** A long floor with a base at each end, as the worker draws it */
function floorDrawing() {
  const quad = (l: number, t: number, r: number, b: number) => [[{ x: l, y: t }, { x: r, y: t }, { x: r, y: b }], [{ x: l, y: t }, { x: r, y: b }, { x: l, y: b }]]
    .map((corners) => createPolygonFromPoints(corners as never, { polyType: 0 }));
  const frame = { left: -640, top: -320, width: 320, height: 112 }, planes = new Uint8Array(DRAWN_PLANE_COUNT * frame.width * frame.height);
  planes.set(rasteriseMap({ ...createEmptyMap(), polygons: quad(-600, 0, 600, 100) }, frame, 128)!.planes);
  return { planes, lists: { ...frame, spawns: [[1, -400, -10], [2, 400, -10], [5, -500, -10], [6, 500, -10]] as [number, number, number][], props: [], colliders: [],
    globals: { texture: 'sand.bmp', uvScaleX: 128, uvScaleY: 128, skyTop: [9, 9, 9], skyBottom: [9, 9, 9], weather: 0, steps: 0, jet: 100, grenades: 1, medikits: 1 } as never } };
}
function shelf(t: TestContext) {
  const dir = folder();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return new KeptDrawings(path.join(dir, 'drawings'), null);
}

test('a drawing is looked over by a program of its own, and the answer stays with it', { timeout: 60000 }, async (t) => {
  const drawings = shelf(t), { planes, lists } = floorDrawing();
  await drawings.keep(about('drawing-1'), lists, planes);
  const asked: CheckJob[] = [], checks = new DrawingChecks(undefined, (job) => { asked.push(job); return lookOver(job); });
  const checked = (await checks.of(drawings, 'drawing-1', 'normal', true))!;
  assert.deepEqual([checked.check.detail, checked.check.problems, checked.check.moved], ['normal', [], undefined]);
  assert.ok(checked.waypoints.length > 5 && checked.check.points === checked.waypoints.length);
  assert.deepEqual(new Set(checked.waypoints.map((w) => w.pathNum)), new Set([1, 2]));

  // Another change of the drawing keeps it, and it is not worked out again
  drawings.change('drawing-1', { opened: true });
  assert.deepEqual(await checks.of(drawings, 'drawing-1', 'normal', true), checked);
  assert.equal(asked.length, 1);
  assert.deepEqual([drawings.list()[0].check, 'waypoints' in drawings.list()[0]], [checked.check, false], 'the list does not carry the points');
});

test('drawings are looked over one at a time, the one somebody waits for first, and another level of polygons anew', async (t) => {
  const drawings = shelf(t), { planes, lists } = floorDrawing(), ran: string[] = [];
  for (const id of ['drawing-1', 'drawing-2', 'drawing-3', 'drawing-4']) await drawings.keep(about(id), lists, planes);
  let running = 0;
  const checks = new DrawingChecks(undefined, async ({ id, detail }) => {
    assert.equal(++running, 1);
    ran.push(id + ' ' + detail);
    await new Promise((done) => setTimeout(done, 5));
    running--;
    if (id === 'drawing-4') throw Error('too large');
    return found(detail);
  });
  const all = ['drawing-1', 'drawing-2', 'drawing-3'].map((id) => checks.of(drawings, id, 'normal', false));
  const twice = checks.of(drawings, 'drawing-3', 'normal', true);
  await Promise.all([...all, twice]);
  assert.deepEqual(ran, ['drawing-1 normal', 'drawing-3 normal', 'drawing-2 normal']);
  await checks.of(drawings, 'drawing-1', 'hand', true);
  assert.equal(ran.at(-1), 'drawing-1 hand');
  assert.equal(drawings.checked('drawing-1')!.check.detail, 'hand');
  // One that cannot be looked over is not tried for ever, and says nothing about its flags
  assert.deepEqual((await checks.of(drawings, 'drawing-4', 'normal', true))!.check, { detail: 'normal', points: 0 });
  await checks.of(drawings, 'drawing-4', 'normal', true);
  assert.equal(ran.filter((id) => id.startsWith('drawing-4')).length, 1);
  // One that was thrown away meanwhile has no answer
  drawings.remove('drawing-2');
  assert.equal(await checks.of(drawings, 'drawing-2', 'low', false), undefined);
});

test('while a training needs the computer only a drawing somebody waits for is looked over', async (t) => {
  const drawings = shelf(t), { planes, lists } = floorDrawing(), ran: string[] = [];
  for (const id of ['drawing-1', 'drawing-2']) await drawings.keep(about(id), lists, planes);
  let training = true;
  const checks = new DrawingChecks(() => training, async ({ id, detail }) => { ran.push(id); return found(detail); });
  assert.deepEqual(await Promise.all([checks.of(drawings, 'drawing-1', 'normal', false), checks.of(drawings, 'drawing-2', 'normal', true)]), [undefined, found('normal')]);
  training = false;
  await checks.of(drawings, 'drawing-1', 'normal', false);
  assert.deepEqual(ran, ['drawing-2', 'drawing-1']);
});

test('the New map window asks for the check of a drawing, the gallery has all of its own checked by itself', async (t) => {
  const pictures = folder();
  t.after(() => fs.rmSync(pictures, { recursive: true, force: true }));
  await sharp({ create: { width: 32, height: 32, channels: 3, background: '#808080' } }).png().toFile(path.join(pictures, 'picture.png'));
  const scanner = { ...withPictures(pictures), isIndexReady: () => true, getAllEntries: () => [] } as unknown as Partial<SoldatMapScanner>, ran: string[] = [];
  await withRouter(DRAWS, async (base, _started, dir) => {
    drawingIn(dir);
    const ask = async (id: string) => await (await post(`${base}/drawings/${id}/check`)).json() as MapAiChecked;
    for (const mode of ['ctf', 'climb']) {
      const { maps } = await (await post(base + '/generate', { requestId: 'request-' + mode, mode, seed: 5, layout: 'free' })).json();
      assert.deepEqual(await ask(maps[0].id), mode === 'ctf' ? found('normal') : null, mode);
    }
    assert.deepEqual(ran, ['request-ctf-0'], 'nothing can be said about a climb');
    assert.equal((await post(base + '/drawings/request-gone-0/check')).status, 404);

    await post(base + '/gallery/order', { modes: ['ctf', 'climb'], count: 2, layout: 'free' });
    const shown = async () => (await (await fetch(base + '/gallery/drawings')).json() as GalleryDrawings).drawings;
    await until(async () => (await shown()).filter((d) => d.check).length === 1 && (await shown()).length === 2);
    assert.deepEqual((await shown()).map((d) => [d.request.mode, d.check?.points]).sort(), [['climb', undefined], ['ctf', 3]]);
    // With another level the old answer does not count
    const { id } = (await shown()).find((d) => d.check)!;
    await post(`${base}/drawings/${id}/map`, { detail: 'low' });
    await until(async () => (await shown()).some((d) => d.check?.detail === 'low'));
    assert.equal(ran.length, 3);
  }, scanner, (dir) => ({ gallery: new DrawingGallery(dir, 20), look: async ({ id, detail }) => { ran.push(id); return found(detail); } }));
});
