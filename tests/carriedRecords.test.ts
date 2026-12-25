import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { finishCarriedMap, followWrittenMap } from '../src/server/carriedRecords';
import { SoldatMapEditorService } from '../src/server/editorService';
import { FirstNames } from '../src/server/firstNames';
import { SoldatMapWorkshop } from '../src/server/mapFixerOptimizer';
import { GeneratedOutputRegistry } from '../src/server/safeFileWriter';
import { SoldatMapScanner } from '../src/server/soldatScanner';
import { saveTrainingCheckpoint } from '../src/server/trainingCheckpoint';
import { asideId, carryRecords, excludeCopies, mapTrainingKeys, missingRatings, openStore, RatingsMissing, storeFile, trainingLibrary } from '../src/server/trainingStore';
import { auditKey } from '../src/server/climbCollections';
import { rememberAssignment, undoAssignment } from '../src/server/trainingUndo';
import { UserDataStore } from '../src/server/userDataStore';
import type { EditorSaveRequest, OptimizeMapOptions } from '../src/shared/apiTypes';
import { parsePmsFull, soldatCrc32 } from '../src/shared/pmsParser';
import { buildSyntheticPms } from './helpers';

const bytesOf = (title: string) => Buffer.from(buildSyntheticPms({ props: 2, title }));
const fingerprint = (bytes: Uint8Array) => ({ crc32: soldatCrc32(bytes), fileSize: bytes.byteLength });

