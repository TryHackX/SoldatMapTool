/** What the owner corrected in drawings of the Map AI: what is kept, how much counts, and what a training makes of it. */
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { pairRows } from '../scripts/ai/mapgen/export-pairs';
import { CorrectedDrawings, correctedFiles, corrections } from '../src/server/correctedDrawings';
import { drawnGrounds } from '../src/server/drawnGrounds';
import { KeptDrawings } from '../src/server/keptDrawings';
import { openStore, trainingLibrary } from '../src/server/trainingStore';
import { createEmptyMap, makeQuadPolys } from '../src/shared/emptyMap';
import type { MapAiDrawing } from '../src/shared/mapgen/api';
import { DATASET_PLANES } from '../src/shared/mapgen/datasetPlanes';
import { groundChange, HARDLY_CHANGED, insideRings, MUCH_CHANGED } from '../src/shared/mapgen/groundChange';
import { CELL_PIXELS, PLANE } from '../src/shared/mapgen/raster';
import { computeMapBounds, prepareMapForSave } from '../src/shared/pmsCompiler';
import { parsePmsFull, parsePmsSummary, serializePms, type PmsMapData, type PmsPolygon } from '../src/shared/pmsParser';
import { spawn } from './openEditor';

type Box = [x0: number, y0: number, x1: number, y1: number, polyType?: number];
/** A map of boxes of ground, as the editor gets it from a file */
function mapOf(boxes: Box[], more: Partial<PmsMapData> = {}): PmsMapData {
  const map: PmsMapData = { ...createEmptyMap({ title: 'drawn', texture: 'default.bmp' }), polygons: boxes.flatMap(([x0, y0, x1, y1, polyType = 0]): PmsPolygon[] => makeQuadPolys(x0, y0, x1, y1, { polyType })), ...more };
  return parsePmsFull(serializePms(prepareMapForSave({ ...map, ...computeMapBounds(map) }, { geometryDirty: true })));
}
/** A floor of 2000 by 200 units and three islands of 200 by 100 */
const FLOOR: Box = [0, 600, 2000, 800], ISLANDS: Box[] = [[200, 300, 400, 400], [900, 200, 1100, 300], [1500, 300, 1700, 400]];
const DRAWN: Box[] = [FLOOR, ...ISLANDS];
const LITTLE: Box[] = [FLOOR, ISLANDS[0], [900, 200, 1200, 300], ISLANDS[2]];
const MUCH: Box[] = [FLOOR, [0, 300, 600, 400], [1300, 100, 1900, 200]];
const bytes = (map: PmsMapData) => Buffer.from(serializePms(map));
const entry = (id: string, pms: Uint8Array) => { const { crc32, ground } = parsePmsSummary(pms); return { id, crc32, fileSize: pms.length, ground }; };
const nobody = () => false;

function folder(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sms-corrected-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
/** The store on an empty folder, with drawings that lie among the last ones */
async function store(t: TestContext, ...ids: string[]) {
  const dir = folder(t), kept = new KeptDrawings(path.join(dir, 'last')), corrected = new CorrectedDrawings(dir);
  for (const id of ids) {
    const drawing: MapAiDrawing = { id, at: '2026-12-25T10:00:00.000Z', seed: 7, seconds: 1, device: 'card', detail: 'normal', model: '2026-12-22', request: { requestId: id, mode: 'ctf', seed: 7 } };
    await kept.keep(drawing, { left: 0, top: 0, width: 8, height: 8, spawns: [], props: [], colliders: [], globals: null }, new Uint8Array(64));
  }
  return { dir, kept, corrected, files: () => fs.readdirSync(path.join(dir, 'corrected-drawings')).sort() };
}

test('only what somebody did to the ground counts as a change, a tenth of it as much', () => {
  const drawn = mapOf(DRAWN), share = (boxes: Box[], more?: Partial<PmsMapData>) => groundChange(mapOf(boxes, more), [drawn])!.share;
  assert.equal(share(DRAWN), 0);
  // Outlines laid anew, as "Smooth the floors" does within three units, and shading laid over the ground
  assert.equal(share(DRAWN.map(([x0, y0, x1, y1]) => [x0 + 3, y0 - 3, x1 - 2, y1 + 3])), 0);
  assert.equal(share([...DRAWN, [0, 600, 2000, 700, 3]]), 0);
  // A longer island: 100 by 100 of 470,000 square units
  assert.ok(Math.abs(share(LITTLE) - 10_000 / 470_000) < 0.004);
  assert.ok(share([...DRAWN, [600, 450, 800, 470]]) > HARDLY_CHANGED, 'one platform is a correction');
  // The same ground made to kill
  assert.ok(Math.abs(share([FLOOR, ...ISLANDS.slice(1), [200, 300, 400, 400, 5]]) - 20_000 / 460_000) < 0.004);
  assert.ok(share([FLOOR, ISLANDS[0], ISLANDS[1]]) < MUCH_CHANGED);
  assert.ok(share(MUCH) > MUCH_CHANGED);
  assert.ok(share(DRAWN.map(([x0, y0, x1, y1]) => [x0, y0 + 40, x1, y1 + 40])) > MUCH_CHANGED);
  assert.ok(share([...DRAWN, [2200, 600, 3200, 800]]) > MUCH_CHANGED, 'new ground beside the old');
  assert.equal(groundChange(createEmptyMap({ title: 'x', texture: 'default.bmp' }), [drawn]), undefined);
});

test('a part drawn again is no correction, whether it was kept or undone', () => {
  const drawn = mapOf(DRAWN), hill: Box = [800, 420, 1200, 600], outline = [{ x: 700, y: 400 }, { x: 1300, y: 400 }, { x: 1300, y: 620 }, { x: 700, y: 620 }];
  const again = [{ outlines: [outline], map: mapOf([...DRAWN, hill]) }];
  const kept = groundChange(mapOf([...DRAWN, hill]), [drawn], again)!;
  assert.deepEqual([kept.share, kept.parts.length], [0, 1]);
  assert.ok(groundChange(mapOf([...DRAWN, hill]), [drawn])!.share > MUCH_CHANGED);
  const undone = groundChange(drawn, [drawn], again)!;
  assert.deepEqual([undone.share, undone.parts.length], [0, 0]);
  // With another number of polygons the drawing has another outline. The nearest one is what he worked on.
  const coarse = mapOf([[0, 580, 2000, 800], ...ISLANDS]);
  assert.deepEqual([groundChange(coarse, [drawn, coarse])!.drawing, groundChange(coarse, [drawn, coarse])!.share], [1, 0]);
  const frame = { left: 0, top: 0, width: 16, height: 16 };
  assert.deepEqual([...insideRings([[{ x: 8, y: 8 }, { x: 24, y: 8 }, { x: 24, y: 16 }, { x: 8, y: 16 }]], frame)].flatMap((v, i) => (v ? [i] : [])),
    [34, 35, 36, 37, 50, 51, 52, 53]);
});

test('a drawing is kept beside the map it became, and a later save takes the place of the one before', async t => {
  const { dir, kept, corrected, files } = await store(t, 'request-1-0');
  const drawn = bytes(mapOf(DRAWN)), little = bytes(mapOf(LITTLE)), much = bytes(mapOf(MUCH));
  corrected.opened('request-1-0', drawn, kept);
  corrected.opened('request-1-0', drawn, kept);
  assert.deepEqual(files(), ['request-1-0.drawn-0.pms.gz', 'request-1-0.json', 'request-1-0.lists.json', 'request-1-0.planes.gz']);
  const from = { drawing: 'request-1-0' }, save = (name: string, pms: Buffer) => corrected.saving(from)(name, pms, kept);

  // Saved as it was drawn it is a drawing, and nothing was corrected.
  save('ctf_new', drawn);
  assert.deepEqual([corrections(dir, [entry('ctf_new', drawn)], nobody).pairs, correctedFiles(dir)], [[], []]);
  save('ctf_new', little);
  const now = entry('ctf_new', little), { own, pairs: [pair, ...more] } = corrections(dir, [now], nobody);
  assert.deepEqual([own.size, more.length, pair.map, pair.mode, pair.seed, pair.model, pair.drawnAt], [0, 0, now, 'ctf', 7, '2026-12-22', '2026-12-25T10:00:00.000Z']);
  assert.deepEqual(pair.drawings().map(map => map.polygons.length), [8]);
  assert.ok(pair.changed > HARDLY_CHANGED && pair.changed < MUCH_CHANGED);
  assert.deepEqual(correctedFiles(dir).map(name => path.posix.basename(name)).sort(), files().filter(name => !name.endsWith('planes.gz')), 'the copies of his work take all but the planes');
  // The planes stay when the drawing is not among the last ones any more.
  kept.remove('request-1-0');
  assert.ok(files().includes('request-1-0.planes.gz'));

  const further = bytes(mapOf([...LITTLE, [600, 450, 700, 480]]));
  save('ctf_new', further);
  assert.deepEqual(corrections(dir, [entry('ctf_new', further)], nobody).pairs.map(({ map }) => map.id), ['ctf_new']);
  // Now it is a map he made as well
  save('ctf_new', much);
  const made = corrections(dir, [entry('ctf_new', much)], nobody);
  assert.deepEqual([[...made.own], made.pairs.map(({ map }) => map.id)], [[parsePmsSummary(much).ground], ['ctf_new']]);
  // Hardly anything is left of the drawing
  const other = bytes(mapOf([[0, 100, 1900, 260]]));
  save('ctf_new', other);
  const remade = corrections(dir, [entry('ctf_new', other)], nobody);
  assert.deepEqual([[...remade.own], remade.pairs], [[parsePmsSummary(other).ground], []]);
  // Undone again and saved
  save('ctf_new', drawn);
  const undone = corrections(dir, [entry('ctf_new', drawn)], nobody);
  assert.deepEqual([undone.own.size, undone.pairs.length], [0, 0]);
  assert.equal(corrected.saving({})('dm_own', much, kept), undefined, 'a map of his own is no drawing');
});

test('the pair follows the map under every name, and ends when it is excluded or gone', async t => {
  const { dir, kept, corrected } = await store(t, 'request-1-0');
  const little = bytes(mapOf(LITTLE)), more = bytes(mapOf([...LITTLE, [600, 450, 700, 480]])), much = bytes(mapOf(MUCH));
  corrected.opened('request-1-0', bytes(mapOf(DRAWN)), kept);
  corrected.saving({ drawing: 'request-1-0' })('ctf_new', little, kept);
  const pairs = (maps: ReturnType<typeof entry>[], excluded: (map: { crc32: number }) => boolean = nobody) => corrections(dir, maps, excluded).pairs.map(({ map }) => map.id);
  assert.deepEqual(pairs([entry('ctf_renamed', little)]), ['ctf_renamed']);
  assert.deepEqual(pairs([]), [], 'deleted');
  assert.deepEqual(pairs([entry('ctf_new', little)], () => true), []);
  // The excluded file is gone, a copy with another title is there
  const titled = bytes({ ...parsePmsFull(little), mapName: 'other' }), { crc32 } = parsePmsSummary(little);
  assert.deepEqual(pairs([entry('ctf_titled', titled)], map => map.crc32 === crc32), []);

  // Opened from the library another day and saved under another name: one lesson, from the last map
  const file = path.join(dir, 'ctf_new.pms');
  fs.writeFileSync(file, little);
  corrected.saving({ file: { fullPath: file, ground: parsePmsSummary(little).ground } })('ctf_second', more, kept);
  const both = [entry('ctf_new', little), entry('ctf_second', more)];
  assert.deepEqual(pairs(both), ['ctf_second']);
  assert.deepEqual(pairs(both.slice(0, 1)), ['ctf_new'], 'the last one was deleted');
  // The drawing itself saved once more takes nothing from the map he corrected.
  const drawn = bytes(mapOf(DRAWN));
  corrected.saving({ drawing: 'request-1-0' })('ctf_plain', drawn, kept);
  assert.deepEqual(pairs([...both, entry('ctf_plain', drawn)]), ['ctf_second']);
  // Of two windows with one drawing the other made much of it: that map is his, and the last one is the pair
  corrected.saving({ drawing: 'request-1-0' })('ctf_window', much, kept);
  corrected.saving({ drawing: 'request-1-0' })('ctf_second', more, kept);
  const { own, pairs: [last, ...others] } = corrections(dir, [...both, entry('ctf_window', much)], nobody);
  assert.deepEqual([[...own], last.map.id, others.length], [[parsePmsSummary(much).ground], 'ctf_second', 0]);
});

test('drawings of an older version: smoothed floors stay a drawing, and a correction is measured from the file', async t => {
  const { dir, kept, corrected } = await store(t);
  assert.deepEqual([corrections(dir, [], nobody).pairs, correctedFiles(dir)], [[], []], 'no folder yet');
  const drawn = bytes(mapOf(DRAWN)), file = { fullPath: path.join(dir, 'ctf_old.pms'), ground: parsePmsSummary(drawn).ground };
  corrected.grounds.note(drawn);
  fs.writeFileSync(file.fullPath, drawn);
  const smooth = bytes(mapOf(DRAWN.map(([x0, y0, x1, y1]) => [x0, y0 + 2, x1, y1]))), little = bytes(mapOf(LITTLE));
  const keep = corrected.saving({ file });
  fs.writeFileSync(file.fullPath, smooth);
  keep('ctf_old', smooth, kept);
  assert.ok(drawnGrounds(dir).has(parsePmsSummary(smooth).ground!));
  assert.equal(corrections(dir, [entry('ctf_old', smooth)], nobody).pairs.length, 0);
  corrected.saving({ file: { ...file, ground: parsePmsSummary(smooth).ground } })('ctf_old', little, kept);
  assert.equal(corrections(dir, [entry('ctf_old', little)], nobody).pairs[0].map.id, 'ctf_old');
});

test('drawings that were opened and never saved make room, those that became a map stay', async t => {
  const drawn = bytes(mapOf(DRAWN)), ids = Array.from({ length: 45 }, (_, i) => 'request-' + i + '-0'), { dir, kept, corrected, files } = await store(t);
  for (const id of ids) {
    await kept.keep({ id, at: '2026-12-25T10:00:00.000Z', seed: 7, seconds: 1, device: 'card', detail: 'normal', request: { requestId: id, mode: 'ctf', seed: 7 } },
      { left: 0, top: 0, width: 8, height: 8, spawns: [], props: [], colliders: [], globals: null }, new Uint8Array(64));
    corrected.opened(id, drawn, kept);
    if (id === ids[0]) corrected.saving({ drawing: id })('ctf_first', bytes(mapOf(LITTLE)), kept);
  }
  const there = files().filter(name => name.endsWith('.drawn-0.pms.gz')).map(name => name.split('.')[0]);
  assert.equal(there.length, 41);
  assert.ok(there.includes(ids[0]) && !there.includes(ids[1]));
  // Too large, the planes go first
  const tight = new CorrectedDrawings(dir, 100), last = 'request-99-0';
  await kept.keep({ id: last, at: '2026-12-25T11:00:00.000Z', seed: 7, seconds: 1, device: 'card', detail: 'normal', request: { requestId: last, mode: 'ctf', seed: 7 } },
    { left: 0, top: 0, width: 8, height: 8, spawns: [], props: [], colliders: [], globals: null }, new Uint8Array(64));
  tight.opened(last, drawn, kept);
  assert.ok(files().filter(name => name.endsWith('.planes.gz')).length < 5);
  assert.equal(corrections(dir, [entry('ctf_first', bytes(mapOf(LITTLE)))], nobody).pairs.length, 1);
});

test('a training takes a drawing that was changed much as a map of his, and one changed a little only as a pair', async t => {
  const { dir, kept } = await store(t, 'request-1-0', 'request-2-0'), generator = path.join(dir, 'data', 'generator'), maps = path.join(dir, 'soldat', 'maps');
  // The store of a data folder in the place the exporter looks for it
  const other: Box[] = [[0, 900, 1500, 1000], [100, 100, 500, 200]], inPlace = new CorrectedDrawings(generator);
  fs.mkdirSync(maps, { recursive: true });
  fs.mkdirSync(generator, { recursive: true });
  fs.writeFileSync(path.join(dir, 'data', 'config.json'), JSON.stringify({ soldatPath: path.join(dir, 'soldat') }));
  const write = (name: string, boxes: Box[]) => { const pms = bytes(mapOf(boxes)); fs.writeFileSync(path.join(maps, name + '.pms'), pms); return pms; };
  inPlace.opened('request-1-0', bytes(mapOf(DRAWN)), kept);
  const little = write('ctf_little', LITTLE), saved = entry('ctf_little', little);
  inPlace.saving({ drawing: 'request-1-0' })('ctf_little', little, kept);
  inPlace.opened('request-2-0', bytes(mapOf(other)), kept);
  inPlace.saving({ drawing: 'request-2-0' })('ctf_much', write('ctf_much', [other[0], [900, 300, 1400, 500]]), kept);
  write('ctf_plain', [[0, 0, 300, 700], [600, 0, 900, 700]]);
  const good = entry('ctf_good', write('ctf_good', [[0, 0, 900, 60], [0, 500, 900, 560], [0, 0, 60, 500]]));
  const db = openStore(generator);
  db.prepare('INSERT INTO training_source(id,crc32,fileSize,rating,categoryId) VALUES(?,?,?,?,?)').run('ctf_good', good.crc32, good.fileSize, 4, 1);
  db.close();

  const exporter = pathToFileURL(fileURLToPath(new URL('../scripts/ai/mapgen/export-dataset.ts', import.meta.url))).href;
  fs.writeFileSync(path.join(dir, 'jobs.mts'), `import {libraryJobs} from ${JSON.stringify(exporter)};
const {jobs,skipped,corrected,notes}=await libraryJobs();
console.log(JSON.stringify({jobs:Object.fromEntries(jobs.map(j=>[j.name,[j.weight,j.stars,!!j.corrected]])),skipped,notes,pairs:corrected.map(p=>[p.map.baseName,p.mode,p.drawings().length])}));
process.exit(0);`);
  const { status, stdout, stderr } = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), path.join(dir, 'jobs.mts')], { cwd: dir, encoding: 'utf8', windowsHide: true, timeout: 120_000 });
  assert.equal(status, 0, stderr);
  const found = JSON.parse(stdout.trim().split(/\r?\n/).at(-1)!);
  // As much as a map with four stars, without counting as one he rated
  assert.deepEqual(found.jobs, { ctf_much: [found.jobs.ctf_good[0], 0, true], ctf_plain: [1, 0, false], ctf_good: [found.jobs.ctf_good[0], 4, false] });
  assert.ok(found.jobs.ctf_much[0] > 1);
  assert.deepEqual([found.skipped['drawn by the Map AI'], found.pairs], [1, [['ctf_little', 'ctf', 1]]]);
  assert.match(found.notes.join('\n'), /1 drawings of the Map AI whose ground you changed much/);
  const { excluded, drawn } = trainingLibrary(generator, [saved]);
  assert.deepEqual([excluded(saved), drawn(saved)], [true, true]);
});