/** A game folder with rated, excluded and plain maps, a second source of maps, and the two services that write maps. */
async function library(t: TestContext) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sms-carried-'));
  const root = path.join(base, 'Soldat'), maps = path.join(root, 'maps'), other = path.join(base, 'Other'), data = path.join(base, 'data');
  const cache = path.join(data, 'cache'), backups = path.join(data, 'backups'), generator = path.join(data, 'generator'), exported = path.join(base, 'exports');
  for (const dir of [maps, path.join(other, 'Sub'), path.join(cache, 'thumbnails')]) fs.mkdirSync(dir, { recursive: true });
  for (const name of ['good', 'junk', 'plain']) fs.writeFileSync(path.join(maps, name + '.pms'), bytesOf(name));
  const scanner = new SoldatMapScanner(root, [{ id: 'mine', label: 'Mine', path: other, enabled: true, recursive: true }], [], cache, path.join(cache, 'thumbnails'));
  await scanner.scanAsync(true);
  t.after(() => {
    scanner.close();
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const registry = new GeneratedOutputRegistry(path.join(cache, 'outputs.json'));
  const editor = new SoldatMapEditorService(scanner, exported, data, backups, registry);
  const workshop = new SoldatMapWorkshop(scanner, exported, cache, backups, generator, registry);
  const judge = (id: string, bytes: Uint8Array, category: number | null, rating: number | null = null) => {
    const db = openStore(generator), { crc32, fileSize } = fingerprint(bytes);
    try {
      db.exec('BEGIN');
      db.prepare('INSERT OR REPLACE INTO training_source VALUES(?,?,?,?,?)').run(id, crc32, fileSize, category, rating);
      const { revision } = db.prepare('UPDATE training_state SET revision=revision+1 WHERE id=1 RETURNING revision').get() as { revision: number };
      rememberAssignment(db, revision, [{ after: { id, crc32, fileSize, categoryId: category, rating } }]);
      db.exec('COMMIT');
      return revision;
    } finally { db.close(); }
  };
  judge('good', bytesOf('good'), 1, 4.5);
  judge('junk', bytesOf('junk'), 6);
  const save = (sourceMapId: string | null, baseName: string, title: string, more: Partial<EditorSaveRequest> = {}) => editor.saveEditedMap({
    baseName, destination: 'soldat_maps', sourceMapId, confirmOverwrite: true, pmsBase64: bytesOf(title).toString('base64'), ...more });
  /** Ctrl+S: the editor writes again over what it wrote last. */
  const again = (id: string, title: string) => save(id, id, title, { documentId: 'a', expectedCrc32: soldatCrc32(fs.readFileSync(path.join(maps, id + '.pms'))) });
  /** What a training started this moment would know: the label of a map, and whether a file may be used. */
  const label = (id: string) => trainingLibrary(generator, scanner.getAllEntries()).labels.get(id);
  const barred = (bytes: Uint8Array) => trainingLibrary(generator, scanner.getAllEntries()).excluded(fingerprint(bytes));
  return { base, maps, other, generator, exported, scanner, workshop, judge, save, again, label, barred };
}

test('a map saved under its own name keeps its stars, its category and the way back', async t => {
  const env = await library(t);
  const step = env.judge('good', bytesOf('good'), 1, 5);
  const saved = await env.save('good', 'good', 'good again');
  assert.deepEqual(saved.records, { sameName: true, category: 'CTF', rating: 5 });
  assert.deepEqual(env.label('good'), { mode: 'ctf', category: 'CTF', rating: 5 });
  assert.equal(env.barred(bytesOf('good')), false);
  const db = openStore(env.generator);
  try { assert.deepEqual(undoAssignment(db, step, () => true), { count: 1, left: 0 }); } finally { db.close(); }
  assert.equal(env.label('good'), undefined, 'the last rating can still be undone');
  assert.equal((await env.save('plain', 'plain', 'plain again')).records, undefined, 'nothing to say about a map without a record');
});

test('an excluded map stays excluded when it is edited, and so does the file it was', async t => {
  const env = await library(t);
  assert.deepEqual((await env.save('junk', 'junk', 'junk 1', { documentId: 'a' })).records, { sameName: true, excluded: true });
  assert.equal(env.label('junk')?.mode, 'exclude');
  assert.deepEqual([env.barred(bytesOf('junk')), env.barred(bytesOf('junk 1'))], [true, true]);
  const records = Object.keys(mapTrainingKeys(env.generator)).length;
  // Saving again and again replaces the editor's own work, which no backup keeps: nothing piles up.
  for (const title of ['junk 2', 'junk 3']) await env.again('junk', title);
  assert.equal(env.label('junk')?.mode, 'exclude');
  assert.equal(Object.keys(mapTrainingKeys(env.generator)).length, records);
  assert.deepEqual([env.barred(bytesOf('junk')), env.barred(bytesOf('junk 3')), env.barred(bytesOf('plain'))], [true, true, false]);
  // A copy made outside the program has only the record of this map to keep it out.
  fs.copyFileSync(path.join(env.maps, 'junk.pms'), path.join(env.maps, 'by hand.pms'));
  await env.scanner.scanAsync(true);
  await env.again('junk', 'junk 4');
  assert.deepEqual([env.barred(bytesOf('junk 3')), env.barred(bytesOf('junk 4'))], [true, true]);
});

test('a copy under a new name takes the category or the exclusion along, never the stars', async t => {
  const env = await library(t);
  assert.deepEqual((await env.save('good', 'good_e', 'good copy')).records, { sameName: false, category: 'CTF' });
  assert.deepEqual(env.label('good_e'), { mode: 'ctf', category: 'CTF' });
  assert.deepEqual(env.label('good'), { mode: 'ctf', category: 'CTF', rating: 4.5 });
  assert.deepEqual((await env.save('junk', 'junk_e', 'junk copy')).records, { sameName: false, excluded: true });
  assert.equal(env.label('junk_e')?.mode, 'exclude');
  assert.equal((await env.save(null, 'fresh', 'fresh')).records, undefined);
  // The copy has its own stars by now: saving over it again from the first map leaves them there.
  env.judge('good_e', bytesOf('good copy'), 4, 2);
  assert.deepEqual((await env.save('good', 'good_e', 'good copy 2')).records, { sameName: true, category: 'Climb', rating: 2 });
  assert.deepEqual(env.label('good_e'), { mode: 'climb', category: 'Climb', rating: 2 });
});

test('a copy of an excluded map is excluded also where it cannot have a record of its own', async t => {
  const env = await library(t);
  // Outside the library
  const out = await env.save('junk', 'junk_out', 'junk out', { destination: 'exports_editor' });
  assert.deepEqual(out.records, { sameName: false, excluded: true });
  assert.equal(env.barred(bytesOf('junk out')), true);
  assert.equal((await env.save('good', 'good_out', 'good out', { destination: 'exports_editor' })).records, undefined);
  // Under the name of a rated map that was deleted it has a record of its own, and the rating waits.
  env.judge('gone', bytesOf('gone'), 1, 5);
  await env.save('junk', 'gone', 'junk as gone');
  assert.deepEqual([env.barred(bytesOf('junk as gone')), env.label('gone')], [true, { mode: 'exclude', category: 'Exclude' }]);
  assert.equal(JSON.parse(mapTrainingKeys(env.generator)[asideId('gone', auditKey(fingerprint(bytesOf('gone'))))])[2], 5);
});

test('an excluded map that is deleted while it is open in the editor stays excluded when it is saved', async t => {
  const env = await library(t);
  fs.rmSync(path.join(env.maps, 'junk.pms'));
  await env.scanner.scanAsync(true);
  assert.deepEqual((await env.save('junk', 'junk_late', 'junk late')).records, { sameName: false, excluded: true });
  assert.equal(env.label('junk_late')?.mode, 'exclude');
});

test('a map that has the same bytes as an excluded one stays excluded after an edit', async t => {
  const env = await library(t);
  fs.writeFileSync(path.join(env.maps, 'twin.pms'), bytesOf('junk'));
  await env.scanner.scanAsync(true);
  assert.deepEqual((await env.save('twin', 'twin', 'twin edited')).records, { sameName: true, excluded: true });
  assert.equal(env.label('twin')?.mode, 'exclude');
});

test('a category on such a map does not end the exclusion when the map is edited', async t => {
  const env = await library(t);
  fs.writeFileSync(path.join(env.maps, 'twin.pms'), bytesOf('junk'));
  await env.scanner.scanAsync(true);
  env.judge('twin', bytesOf('junk'), 1, 5);
  for (const title of ['twin 1', 'twin 2']) {
    assert.deepEqual((await env.again('twin', title)).records, { sameName: true, excluded: true, rating: 5 });
    assert.deepEqual(env.label('twin'), { mode: 'ctf', category: 'CTF', rating: 5 }, 'what he said is kept for when he lifts it');
    assert.deepEqual([env.barred(bytesOf('junk')), env.barred(bytesOf(title))], [true, true]);
  }
  assert.equal(Object.keys(mapTrainingKeys(env.generator)).filter(id => id.startsWith('excluded|')).length, 1);
});

test('copies of excluded maps that are written elsewhere are excluded by their own bytes, copies of other maps are not', async t => {
  const env = await library(t), key = (title: string) => auditKey(fingerprint(bytesOf(title)));
  const copies: [string, string][] = [[key('junk'), key('clean junk')], [key('good'), key('clean good')]];
  excludeCopies(env.generator, copies);
  excludeCopies(env.generator, copies);
  assert.deepEqual(['clean junk', 'clean good', 'junk', 'good'].map(title => env.barred(bytesOf(title))), [true, false, true, false]);
  assert.deepEqual(env.label('good'), { mode: 'ctf', category: 'CTF', rating: 4.5 });
});

test('an excluded map saved over a rated one stays excluded, and the rating of that name is kept', async t => {
  const env = await library(t);
  assert.deepEqual((await env.save('junk', 'good', 'junk as good')).records, { sameName: false, excluded: true, rating: 4.5 });
  assert.deepEqual(env.label('good'), { mode: 'ctf', category: 'CTF', rating: 4.5 });
  assert.deepEqual([env.barred(bytesOf('junk as good')), env.barred(bytesOf('good'))], [true, false]);
  // The other way round the name goes on being used for a map that may be learned from.
  env.judge('plain', bytesOf('plain'), 4);
  assert.deepEqual((await env.save('plain', 'good', 'plain as good')).records, { sameName: true, category: 'CTF', rating: 4.5 });
  assert.equal(env.barred(bytesOf('plain as good')), false);
});

test('records follow into the other sources of the library and through a change of letter case', async t => {
  const env = await library(t);
  const folder = path.join(env.other, process.platform === 'win32' ? 'sub' : 'Sub'); // typed by hand, on the disk it is Sub
  await env.save('junk', 'junk_s', 'junk in a source', { destination: 'custom', customOutputFolder: folder });
  await env.scanner.scanAsync(true);
  assert.equal(env.label('mine:Sub/junk_s')?.mode, 'exclude');
  if (process.platform !== 'win32') return;
  assert.deepEqual((await env.save('good', 'GOOD', 'good in capitals')).records, { sameName: true, category: 'CTF', rating: 4.5 });
  assert.deepEqual([env.label('GOOD')?.rating, Object.hasOwn(mapTrainingKeys(env.generator), 'good')], [4.5, false]);
});

test('a file another program put in place of a rated map does not get its stars by being saved', async t => {
  const env = await library(t);
  fs.writeFileSync(path.join(env.maps, 'good.pms'), bytesOf('another map'));
  await env.scanner.scanAsync(true);
  assert.equal((await env.save('good', 'good', 'another map edited')).records, undefined);
  assert.equal(env.label('good'), undefined);
  assert.equal(JSON.parse(mapTrainingKeys(env.generator).good)[2], 4.5, 'his record is still there to be reapplied');
});

test('the size fix and the merged copy of an excluded map are excluded as well', async t => {
  const env = await library(t);
  const fix = (mapId: string) => env.workshop.fixMap171({ mapId, removeUnusedScenery: true, maxBaseLength: 24, destination: 'soldat_maps' }, false, 'always');
  const fixed = await fix('junk');
  assert.deepEqual(fixed.records, { sameName: false, excluded: true });
  assert.equal(env.label(fixed.newMapId!)?.mode, 'exclude');
  assert.deepEqual((await fix('good')).records, { sameName: false, category: 'CTF' });
  const options: OptimizeMapOptions = { mergeBack: false, mergeMid: false, mergeFront: false, supersample: 1, maxTilePx: 2048, preserveGiantProps: false,
    giantPropThresholdPx: 1600, skipIsolatedSingleProps: false, removeUnusedScenery: true, preferClassicBmp: false, archive: true, maxBaseLength: 24,
    destination: 'soldat_maps' };
  const merged = await env.workshop.commitOptimizeSession(env.workshop.startOptimizeSession('junk', options), 'always', false);
  assert.deepEqual(merged.records, { sameName: false, excluded: true });
  assert.equal(env.label(merged.newMapId!)?.mode, 'exclude');
  assert.equal(parsePmsFull(fs.readFileSync(merged.outputMapPath)).parseWarnings.length, 0);
});

test('a map is saved also when its records cannot follow, and the answer says so', async t => {
  t.mock.method(console, 'error', () => {});
  const env = await library(t);
  saveTrainingCheckpoint(env.generator, 'maps', mapTrainingKeys(env.generator), 5);
  fs.rmSync(storeFile(env.generator));
  const saved = await env.save('good', 'good', 'good again');
  assert.deepEqual(fs.readFileSync(saved.outputPath), bytesOf('good again'));
  assert.match(saved.records!.error!, /ratings and categories are missing/);
  assert.equal(fs.existsSync(storeFile(env.generator)), false);
});

test('a map that was written right before the computer stopped gets its record at the next start', async t => {
  const env = await library(t);
  const note = path.join(env.generator, 'carried-map.json'), copy = path.join(env.maps, 'copy.pms');
  followWrittenMap(env.scanner, env.generator, 'junk', copy);
  const cutOff = fs.readFileSync(note);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fs.existsSync(note), false, 'nothing stays when the write failed');

  // Cut off before the map was written: nothing to do.
  fs.writeFileSync(note, cutOff);
  assert.equal(finishCarriedMap(env.scanner, env.generator), undefined);
  assert.deepEqual([fs.existsSync(note), env.barred(bytesOf('copy'))], [false, false]);

  // Cut off after it, with the record already there or not.
  fs.writeFileSync(copy, bytesOf('copy'));
  for (let time = 0; time < 2; time++) {
    fs.writeFileSync(note, cutOff);
    finishCarriedMap(env.scanner, env.generator);
    await env.scanner.scanAsync(true);
    assert.equal(env.label('copy')?.mode, 'exclude');
    assert.equal(Object.keys(mapTrainingKeys(env.generator)).length, 3);
  }
});