test('the rows of a pair differ only where something was corrected, and a part drawn again stands in the first', () => {
  const hill: Box = [800, 420, 1200, 600], outline = [{ x: 700, y: 400 }, { x: 1300, y: 400 }, { x: 1300, y: 620 }, { x: 700, y: 620 }];
  const redrawn = mapOf([...DRAWN, hill], { spawnpoints: [spawn(1000, 400, 1), spawn(100, 580, 2, 1)] });
  const finished = mapOf([...LITTLE, hill, [0, 600, 2000, 700, 3]], { spawnpoints: [spawn(1000, 400, 1), spawn(100, 580, 2, 1)] });
  const { frame, drawn, corrected, changed } = pairRows(finished, [mapOf(DRAWN, { spawnpoints: [spawn(1000, 560, 1), spawn(100, 580, 2, 1)] })], [{ outlines: [outline], map: redrawn }], {})!;
  const area = frame.width * frame.height, across = frame.width / CELL_PIXELS, cells = new Set(changed);
  assert.equal(drawn.planes.length, DATASET_PLANES.length * area);
  let differ = 0;
  for (let i = 0; i < area; i++) if (drawn.planes[i] !== corrected.planes[i]) {
    differ++;
    assert.ok(cells.has(Math.floor(i / frame.width / CELL_PIXELS) * across + Math.floor(i % frame.width / CELL_PIXELS)));
  }
  assert.equal(differ, 25 * 25);
  assert.ok(cells.size < 40, 'the cells of the island and those around it');
  assert.ok(!corrected.planes.subarray(PLANE.decor * area, (PLANE.decor + 1) * area).some(Boolean), 'shading over the ground is no layer of its own');
  assert.deepEqual([drawn.spawns, corrected.spawns], [[[2, 100, 580], [1, 1000, 400]], [[1, 1000, 400], [2, 100, 580]]]);
});