test('a map with a random ending that is edited or repaired keeps its first name, also when the computer stops right after the write', async t => {
  const env = await library(t), long = 'plain_7aa8e487', names = new FirstNames(path.join(env.base, 'first-names.json')), first = (bytes: Uint8Array) => names.all().get(auditKey(fingerprint(bytes)));
  const notes = { userData: new UserDataStore(path.join(env.base, 'user-data.json')), firstNames: names, lastDeleted: () => undefined };
  const editor = new SoldatMapEditorService(env.scanner, env.exported, path.join(env.base, 'data'), path.join(env.base, 'data', 'backups'), new GeneratedOutputRegistry(path.join(env.base, 'outputs.json')), notes);
  fs.writeFileSync(path.join(env.maps, long + '.pms'), bytesOf(long));
  await env.scanner.scanAsync(true);
  names.add({ [auditKey(fingerprint(bytesOf(long)))]: 'plain name' });
  const save = (baseName: string, title: string) => editor.saveEditedMap({ baseName, destination: 'soldat_maps', sourceMapId: long, confirmOverwrite: true, pmsBase64: bytesOf(title).toString('base64') });
  await save(long, 'edited');
  await save(long, 'edited again');
  await save('plain_e', 'with a name of its own');
  assert.deepEqual(['edited', 'edited again', long, 'with a name of its own'].map(title => first(bytesOf(title))), ['plain_name', 'plain_name', 'plain_name', undefined]);

  const file = path.join(env.maps, long + '.pms'), note = path.join(env.generator, 'carried-map.json');
  followWrittenMap(env.scanner, env.generator, long, file, notes);
  const cutOff = fs.readFileSync(note);
  await new Promise(resolve => setImmediate(resolve));
  fs.writeFileSync(file, bytesOf('cut off'));
  fs.writeFileSync(note, cutOff);
  finishCarriedMap(env.scanner, env.generator, notes);
  assert.equal(first(bytesOf('cut off')), 'plain_name');
});

test('a batch compares the ratings with the last training once, and again when somebody else changed them', async t => {
  const env = await library(t);
  for (let i = 0; i < 30; i++) env.judge('old' + i, bytesOf('old' + i), 6);
  saveTrainingCheckpoint(env.generator, 'maps', mapTrainingKeys(env.generator), 5);
  const carry = (i: number) => carryRecords(env.generator, { id: 'junk' }, { id: 'new' + i, crc32: i, fileSize: 5 });
  const last = path.join(env.generator, 'trained-maps.json'), known = fs.readFileSync(last), then = new Date(2026, 0, 1);
  fs.utimesSync(last, then, then);
  carry(0);
  // Another training slipped in under the same time shows whether anybody looks.
  fs.writeFileSync(last, JSON.stringify({ trainedAt: 5, keys: Object.fromEntries(Array.from({ length: 50 }, (_, i) => ['gone' + i, JSON.stringify([i, 7, 5, null, null])])) }));
  fs.utimesSync(last, then, then);
  assert.equal(missingRatings(env.generator)?.lost, 50);
  for (let i = 1; i < 6; i++) assert.equal(carry(i)?.excluded, true, 'not compared again');
  fs.utimesSync(last, then, new Date());
  assert.throws(() => carry(6), RatingsMissing);
  fs.writeFileSync(last, known);
  assert.equal(carry(6)?.excluded, true);
  const db = openStore(env.generator);
  try { db.exec("DELETE FROM training_source WHERE id LIKE 'old%'; UPDATE training_state SET revision=revision+1 WHERE id=1"); } finally { db.close(); }
  assert.throws(() => carry(7), RatingsMissing);
});
