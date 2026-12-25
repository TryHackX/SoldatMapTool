import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import express from 'express';
import sharp from 'sharp';
import type { MapQueryRequest, RandomName } from '../src/shared/apiTypes';
import { bulkRemovals, MOST_SELECTED, type NearCopyReport } from '../src/shared/nearCopyTypes';
import { parsePmsFull, serializePms, type PmsMapData } from '../src/shared/pmsParser';
import { auditKey } from '../src/server/climbCollections';
import { FirstNames } from '../src/server/firstNames';
import { CopyDecisions } from '../src/server/copyDecisions';
import { SoldatMapEditorService } from '../src/server/editorService';
import { RemovedMaps, type RemovedMap } from '../src/server/leftOutMaps';
import { createLibraryRouter } from '../src/server/libraryRouter';
import { GeneratedOutputRegistry } from '../src/server/safeFileWriter';
import { savedRatingListsRouter } from '../src/server/savedRatingLists';
import { SoldatMapScanner } from '../src/server/soldatScanner';
import { changedTrainingKeys, saveTrainingCheckpoint } from '../src/server/trainingCheckpoint';
import { aiCategorySummary, libraryLens, trainingLabelsRouter } from '../src/server/trainingLabels';
import { labelledLibrary, mapTrainingKeys, missingRatings, openStore, storeFile } from '../src/server/trainingStore';
import { lastAssignment, rememberAssignment, undoAssignment } from '../src/server/trainingUndo';
import { UserDataStore } from '../src/server/userDataStore';
import { buildSyntheticPms } from './helpers';

/** A small game folder, the owner's word on two of its maps, and /api/library asked over HTTP. */
async function library(t: TestContext) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sms-routes-'));
  const root = path.join(base, 'Soldat'), maps = path.join(root, 'maps'), scenery = path.join(root, 'scenery-gfx');
  for (const dir of [maps, scenery, path.join(root, 'textures')]) fs.mkdirSync(dir, { recursive: true });
  ['ctf_good', 'ctf_bad', 'ctf_plain'].forEach((name, i) => fs.writeFileSync(path.join(maps, name + '.pms'), buildSyntheticPms({ props: i + 1, title: name })));
  fs.copyFileSync(path.join(maps, 'ctf_plain.pms'), path.join(maps, 'ctf_plain_copy.pms'));
  const cache = path.join(base, 'cache'), backups = path.join(base, 'backups'), generatorDir = path.join(base, 'generator');
  fs.mkdirSync(path.join(cache, 'thumbnails'), { recursive: true });
  const scanner = new SoldatMapScanner(root, [], [], cache, path.join(cache, 'thumbnails'));
  await scanner.scanAsync(false);
  const userData = new UserDataStore(path.join(base, 'user-data.json'));
  scanner.setUserDataStore(userData);
  const judge = (id: string, category: number | null, rating: number | null) => {
    const { crc32, fileSize } = scanner.getMapEntry(id)!, db = openStore(generatorDir);
    db.prepare('INSERT INTO training_source(id,crc32,fileSize,categoryId,rating) VALUES(?,?,?,?,?)').run(id, crc32, fileSize, category, rating);
    db.exec('UPDATE training_state SET revision=revision+1 WHERE id=1');
    db.close();
  };
  judge('ctf_good', 1, 4.5);
  judge('ctf_bad', 6, null);
  userData.update('ctf_good', { favorite: true, tags: ['fun'] });

  const setting = { on: true };
  const app = express();
  app.use(express.json());
  const removed = new RemovedMaps(path.join(base, 'removed-maps.json'), backups), firstNames = new FirstNames(path.join(base, 'first-names.json'));
  const router = createLibraryRouter({ scanner, userData, generatorDir, cacheDir: cache, backupsDir: backups, decisionsFile: path.join(base, 'copy-decisions.json'), firstNames, removedMaps: () => removed.list(),
    management: { enabled: () => setting.on, set: on => { setting.on = on; } } });
  app.use('/api/library', router);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => {
    server.close(); server.closeAllConnections(); router.close();
    scanner.close();
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/library/`;
  const ask = async (route: string, body?: unknown, method = body ? 'POST' : 'GET', signal?: AbortSignal) => {
    const response = await fetch(url + route, { method, signal, ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
    return { status: response.status, body: await response.json() };
  };
  const labels = () => labelledLibrary(generatorDir, scanner.getAllEntries());
  /** Copies of one map in other bytes: each has the title of its own name, and what `change` does to it */
  const copies = async (names: string[], change: Record<string, (map: PmsMapData) => void> = {}) => {
    for (const name of names) {
      const map = parsePmsFull(buildSyntheticPms({ props: 9, title: name }));
      change[name]?.(map);
      fs.writeFileSync(path.join(maps, name + '.pms'), serializePms(map));
    }
    await scanner.scanAsync(true);
  };
  const nearCopies = async () => (await ask('near-copies?threshold=97')).body as NearCopyReport;
  return { names: router.names, firstNames, removed, judge, copies, nearCopies, base, ask, scanner, userData, generatorDir, maps, scenery, backups, setting, labels, files: () => fs.readdirSync(maps).sort() };
}
const ORIGINAL = ['ctf_bad.pms', 'ctf_good.pms', 'ctf_plain.pms', 'ctf_plain_copy.pms'];
/** The route reports what it undid; here only the answer matters. */
const quiet = (t: TestContext) => { t.mock.method(console, 'error', () => {}); t.mock.method(console, 'log', () => {}); };

test('renaming a map takes its rating, its exclusion and its own notes along', async t => {
  quiet(t);
  const env = await library(t);
  const good = await env.ask('rename', { mapId: 'ctf_good', name: 'ctf_better' });
  assert.deepEqual([good.status, good.body.mapId, good.body.meta.totalMaps ?? env.scanner.getAllEntries().length], [200, 'ctf_better', 4]);
  assert.equal((await env.ask('rename', { mapId: 'ctf_bad', name: 'ctf_worse' })).status, 200);
  const { labels, excluded } = env.labels();
  assert.deepEqual(labels.get('ctf_better'), { mode: 'ctf', category: 'CTF', rating: 4.5 });
  assert.ok(excluded(env.scanner.getMapEntry('ctf_worse')!));
  assert.deepEqual([labels.has('ctf_good'), labels.has('ctf_bad')], [false, false]);
  assert.deepEqual([env.userData.get('ctf_better')?.tags, env.userData.get('ctf_good')], [['fun'], undefined]);
  assert.deepEqual(env.files(), ['ctf_better.pms', 'ctf_plain.pms', 'ctf_plain_copy.pms', 'ctf_worse.pms']);
});

test('the saved lists follow a renamed map, unless another map still has the old name', async t => {
  quiet(t);
  const env = await library(t);
  const app = express();
  app.use(express.json(), savedRatingListsRouter(env.generatorDir));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const { id } = await (await fetch(url + 'save', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Today', list: 'ctf_good\nctf_bad.pms' }) })).json();
  const list = async () => (await (await fetch(url + id)).json()).list;
  await env.ask('rename', { mapId: 'ctf_good', name: 'ctf_better' });
  assert.equal(await list(), 'ctf_better\nctf_bad.pms');
  fs.mkdirSync(path.join(env.base, 'more'));
  fs.copyFileSync(path.join(env.maps, 'ctf_bad.pms'), path.join(env.base, 'more', 'ctf_bad.pms'));
  env.scanner.updateConfig(path.join(env.base, 'Soldat'), [{ id: 'more', path: path.join(env.base, 'more'), label: 'more', recursive: true, enabled: true }]);
  await env.scanner.scanAsync(true);
  assert.equal((await env.ask('rename', { mapId: 'ctf_bad', name: 'ctf_worse' })).status, 200);
  assert.equal(await list(), 'ctf_better\nctf_bad.pms');
});

test('the last ratings can still be undone after their map was renamed or another one deleted', async t => {
  quiet(t);
  const env = await library(t);
  const db = openStore(env.generatorDir), inLibrary = (id: string) => !!env.scanner.getMapEntry(id);
  try {
    const after = (id: string) => ({ ...(db.prepare('SELECT * FROM training_source WHERE id=?').get(id) as Parameters<typeof rememberAssignment>[2][0]['after']) });
    rememberAssignment(db, 1, [{ before: { ...after('ctf_good'), rating: 2 }, after: after('ctf_good') }]);
    rememberAssignment(db, 2, [{ after: after('ctf_bad') }]);
    assert.equal((await env.ask('rename', { mapId: 'ctf_good', name: 'ctf_better' })).status, 200);
    assert.equal((await env.ask('delete', { mapIds: ['ctf_bad'] })).status, 200);
    assert.deepEqual([lastAssignment(db, inLibrary)?.revision, lastAssignment(db, inLibrary)?.id], [1, 'ctf_better']);
    assert.deepEqual(undoAssignment(db, 1, inLibrary), { count: 1, left: 0 });
    assert.equal(env.labels().labels.get('ctf_better')?.rating, 2);
    assert.equal(after('ctf_bad').categoryId, 6, 'the deleted map stays excluded');
  } finally {
    db.close();
  }
});

test('a map whose rating or notes cannot move with it keeps its old name and all of them', async t => {
  quiet(t);
  const env = await library(t);
  const before = mapTrainingKeys(env.generatorDir);
  const unchanged = () => {
    assert.deepEqual(env.files(), ORIGINAL);
    assert.deepEqual(mapTrainingKeys(env.generatorDir), before);
    assert.ok(env.scanner.getMapEntry('ctf_bad') && env.labels().excluded(env.scanner.getMapEntry('ctf_bad')!));
  };
  // The notes fail after the exclusion has already moved.
  const move = t.mock.method(env.userData, 'move', () => { throw new Error('notes locked'); });
  let answer = await env.ask('rename', { mapId: 'ctf_bad', name: 'ctf_new' });
  assert.equal(answer.status, 409);
  assert.match(answer.body.error, /not renamed.*notes locked/);
  unchanged();
  move.mock.restore();
  // The store itself refuses.
  const db = new DatabaseSync(storeFile(env.generatorDir));
  db.exec("CREATE TRIGGER locked BEFORE UPDATE ON training_source BEGIN SELECT RAISE(ABORT,'store locked'); END");
  answer = await env.ask('rename', { mapId: 'ctf_bad', name: 'ctf_new' });
  assert.equal(answer.status, 409);
  assert.match(answer.body.error, /store locked/);
  unchanged();
  db.close();
});

test('while the ratings are missing a map is not renamed, and near copies say why they cannot be searched', async t => {
  quiet(t);
  const env = await library(t);
  saveTrainingCheckpoint(env.generatorDir, 'maps', mapTrainingKeys(env.generatorDir), 5);
  fs.rmSync(storeFile(env.generatorDir));
  const renamed = await env.ask('rename', { mapId: 'ctf_bad', name: 'ctf_new' });
  assert.equal(renamed.status, 409);
  assert.match(renamed.body.error, /2 of the 2 known from the last training/);
  const copies = await env.ask('near-copies?threshold=90');
  assert.deepEqual([copies.status, /ratings and categories are missing/.test(copies.body.error)], [503, true]);
  assert.deepEqual(env.files(), ORIGINAL);
  assert.equal(fs.existsSync(storeFile(env.generatorDir)), false);
});

test('a deleted map goes to the backups; its exclusion stays with every copy of the file', async t => {
  quiet(t);
  const env = await library(t);
  const bad = env.scanner.getMapEntry('ctf_bad')!;
  const deleted = await env.ask('delete', { mapIds: ['ctf_bad'] });
  assert.deepEqual([deleted.status, deleted.body.moved], [200, 1]);
  assert.equal(env.scanner.getMapEntry('ctf_bad') ?? null, null);
  assert.ok(fs.readdirSync(deleted.body.backupDir, { recursive: true }).some(file => String(file).endsWith('ctf_bad.pms')));
  assert.ok(env.labels().excluded(bad));
  assert.equal((await env.ask('delete', { mapIds: [] })).status, 400);
  assert.equal((await env.ask('delete', { mapIds: ['ctf_unknown', 'ctf_good'] })).status >= 400, true);
  assert.ok(env.files().includes('ctf_good.pms'));
});

test('renaming and deleting need the setting, which the same routes turn on and off', async t => {
  quiet(t);
  const env = await library(t);
  assert.deepEqual((await env.ask('manage', { enabled: false }, 'PUT')).body, { enabled: false });
  assert.deepEqual((await env.ask('manage')).body, { enabled: false });
  assert.equal((await env.ask('rename', { mapId: 'ctf_good', name: 'ctf_new' })).status, 403);
  assert.equal((await env.ask('delete', { mapIds: ['ctf_good'] })).status, 403);
  assert.equal((await env.ask('manage', { enabled: 'yes' }, 'PUT')).status, 400);
  assert.equal(env.setting.on, false);
  assert.deepEqual(env.files(), ORIGINAL);
});

test('duplicates are listed, moved to the backups, and never the last file of a map', async t => {
  quiet(t);
  const env = await library(t);
  const { body } = await env.ask('duplicates');
  assert.equal(body.groups.length, 1);
  assert.deepEqual(body.groups[0].files.map((file: { id: string }) => file.id).sort(), ['ctf_plain', 'ctf_plain_copy']);
  assert.equal((await env.ask('duplicates/move', { mapIds: ['ctf_plain', 'ctf_plain_copy'] })).status >= 400, true);
  assert.deepEqual(env.files(), ORIGINAL);
  const moved = await env.ask('duplicates/move', { mapIds: ['ctf_plain_copy'] });
  assert.deepEqual([moved.status, moved.body.moved], [200, 1]);
  assert.deepEqual(env.files(), ['ctf_bad.pms', 'ctf_good.pms', 'ctf_plain.pms']);
});

test('unused scenery is listed and moved, scenery of a map is not', async t => {
  quiet(t);
  const env = await library(t);
  const used = env.scanner.getMapEntry('ctf_good')!.sceneryAssets[0].referencedName;
  for (const name of [used, 'nobody.bmp']) fs.writeFileSync(path.join(env.scenery, name), 'picture');
  await env.scanner.scanAsync(true);
  const { body } = await env.ask('unused-scenery');
  assert.deepEqual(body.items.map((file: { name: string }) => file.name), ['nobody.bmp']);
  assert.equal((await env.ask('unused-scenery/move', { names: [] })).status, 400);
  const moved = await env.ask('unused-scenery/move', { names: ['nobody.bmp'] });
  assert.deepEqual([moved.status, moved.body.moved], [200, 1]);
  assert.deepEqual(fs.readdirSync(env.scenery), [used]);
});

test('of near copies the rated map is kept, then the excluded one, and only then a copy without any word', async t => {
  quiet(t);
  const env = await library(t);
  await env.copies(['tw_hill', 'tw_hill_a32a3', 'dm_pit', 'dm_pit_9437b']);
  env.judge('tw_hill', 6, 5);
  env.judge('tw_hill_a32a3', 3, 5);
  const suggested = async () => {
    const [group] = (await env.nearCopies()).groups;
    return [group.members.filter(m => m.suggested).map(m => m.id), bulkRemovals([group]).map(m => m.id).sort()];
  };
  // All four are copies of one map: the only one rated and not excluded stays
  assert.deepEqual(await suggested(), [['tw_hill_a32a3'], ['dm_pit', 'dm_pit_9437b', 'tw_hill']]);
  const { groups } = await env.nearCopies();
  assert.deepEqual(groups[0].members.map(m => [m.id, m.record]).slice(0, 2), [
    ['tw_hill_a32a3', { rating: 5, category: 'Trenchwars' }], ['tw_hill', { rating: 5, excluded: true }]]);
  // Without the rated one the excluded map must not be traded for a copy that would train
  assert.equal((await env.ask('delete', { mapIds: ['tw_hill_a32a3'] })).status, 200);
  assert.deepEqual(await suggested(), [['tw_hill'], ['dm_pit', 'dm_pit_9437b']]);
});

test('copies that play differently are no certain copies: polygon types, fuel and kits', async t => {
  quiet(t);
  const env = await library(t);
  await env.copies(['ctf_a', 'ctf_a_same', 'ctf_a_deadly', 'ctf_a_behind', 'ctf_a_fuel', 'ctf_a_kits'], {
    ctf_a_deadly: map => { map.polygons[0].polyType = 5; map.polygons[0].raw = undefined; },
    ctf_a_behind: map => { map.polygons[0].polyType = 24; map.polygons[0].raw = undefined; },
    ctf_a_fuel: map => { map.startJet = map.startJetGame = 25000; },
    ctf_a_kits: map => { map.medikits = 9; },
  });
  env.judge('ctf_a', 1, 3);
  const { groups } = await env.nearCopies();
  assert.equal(groups[0].members.length, 6);
  assert.deepEqual(bulkRemovals(groups.slice(0, 1)).map(m => m.id), ['ctf_a_same']);
  const { body } = await env.ask('near-copies/compare?a=ctf_a&b=ctf_a_deadly');
  assert.deepEqual(body.differences.filter((d: { params?: { label: string } }) => d.params?.label === 'Polygon types'),
    [{ message: '{label}: {from} → {to} ({count})', params: { label: 'Polygon types', from: 'Normal', to: 'Deadly', count: 1 } }]);
});

test('the copy that stays takes over the stars, the category and the marks it has none of its own for, in one step that can be undone', async t => {
  quiet(t);
  const env = await library(t);
  await env.copies(['kz_cave', 'kz_cave_d7278', 'kz_cave_b', 'dm_own', 'dm_other', 'dm_bad', 'dm_plain']);
  env.judge('kz_cave', 4, 5);
  env.judge('kz_cave_b', 4, 2);
  env.judge('dm_own', 2, 1.5);
  env.judge('dm_other', 4, 5);
  env.judge('dm_bad', 6, 4);
  env.userData.update('kz_cave', { favorite: true, tags: ['jump'] });
  const before = env.labels().keys;
  // Two deleted copies give to one map: the most stars win. A judged map keeps its word, an excluded one gives nothing.
  const { status, body } = await env.ask('delete', { mapIds: ['kz_cave', 'kz_cave_b', 'dm_other', 'dm_bad'],
    kept: [['kz_cave_b', 'kz_cave_d7278'], ['kz_cave', 'kz_cave_d7278'], ['dm_other', 'dm_own'], ['dm_bad', 'dm_plain']] });
  assert.deepEqual([status, body.moved, body.taken, body.takenProblem], [200, 4, [{ id: 'kz_cave_d7278', rating: 5, category: 'Climb' }], undefined]);
  const { labels, keys } = env.labels();
  assert.deepEqual(labels.get('kz_cave_d7278'), { mode: 'climb', category: 'Climb', rating: 5 });
  assert.deepEqual([labels.get('dm_own'), labels.get('dm_plain')], [{ mode: 'symmetric', category: 'DM', rating: 1.5 }, undefined]);
  assert.deepEqual([env.userData.get('kz_cave_d7278'), env.userData.get('kz_cave')], [{ favorite: true, tags: ['jump'] }, { favorite: true, tags: ['jump'] }]);
  // No record is lost: the deleted maps keep theirs for the day they come back
  for (const id of Object.keys(before)) assert.equal(keys[id], before[id], id);
  const db = openStore(env.generatorDir), inLibrary = (id: string) => !!env.scanner.getMapEntry(id);
  try {
    const last = lastAssignment(db, inLibrary)!;
    assert.deepEqual([last.id, last.count, last.rating, last.categoryId], ['kz_cave_d7278', 1, 5, 4]);
    assert.deepEqual(undoAssignment(db, last.revision, inLibrary), { count: 1, left: 0 });
  } finally { db.close(); }
  assert.deepEqual(env.labels().keys, before);
});

test('stars given to another file under the name of the deleted map do not go to its copy', async t => {
  quiet(t);
  const env = await library(t);
  await env.copies(['kz_cave']);
  env.judge('kz_cave', 4, 5);
  await env.copies(['kz_cave', 'kz_cave_d7278'], { kz_cave: map => { map.polygons[0].polyType = 5; map.polygons[0].raw = undefined; } });
  assert.deepEqual((await env.ask('records', { ids: ['kz_cave'] })).body.records, [], 'the replaced file is not judged');
  const before = env.labels().keys;
  const { body } = await env.ask('delete', { mapIds: ['kz_cave'], kept: [['kz_cave', 'kz_cave_d7278']] });
  assert.deepEqual([body.moved, body.taken, body.takenProblem], [1, undefined, undefined]);
  assert.deepEqual(env.labels().keys, before);
});

test('a map is deleted also when its stars cannot go to the copy, and the answer says so', async t => {
  quiet(t);
  const env = await library(t);
  await env.copies(['kz_cave', 'kz_cave_d7278']);
  env.judge('kz_cave', 4, 5);
  const db = new DatabaseSync(storeFile(env.generatorDir));
  db.exec("CREATE TRIGGER locked BEFORE INSERT ON training_source BEGIN SELECT RAISE(ABORT,'store locked'); END");
  db.close();
  const { status, body } = await env.ask('delete', { mapIds: ['kz_cave'], kept: [['kz_cave', 'kz_cave_d7278']] });
  assert.deepEqual([status, body.moved, body.taken], [200, 1, undefined]);
  assert.match(body.takenProblem, /store locked/);
  assert.equal(env.files().includes('kz_cave.pms'), false);
});

test('deleted maps whose stars their copy does not have are listed with the search and handed over at once', async t => {
  quiet(t);
  const env = await library(t);
  await env.copies(['kz_cave', 'kz_cave_b', 'kz_cave_d7278', 'kz_cave_junk']);
  env.judge('kz_cave', 4, 5);
  env.judge('kz_cave_b', 4, 2);
  env.judge('kz_cave_junk', 6, null);
  assert.deepEqual((await env.nearCopies()).ratingsLeft, []);
  assert.equal((await env.ask('delete', { mapIds: ['kz_cave', 'kz_cave_b'] })).status, 200);
  const { ratingsLeft, groups } = await env.nearCopies();
  const list = path.join(env.base, 'removed-maps.json'), known = fs.readFileSync(list);
  fs.rmSync(list);
  fs.mkdirSync(list);
  assert.deepEqual((await env.nearCopies()).groups, groups, 'the search itself does not need the list of deleted maps');
  fs.rmdirSync(list);
  fs.writeFileSync(list, known);
  const keys = ratingsLeft![0].keys;
  assert.deepEqual(ratingsLeft, [{ from: 'kz_cave', name: 'kz_cave', to: 'kz_cave_d7278', toName: 'kz_cave_d7278', score: 1, record: { rating: 5, category: 'Climb' }, keys }]);
  // Without a tick it is not offered again, until he looks at everything he had decided
  assert.equal((await env.ask('near-copies/decide', { kind: 'stars', keys, made: true })).status, 200);
  assert.deepEqual((await env.nearCopies()).ratingsLeft, []);
  assert.deepEqual((await env.ask('near-copies?threshold=97&all=1')).body.ratingsLeft, ratingsLeft);
  await env.ask('near-copies/decide', { kind: 'stars', keys, made: false });
  const pairs = ratingsLeft!.map(({ from, to }) => ({ from, to }));
  assert.deepEqual((await env.ask('near-copies/hand-over', { pairs })).body, { taken: [{ id: 'kz_cave_d7278', rating: 5, category: 'Climb' }] });
  assert.equal(env.labels().labels.get('kz_cave_d7278')?.rating, 5);
  assert.deepEqual((await env.nearCopies()).ratingsLeft, []);
  // A map of the library gives nothing away, and an unknown one takes nothing
  assert.equal((await env.ask('near-copies/hand-over', { pairs: [{ from: 'ctf_good', to: 'ctf_plain' }, { from: 'kz_cave', to: 'nope' }] })).status, 409);
});

test('of identical files the rated one is suggested, and its record goes along when another one is kept', async t => {
  quiet(t);
  const env = await library(t);
  env.judge('ctf_plain_copy', 2, 4);
  fs.copyFileSync(path.join(env.maps, 'ctf_bad.pms'), path.join(env.maps, 'ctf_awful.pms'));
  const { body } = await env.ask('duplicates');
  assert.deepEqual(body.groups.map((g: { suggestedKeepId: string }) => g.suggestedKeepId).sort(), ['ctf_bad', 'ctf_plain_copy']);
  assert.deepEqual(body.groups.flatMap((g: { files: Array<{ id: string; record?: object }> }) => g.files).find((f: { id: string }) => f.id === 'ctf_plain_copy').record,
    { rating: 4, category: 'DM' });
  const moved = await env.ask('duplicates/move', { mapIds: ['ctf_plain_copy', 'ctf_bad'] });
  assert.deepEqual([moved.body.moved, moved.body.taken.sort((a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id))],
    [2, [{ id: 'ctf_awful', excluded: true }, { id: 'ctf_plain', rating: 4, category: 'DM' }]]);
  assert.deepEqual([env.labels().labels.get('ctf_plain')?.rating, env.labels().labels.get('ctf_awful')?.mode], [4, 'exclude']);
});

test('a window about to delete maps learns which of them the owner judged', async t => {
  quiet(t);
  const env = await library(t);
  const records = async (ids: string[]) => (await env.ask('records', { ids })).body.records;
  assert.deepEqual(await records(['ctf_plain', 'ctf_good', 'ctf_bad', 'nope']),
    [{ id: 'ctf_good', rating: 4.5, category: 'CTF' }, { id: 'ctf_bad', excluded: true }]);
});

test('two to thirty selected maps are compared, with what the owner said of them and also while his ratings are missing', async t => {
  quiet(t);
  const env = await library(t);
  const ask = (ids: string[]) => env.ask('near-copies/selected', { ids });
  assert.deepEqual([(await ask(['ctf_good'])).status, (await ask(Array.from({ length: MOST_SELECTED + 1 }, (_, i) => 'm' + i))).status], [400, 400]);
  assert.equal(MOST_SELECTED, 30);
  const members = async () => (await ask(['ctf_good', 'ctf_plain'])).body.members.map((m: { id: string; record?: object }) => [m.id, m.record]);
  assert.deepEqual((await members()).sort(), [['ctf_good', { rating: 4.5, category: 'CTF' }], ['ctf_plain', undefined]]);
  saveTrainingCheckpoint(env.generatorDir, 'maps', mapTrainingKeys(env.generatorDir), 5);
  fs.rmSync(storeFile(env.generatorDir));
  assert.deepEqual((await members()).sort(), [['ctf_good', undefined], ['ctf_plain', undefined]]);
});

test('deleting reads the library not once, and a map changed since the last scan is not taken away', async t => {
  quiet(t);
  const env = await library(t), scans = t.mock.method(env.scanner, 'scanAsync');
  const { body } = await env.ask('delete', { mapIds: ['ctf_plain', 'ctf_bad'] });
  assert.deepEqual([body.moved, body.meta.totalMaps, scans.mock.callCount()], [2, 2, 0]);
  assert.deepEqual([env.scanner.getMapEntry('ctf_plain'), env.scanner.getMapEntry('ctf_plain_copy')!.duplicateCount], [null, 1]);
  fs.appendFileSync(path.join(env.maps, 'ctf_good.pms'), 'x');
  const refused = await env.ask('delete', { mapIds: ['ctf_good'] });
  assert.deepEqual([refused.status, /changed since the last scan/.test(refused.body.error)], [409, true]);
  assert.deepEqual(env.files(), ['ctf_good.pms', 'ctf_plain_copy.pms']);
});

/** What stands in the game folder, in the store and in the marks: an undo has to bring all of it back. */
const everything = (env: Awaited<ReturnType<typeof library>>) => structuredClone({
  files: env.files().map(name => [name, fs.readFileSync(path.join(env.maps, name)).toString('base64')]), records: { ...env.labels().keys }, marks: env.userData.entriesList().sort(),
  maps: env.scanner.getAllEntries().map(({ id, duplicateCount }) => [id, duplicateCount]),
});

test('one undo brings deleted maps back and takes from the copy that stayed what it had taken over', async t => {
  quiet(t);
  const env = await library(t);
  await env.copies(['kz_cave', 'kz_cave_b', 'kz_cave_d7278', 'dm_own']);
  env.judge('kz_cave', 4, 5);
  env.judge('dm_own', 2, null);
  env.userData.update('kz_cave', { favorite: true, tags: ['jump', 'cave'] });
  env.userData.update('kz_cave_d7278', { tags: ['Cave', 'dark'] });
  const before = everything(env);
  const { body } = await env.ask('delete', { mapIds: ['kz_cave', 'kz_cave_b'], kept: [['kz_cave', 'kz_cave_d7278'], ['kz_cave', 'dm_own']] });
  assert.deepEqual(body.taken.map((map: { id: string }) => map.id), ['kz_cave_d7278', 'dm_own']);
  assert.deepEqual(env.userData.get('kz_cave_d7278'), { favorite: true, tags: ['Cave', 'dark', 'jump'] });
  assert.notDeepEqual(everything(env), before);
  const undone = await env.ask('undo', body.undo);
  assert.deepEqual([undone.status, undone.body.failed, undone.body.takenProblem], [200, [], undefined]);
  assert.deepEqual(undone.body.restored, [{ id: 'kz_cave', name: 'kz_cave' }, { id: 'kz_cave_b', name: 'kz_cave_b' }]);
  assert.equal(undone.body.meta.totalMaps, before.maps.length);
  assert.deepEqual(everything(env), before);
  assert.deepEqual(fs.readdirSync(env.backups), [], 'nothing is left of the folder of the deletion');
  assert.deepEqual([(await env.ask('undo', body.undo)).status, everything(env)], [409, before]);
});

test('an undo takes the favourite mark and the tags back also from a copy that got another name since', async t => {
  quiet(t);
  const env = await library(t);
  await env.copies(['kz_cave', 'kz_cave_d7278']);
  env.userData.update('kz_cave', { favorite: true, tags: ['jump'] });
  const { body } = await env.ask('delete', { mapIds: ['kz_cave'], kept: [['kz_cave', 'kz_cave_d7278']] });
  await env.ask('rename', { mapId: 'kz_cave_d7278', name: 'kz_night' });
  assert.deepEqual(env.userData.get('kz_night'), { favorite: true, tags: ['jump'] });
  assert.deepEqual((await env.ask('undo', body.undo)).body.failed, []);
  assert.deepEqual([env.userData.get('kz_night'), env.userData.get('kz_cave')], [undefined, { favorite: true, tags: ['jump'] }]);
});

test('an undo leaves what the owner has said of the copy since, also when something else was rated in between', async t => {
  quiet(t);
  const env = await library(t);
  await env.copies(['kz_a', 'kz_a_copy', 'kz_b', 'kz_b_copy']);
  env.judge('kz_a', 4, 5);
  env.judge('kz_b', 4, 5);
  const { body } = await env.ask('delete', { mapIds: ['kz_a', 'kz_b'], kept: [['kz_a', 'kz_a_copy'], ['kz_b', 'kz_b_copy']] });
  // The way the ratings window does it: another record, a new revision and a step of its own
  const db = openStore(env.generatorDir), at = db.prepare('SELECT * FROM training_source WHERE id=?');
  const before = { ...at.get('kz_a_copy') } as unknown as Parameters<typeof rememberAssignment>[2][0]['after'];
  db.exec("UPDATE training_source SET rating=2 WHERE id='kz_a_copy'; UPDATE training_state SET revision=revision+1");
  rememberAssignment(db, Number(db.prepare('SELECT revision FROM training_state').get()!.revision), [{ before, after: { ...before, rating: 2 } }]);
  db.close();
  assert.equal((await env.ask('undo', body.undo)).body.restored.length, 2);
  const { labels } = env.labels();
  assert.deepEqual([labels.get('kz_a')?.rating, labels.get('kz_a_copy')?.rating, labels.get('kz_b')?.rating, labels.get('kz_b_copy')], [5, 2, 5, undefined]);
});

test('an undo says so when too much was rated since to take the stars from the copy', async t => {
  quiet(t);
  const env = await library(t);
  await env.copies(['kz_a', 'kz_a_copy']);
  env.judge('kz_a', 4, 5);
  const { body } = await env.ask('delete', { mapIds: ['kz_a'], kept: [['kz_a', 'kz_a_copy']] });
  const db = openStore(env.generatorDir), { crc32, fileSize } = env.scanner.getMapEntry('ctf_plain')!;
  for (let i = 1; i <= 32; i++) {
    db.exec('UPDATE training_state SET revision=revision+1');
    rememberAssignment(db, body.undo.step + i, [{ after: { id: 'ctf_plain', crc32, fileSize, categoryId: null, rating: 1 + i % 5 } }]);
  }
  db.close();
  const undone = (await env.ask('undo', body.undo)).body;
  assert.deepEqual([undone.restored.length, undone.takenProblem], [1, 'This change of the ratings can no longer be undone.']);
  assert.deepEqual([env.labels().labels.get('kz_a')?.rating, env.labels().labels.get('kz_a_copy')?.rating], [5, 5]);
});

test('a map does not come back over another file; the copy keeps the stars until it can', async t => {
  quiet(t);
  const env = await library(t);
  await env.copies(['kz_cave', 'kz_cave_d7278']);
  env.judge('kz_cave', 4, 5);
  const { body } = await env.ask('delete', { mapIds: ['kz_cave'], kept: [['kz_cave', 'kz_cave_d7278']] });
  const place = path.join(env.maps, 'kz_cave.pms');
  fs.writeFileSync(place, 'something else');
  const refused = await env.ask('undo', body.undo);
  assert.deepEqual([refused.status, refused.body.restored, refused.body.failed.length], [200, [], 1]);
  assert.match(refused.body.failed[0].error, /kz_cave\.pms already exists/);
  assert.equal(fs.readFileSync(place, 'utf8'), 'something else');
  assert.equal(env.labels().labels.get('kz_cave_d7278')?.rating, 5);
  fs.rmSync(place);
  assert.equal((await env.ask('undo', body.undo)).body.restored.length, 1);
  assert.deepEqual([env.labels().labels.get('kz_cave')?.rating, env.labels().labels.get('kz_cave_d7278')], [5, undefined]);
});

test('the deleted maps are listed with the word of the owner, compared with the library and put back in one step', async t => {
  quiet(t);
  const env = await library(t);
  await env.copies(['kz_cave', 'kz_cave_d7278', 'kz_twin']);
  fs.copyFileSync(path.join(env.maps, 'kz_twin.pms'), path.join(env.maps, 'kz_twin_b.pms'));
  await env.scanner.scanAsync(false);
  env.judge('kz_cave', 4, 5);
  const before = everything(env);
  for (const id of ['kz_cave', 'ctf_bad', 'kz_twin']) assert.equal((await env.ask('delete', { mapIds: [id] })).status, 200);
  const removed = async () => (await env.ask('removed')).body.maps as Array<{ file: string; name: string; deleted: string; record?: object; same?: string }>;
  let maps = await removed();
  // The newest first; of a map whose file is still in the library under another name the list says so
  assert.deepEqual(maps.map(map => [map.name, map.record, map.same]), [['kz_twin', undefined, 'kz_twin_b'], ['ctf_bad', { excluded: true }, undefined], ['kz_cave', { rating: 5, category: 'Climb' }, undefined]]);
  assert.match(maps[0].deleted, /^\d{4}(-\d\d){5}/);
  maps = maps.slice(1);

  const cave = maps[1].file;
  const { members } = (await env.ask('removed/similar?file=' + encodeURIComponent(cave))).body;
  assert.deepEqual(members.slice(0, 2).map((map: { id: string }) => map.id), [cave, 'kz_cave_d7278']);
  const compared = await env.ask(`near-copies/compare?a=${encodeURIComponent(cave)}&b=kz_cave_d7278`);
  assert.deepEqual([compared.status, compared.body.score, compared.body.differences[0].params.left], [200, 1, 'kz_cave']);
  for (const wrong of ['../generator/training-labels.sqlite', 'deleted-maps-1/../../removed-maps.json', cave + '/../x.pms', 'kz_cave', 'C:/x.pms', '']) {
    assert.equal((await env.ask(`near-copies/compare?a=${encodeURIComponent(wrong)}&b=ctf_good`)).status, 404, wrong);
    assert.equal((await env.ask('restore', { files: [wrong] })).body.restored.length, 0, wrong);
  }

  const back = (await env.ask('restore', { files: maps.map(map => map.file) })).body;
  assert.deepEqual([back.restored.map((map: { id: string }) => map.id), back.failed, back.undo.back.map((map: { file: string }) => map.file)], [['ctf_bad', 'kz_cave'], [], maps.map(map => map.file)]);
  assert.deepEqual(everything(env).records, before.records);
  assert.deepEqual([env.labels().labels.get('kz_cave')?.rating, env.labels().excluded(env.scanner.getMapEntry('ctf_bad')!)], [5, true]);
  assert.deepEqual((await removed()).map(map => map.name), ['kz_twin']);
  const undone = (await env.ask('undo', back.undo)).body;
  assert.deepEqual([undone.moved, undone.left, undone.restored, env.files().includes('kz_cave.pms')], [2, ['ctf_bad', 'kz_cave'], [], false]);
  assert.deepEqual((await removed()).slice(1), maps, 'each lies where it lay before, with what he said of it');
});

test('a list in another language, one of a moved program and a file without a line all lead back; a strange folder does not', async t => {
  quiet(t);
  const env = await library(t);
  await env.copies(['kz_a', 'kz_b', 'kz_c', 'kz_d']);
  const undo: Array<{ folder: string }> = [];
  for (const id of ['kz_a', 'kz_b', 'kz_c', 'kz_d']) undo.push((await env.ask('delete', { mapIds: [id] })).body.undo);
  const list = (i: number) => path.join(env.backups, undo[i].folder, 'RESTORE.txt');
  fs.renameSync(list(0), path.join(path.dirname(list(0)), 'PRZYWRACANIE.txt'));
  fs.writeFileSync(list(1), fs.readFileSync(list(1), 'utf8').replaceAll(env.backups, 'D:\\elsewhere\\data\\backups'));
  fs.rmSync(list(2));
  fs.writeFileSync(list(3), fs.readFileSync(list(3), 'utf8').replace(env.maps, path.join(env.base, 'old source')));
  for (const i of [0, 1, 2]) assert.equal((await env.ask('undo', undo[i])).body.restored.length, 1, String(i));
  assert.ok(['kz_a', 'kz_b', 'kz_c'].every(id => env.scanner.getMapEntry(id)));
  const refused = (await env.ask('undo', undo[3])).body;
  assert.match(refused.failed[0].error, /old source, which is not one of your map folders any more/);
  assert.equal(fs.existsSync(path.join(env.base, 'old source')), false);
});

test('moved duplicates come back with one undo as well, and nothing is put back while Map management is off', async t => {
  quiet(t);
  const env = await library(t), before = everything(env);
  env.setting.on = false;
  const { body } = await env.ask('duplicates/move', { mapIds: ['ctf_plain_copy'] });
  assert.equal(body.meta.totalMaps, 3);
  assert.equal((await env.ask('undo', body.undo)).status, 403);
  assert.equal((await env.ask('restore', { files: ['x'] })).status, 403);
  env.setting.on = true;
  assert.equal((await env.ask('undo', body.undo)).status, 200);
  assert.deepEqual(everything(env), before);
});

test('the filter for stars keeps its list during a scan, loses only the deleted maps and has none before the first scan', async t => {
  quiet(t);
  const env = await library(t);
  let worked = 0;
  const training = trainingLabelsRouter(env.generatorDir, env.scanner, () => { worked++; return new Map(); });
  const query = { aiMinStars: 4 }, shown = () => env.scanner.queryMatchingIds(query, libraryLens(training.libraryView(), query));
  env.judge('ctf_plain', 1, 4);
  assert.deepEqual([shown(), worked], [['ctf_good', 'ctf_plain'], 1]);
  const scan = env.scanner.scanAsync(true);
  assert.deepEqual([env.scanner.getScanStatus().scanning, shown()], [true, ['ctf_good', 'ctf_plain']]);
  await scan;
  assert.equal((await env.ask('delete', { mapIds: ['ctf_plain'] })).status, 200);
  assert.deepEqual([shown(), training.libraryView()!.size, worked], [['ctf_good'], 3, 1], 'nothing is worked out again');
  await env.copies(['ctf_new']);
  assert.deepEqual([shown(), training.libraryView()!.size, worked], [['ctf_good'], 4, 2]);

  const starting = new SoldatMapScanner(path.dirname(env.maps), [], [], path.join(env.base, 'cache2'), path.join(env.base, 'cache2'));
  const view = trainingLabelsRouter(env.generatorDir, starting).libraryView();
  starting.close();
  for (const wanted of [query, { aiCategories: ['ctf'] }, { sortField: 'rating' as const }])
    assert.throws(() => libraryLens(view, wanted), { status: 503, message: 'Map index is loading' });
  assert.equal(libraryLens(view, {}), undefined, 'a list without such a filter needs no stars');
});

test('the view by AI puts the word of the owner first, and a rating, a new recognition and a new scan renew it', async t => {
  quiet(t);
  const env = await library(t);
  let sure = .9;
  const training = trainingLabelsRouter(env.generatorDir, env.scanner, (_dir, entries) =>
    new Map(entries.map(entry => [entry.id, { mode: 'climb' as const, confidence: sure, examples: 0 }])));
  const view = (minStars = 0) => aiCategorySummary(training.libraryView(), { aiMinStars: minStars });
  const listed = (query: MapQueryRequest) => [...libraryLens(training.libraryView(), query)!.allow!].sort();
  const counts = (minStars?: number) => Object.fromEntries(view(minStars).categories.map(({ id, count, own }) => [id, [count, own]]));

  // ctf_good has a category and stars of the owner already, and ctf_bad is excluded.
  assert.deepEqual(counts(), { ctf: [1, 1], exclude: [1, 1], climb: [2, 0] });
  assert.deepEqual([view().available, view().total], [true, 4]);
  assert.deepEqual(listed({ aiCategories: ['climb'] }), ['ctf_plain', 'ctf_plain_copy']);
  assert.deepEqual(listed({ aiCategories: ['ctf'] }), ['ctf_good']);
  assert.deepEqual(listed({ aiMinStars: 4 }), ['ctf_good'], 'maps without stars are no maps with few');
  assert.deepEqual(counts(4), { ctf: [1, 1] });

  // His category stays certain, whatever the recognition says, and a rating counts at once.
  env.judge('ctf_plain', 1, 4.5);
  assert.deepEqual(counts(), { ctf: [2, 2], exclude: [1, 1], climb: [1, 0] });
  assert.deepEqual(listed({ aiMinStars: 4 }), ['ctf_good', 'ctf_plain']);
  assert.equal(libraryLens(training.libraryView(), { sortField: 'rating' })!.stars.get('ctf_plain'), 4.5);

  // A training wrote a new recognition: what it is unsure of is uncertain, what he said is not.
  sure = .3;
  assert.equal(counts().uncertain, undefined, 'nothing is worked out again for nothing');
  fs.writeFileSync(path.join(env.generatorDir, 'recognition.json'), '{}');
  assert.deepEqual(counts(), { ctf: [2, 2], exclude: [1, 1], uncertain: [1, 0] });
  assert.deepEqual(listed({ aiCategories: ['uncertain'] }), ['ctf_plain_copy']);

  await env.copies(['ctf_later']);
  assert.deepEqual(counts(), { ctf: [2, 2], exclude: [1, 1], uncertain: [2, 0] });
});

test('rows of the list carry the stars of the owner, and the list comes without them when they cannot be read', async t => {
  quiet(t);
  const env = await library(t);
  let worked = 0;
  const training = trainingLabelsRouter(env.generatorDir, env.scanner, () => { worked++; return new Map(); });
  const rows = () => training.withRatings(env.scanner.queryMaps({}).items);
  const rating = (id: string) => rows().find(row => row.id === id)!.rating;
  assert.deepEqual([rating('ctf_good'), rating('ctf_bad'), worked], [4.5, undefined, 0], 'without waiting for the AI');
  assert.equal(env.scanner.getMapEntry('ctf_good')!.rating, undefined, 'the index itself stays as it is');
  const [first] = env.scanner.queryMaps({}).items;
  assert.equal(training.withRatings([{ ...first, id: 'ctf_good', crc32: 1 }])[0].rating, undefined, 'another file of that name');
  const all = rows().length;
  fs.writeFileSync(storeFile(env.generatorDir), 'no database');
  assert.equal(rows().length, all);
});

test('the check in the background says when maps came or went, also in a library without ratings', async t => {
  quiet(t);
  const env = await library(t), empty = path.join(env.base, 'no-ratings');
  fs.mkdirSync(empty);
  const app = express();
  app.use('/rated', trainingLabelsRouter(env.generatorDir, env.scanner)).use('/unrated', trainingLabelsRouter(empty, env.scanner));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const index = async (which: string) => (await (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/${which}/revision`)).json()).index;
  const before = await index('rated');
  assert.equal(await index('unrated'), before);
  assert.deepEqual(fs.readdirSync(empty), []);
  assert.equal(before, env.scanner.queryMaps({}).index);
  assert.equal(before, env.scanner.getMeta().index);
  const { body } = await env.ask('delete', { mapIds: ['ctf_plain'] });
  const after = await index('unrated');
  assert.notEqual(after, before);
  assert.deepEqual([body.meta.index, env.scanner.queryMaps({}).index], [after, after]);
});

test('a map that cannot be copied back leaves nothing half in the game folder and waits in the backups', async t => {
  quiet(t);
  const env = await library(t), { body } = await env.ask('delete', { mapIds: ['ctf_good', 'ctf_bad'] });
  t.mock.method(fs.promises, 'rename', async () => { throw Object.assign(new Error('EXDEV'), { code: 'EXDEV' }); });
  const copy = fs.promises.copyFile;
  const full = t.mock.method(fs.promises, 'copyFile', async (from: string, to: string) => {
    if (!to.includes('ctf_good.pms')) return copy(from, to);
    fs.writeFileSync(to, 'half');
    assert.equal(env.files().includes('ctf_good.pms'), false, 'a power cut now would leave no half map under this name');
    throw new Error('ENOSPC: no space left on device');
  });
  const first = (await env.ask('undo', body.undo)).body;
  assert.deepEqual([first.restored.map((map: { id: string }) => map.id), first.failed], [['ctf_bad'], [{ name: 'ctf_good.pms', error: 'ENOSPC: no space left on device' }]]);
  assert.equal(env.files().includes('ctf_good.pms'), false);
  full.mock.restore();
  assert.deepEqual((await env.ask('undo', body.undo)).body.restored, [{ id: 'ctf_good', name: 'ctf_good' }]);
  assert.deepEqual(env.files(), ORIGINAL);
});

test('deleted maps can be looked at and put back while the ratings are missing', async t => {
  quiet(t);
  const env = await library(t);
  assert.equal((await env.ask('delete', { mapIds: ['ctf_good'] })).status, 200);
  saveTrainingCheckpoint(env.generatorDir, 'maps', mapTrainingKeys(env.generatorDir), 5);
  fs.rmSync(storeFile(env.generatorDir));
  const { maps } = (await env.ask('removed')).body;
  assert.deepEqual(maps.map((map: { name: string; record?: object }) => [map.name, map.record]), [['ctf_good', undefined]]);
  assert.equal((await env.ask('removed/similar?file=' + encodeURIComponent(maps[0].file))).status, 200);
  assert.equal((await env.ask('restore', { files: [maps[0].file] })).body.restored.length, 1);
});

test('the copies of one map come with their likeness and the word of the owner, the best first', async t => {
  quiet(t);
  const env = await library(t);
  await env.copies(['kz_cave', 'kz_cave_d7278', 'kz_night', 'kz_other'], {
    kz_night: map => { map.texture = 'night.bmp'; },
    kz_other: map => { for (const { vertices } of map.polygons) for (const v of vertices) if (v.x > 0) v.y = v.y * 3 + v.x; },
  });
  env.judge('kz_cave_d7278', 4, 5);
  const of = (id: string) => env.ask('near-copies/of?id=' + encodeURIComponent(id));
  const { body: { copies } } = await of('kz_cave');
  assert.deepEqual(copies.map((copy: { id: string }) => copy.id).slice(0, 2), ['kz_cave_d7278', 'kz_night']);
  assert.deepEqual([copies[0].score, copies[0].record, copies[1].record], [1, { rating: 5, category: 'Climb' }, undefined]);
  assert.ok(copies.every((copy: { id: string; score: number }) => copy.id !== 'kz_cave' && copy.score >= 0.8 && copy.score <= 1));
  assert.ok(copies[1].score < 1);
  assert.equal((await of('gone')).status, 404);

  // Maps he has left meanwhile are not looked up, and what comes after them still is
  const looked = t.mock.method(env.scanner, 'getAllEntries');
  const left = ['ctf_good', 'ctf_bad', 'ctf_plain'].map(id => {
    const controller = new AbortController();
    const answer = env.ask('near-copies/of?id=' + id, undefined, 'GET', controller.signal).catch(() => 'left');
    return { controller, answer };
  });
  const last = of('kz_night');
  for (const { controller } of left) controller.abort();
  assert.deepEqual(await Promise.all(left.map(({ answer }) => answer)), ['left', 'left', 'left']);
  assert.equal((await last).body.copies.length > 0, true);
  // One look-up reads the list twice (the maps and the owner's word); the first one may have begun before it was left
  assert.ok(looked.mock.callCount() <= 4, String(looked.mock.callCount()));
});

/** Two copies of one map, both judged and marked: he keeps the one with the random ending */
async function pair(t: TestContext) {
  quiet(t);
  const env = await library(t), long = 'ctf_ex1_7aa8e487';
  await env.copies(['ctf_ex1', long]);
  env.judge('ctf_ex1', 1, 2);
  env.judge(long, 4, 4.5);
  env.userData.update('ctf_ex1', { tags: ['old'] });
  env.userData.update(long, { favorite: true });
  saveTrainingCheckpoint(env.generatorDir, 'maps', mapTrainingKeys(env.generatorDir), 5);
  const choose = () => env.ask('delete', { mapIds: ['ctf_ex1'], kept: [['ctf_ex1', long]], names: [[long, 'ctf_ex1']] });
  /** The label and the marks of the map with this name, and whether it is the file with the random ending */
  const said = (id: string) => ({ ...env.labels().labels.get(id), ...env.userData.get(id), long: parsePmsFull(fs.readFileSync(path.join(env.maps, id + '.pms'))).mapName === long });
  return { ...env, env, long, choose, said };
}
const OF_LONG = { mode: 'climb', category: 'Climb', rating: 4.5, favorite: true, tags: ['old'], long: true }, OF_FIRST = { mode: 'ctf', category: 'CTF', rating: 2, tags: ['old'], long: false };

test('the map that stays gets the name of the deleted one with all he said of it, and one undo brings both back as they were', async t => {
  const { env, long, choose, said } = await pair(t), before = everything(env);
  const known = mapTrainingKeys(env.generatorDir);
  for (let round = 0; round < 2; round++) {
    const { status, body } = await choose();
    assert.deepEqual([status, body.moved, body.renamed.map((map: { from: string; id: string; name: string }) => [map.from, map.id, map.name])], [200, 1, [[long, 'ctf_ex1', 'ctf_ex1']]]);
    assert.deepEqual([env.files().includes(long + '.pms'), said('ctf_ex1')], [false, OF_LONG]);
    // For a training nothing is missing and nothing has changed
    assert.deepEqual([missingRatings(env.generatorDir), changedTrainingKeys(mapTrainingKeys(env.generatorDir), known, 'maps')], [undefined, 0]);
    const undone = await env.ask('undo', body.undo);
    assert.deepEqual([undone.status, undone.body.failed, undone.body.renamed[0].id, undone.body.restored], [200, [], long, [{ id: 'ctf_ex1', name: 'ctf_ex1' }]]);
    assert.deepEqual(everything(env), before);
    assert.equal((await env.ask('undo', body.undo)).status, 409, 'once only');
  }
});

test('the deleted map has its own stars again when it comes back, also while the other map has its name', async t => {
  const { env, choose, said } = await pair(t);
  await choose();
  const removed = async () => (await env.ask('removed')).body.maps as Array<{ file: string; name: string; record?: object }>;
  let [map] = await removed();
  assert.deepEqual([map.name, map.record], ['ctf_ex1', { rating: 2, category: 'CTF' }]);
  const back = (await env.ask('restore', { files: [map.file] })).body;
  assert.deepEqual([back.failed, back.restored], [[], [{ id: 'ctf_ex1_2', name: 'ctf_ex1_2', old: 'ctf_ex1' }]]);
  assert.deepEqual([said('ctf_ex1'), said('ctf_ex1_2')], [OF_LONG, OF_FIRST]);
  // Taken back, and the other one deleted after it: the first one then finds its own name free, and the other one does not
  await env.ask('undo', back.undo);
  assert.deepEqual([(await removed()).map(one => [one.file, one.record]), said('ctf_ex1')], [[[map.file, map.record]], OF_LONG]);
  await env.ask('delete', { mapIds: ['ctf_ex1'] });
  assert.deepEqual((await env.ask('restore', { files: [map.file] })).body.restored, [{ id: 'ctf_ex1', name: 'ctf_ex1' }]);
  assert.deepEqual(said('ctf_ex1'), OF_FIRST);
  [map] = await removed();
  assert.deepEqual((await env.ask('restore', { files: [map.file] })).body.restored, [{ id: 'ctf_ex1_2', name: 'ctf_ex1_2', old: 'ctf_ex1' }]);
  assert.deepEqual([said('ctf_ex1'), said('ctf_ex1_2')], [OF_FIRST, OF_LONG]);
});

test('a map put back by hand under its name gets back what he said of it', async t => {
  const { env, long, choose, said } = await pair(t);
  const { body } = await choose();
  await env.ask('rename', { mapId: 'ctf_ex1', name: long });
  fs.copyFileSync(path.join(body.backupDir, 'Soldat (main)', 'ctf_ex1.pms'), path.join(env.maps, 'ctf_ex1.pms'));
  await env.scanner.scanAsync(false);
  assert.deepEqual(said('ctf_ex1'), { long: false });
  await env.names.returned();
  assert.deepEqual([env.labels().labels.get('ctf_ex1')?.rating, env.labels().labels.get(long)?.rating], [2, 4.5]);
});

test('favourite mark and tags come back with a map put back by hand, whatever has its name by then', async t => {
  const { env, choose, said } = await pair(t), { body } = await choose(), file = path.join(body.backupDir, 'Soldat (main)', 'ctf_ex1.pms');
  // The map with its name was deleted as well: its marks wait for it in turn
  await env.ask('delete', { mapIds: ['ctf_ex1'] });
  fs.copyFileSync(file, path.join(env.maps, 'ctf_ex1.pms'));
  await env.scanner.scanAsync(false);
  for (let start = 0; start < 2; start++) {
    await env.names.returned();
    assert.deepEqual(said('ctf_ex1'), OF_FIRST);
  }
  const removed = (await env.ask('removed')).body.maps as Array<{ file: string; record?: { rating?: number } }>;
  await env.ask('restore', { files: [removed.find(({ record }) => record?.rating === 4.5)!.file] });
  assert.deepEqual([said('ctf_ex1'), said('ctf_ex1_2')], [OF_FIRST, OF_LONG]);
});

test('a mark a map got between being put back by hand and the next start stays beside those that come back', async t => {
  const { env, long } = await pair(t), { body } = await env.ask('delete', { mapIds: ['ctf_ex1'] });
  await env.ask('rename', { mapId: long, name: 'ctf_ex1' });
  await env.ask('rename', { mapId: 'ctf_ex1', name: long });
  fs.copyFileSync(path.join(body.backupDir, 'Soldat (main)', 'ctf_ex1.pms'), path.join(env.maps, 'ctf_ex1.pms'));
  await env.scanner.scanAsync(false);
  env.userData.update('ctf_ex1', { favorite: true, tags: ['new'] });
  await env.names.returned();
  assert.deepEqual([env.userData.get('ctf_ex1'), env.userData.entriesList().filter(([id]) => id.startsWith('removed|'))], [{ favorite: true, tags: ['new', 'old'] }, []]);
});

/** The editor beside the routes, saving a new map with this title under this name */
function editorIn(env: Awaited<ReturnType<typeof library>>) {
  let deleted: RemovedMap[] = [];
  const editor = new SoldatMapEditorService(env.scanner, path.join(env.base, 'exports'), env.base, env.backups, new GeneratedOutputRegistry(path.join(env.base, 'outputs.json')),
    { userData: env.userData, firstNames: env.firstNames, lastDeleted: id => env.names.lastDeleted(id, deleted) });
  return async (baseName: string, title: string, sourceMapId: string | null = null) => {
    deleted = await env.removed.list();
    return editor.saveEditedMap({ baseName, destination: 'soldat_maps', sourceMapId, confirmOverwrite: true, pmsBase64: Buffer.from(buildSyntheticPms({ props: 4, title })).toString('base64') });
  };
}

test('a new map under the name of a deleted one starts free, and the deleted one has all he said of it when it comes back', async t => {
  quiet(t);
  const env = await library(t), save = editorIn(env), title = (id: string) => parsePmsFull(fs.readFileSync(path.join(env.maps, id + '.pms'))).mapName;
  const said = (id: string) => ({ ...env.labels().labels.get(id), ...env.userData.get(id), title: title(id) });
  const file = async (name: string) => { await env.removed.list(); const { maps } = (await env.ask('removed')).body; return maps.find((map: { file: string }) => parsePmsFull(fs.readFileSync(path.join(env.backups, map.file))).mapName === name).file as string; };
  const db = openStore(env.generatorDir), { crc32, fileSize } = env.scanner.getMapEntry('ctf_good')!;
  rememberAssignment(db, 1, [{ after: { id: 'ctf_good', crc32, fileSize, categoryId: 1, rating: 4.5 } }]);
  db.exec("INSERT INTO training_corrections VALUES('ctf_good')");
  db.close();
  saveTrainingCheckpoint(env.generatorDir, 'maps', mapTrainingKeys(env.generatorDir), 5);
  const first = said('ctf_good');

  await env.ask('delete', { mapIds: ['ctf_good'] });
  assert.equal((await save('ctf_good', 'second')).records, undefined);
  assert.deepEqual([said('ctf_good'), missingRatings(env.generatorDir)], [{ title: 'second' }, undefined]);
  // His word on the new one replaces nothing
  env.judge('ctf_good', 4, 1);
  env.userData.update('ctf_good', { tags: ['mine'] });
  await env.ask('delete', { mapIds: ['ctf_good'] });
  // The category of its source comes with a third one, as under any new name
  env.judge('ctf_plain', 2, 3);
  assert.deepEqual((await save('ctf_good', 'third', 'ctf_plain')).records, { sameName: false, category: 'DM' });
  assert.deepEqual(said('ctf_good'), { mode: 'symmetric', category: 'DM', title: 'third' });
  await env.ask('delete', { mapIds: ['ctf_good'] });

  assert.deepEqual((await env.ask('restore', { files: [await file('ctf_good')] })).body.failed, []);
  assert.deepEqual(said('ctf_good'), first);
  const undo = openStore(env.generatorDir);
  assert.ok(undo.prepare("SELECT 1 FROM training_corrections WHERE id='ctf_good'").get());
  assert.equal(undoAssignment(undo, 1, id => !!env.scanner.getMapEntry(id))?.count, 1, 'its last rating can still be undone');
  undo.close();
  await env.ask('restore', { files: [await file('second')] });
  assert.deepEqual(said('ctf_good_2'), { mode: 'climb', category: 'Climb', rating: 1, tags: ['mine'], title: 'second' });

  // An excluded map stays excluded while another one has its name
  const { crc32: crc, fileSize: size } = env.scanner.getMapEntry('ctf_bad')!;
  await env.ask('delete', { mapIds: ['ctf_bad'] });
  await save('ctf_bad', 'not bad');
  assert.deepEqual([said('ctf_bad'), env.labels().excluded({ crc32: crc, fileSize: size }), env.labels().excluded(env.scanner.getMapEntry('ctf_bad')!)], [{ title: 'not bad' }, true, false]);
  // The very file that was deleted is no new map
  await env.ask('delete', { mapIds: ['ctf_good_2'] });
  await save('ctf_good_2', 'second');
  assert.deepEqual([said('ctf_good_2').rating, said('ctf_good_2').tags], [1, ['mine']]);
});

test('a map renamed to the name of a deleted one leaves the record of that one alone, also without one of its own', async t => {
  const { env, long, said } = await pair(t);
  const { body } = await env.ask('delete', { mapIds: ['ctf_ex1'] });
  assert.equal((await env.ask('rename', { mapId: 'ctf_plain', name: 'ctf_ex1.pms' })).status, 200);
  assert.deepEqual([env.labels().labels.get('ctf_ex1'), env.userData.get('ctf_ex1')], [undefined, undefined]);
  await env.ask('rename', { mapId: 'ctf_ex1', name: 'ctf_plain' });
  assert.equal((await env.ask('undo', body.undo)).status, 200);
  assert.deepEqual([said('ctf_ex1'), env.labels().labels.get(long)?.rating], [OF_FIRST, 4.5]);
});

test('when the map that stays cannot get the name, it keeps its own with everything, and the answer says so', async t => {
  const { env, long, choose, said } = await pair(t), before = everything(env), rename = fs.promises.rename;
  const busy = t.mock.method(fs.promises, 'rename', async (from: string, to: string) => {
    if (from.endsWith(long + '.pms')) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    await rename(from, to);
  });
  const { status, body } = await choose();
  assert.deepEqual([status, body.moved, body.renamed, body.renameFailed.map((map: { name: string }) => map.name)], [200, 1, undefined, [long]]);
  assert.deepEqual([said(long), fs.existsSync(path.join(env.generatorDir, 'renamed-map.json'))], [OF_LONG, false]);
  busy.mock.restore();
  assert.equal((await env.ask('undo', body.undo)).status, 200);
  assert.deepEqual(everything(env), before);
});

test('a renaming cut off after the file got its name is finished at the next start, and only once', async t => {
  const { env, long, choose, said } = await pair(t), rename = fs.promises.rename, note = path.join(env.generatorDir, 'renamed-map.json');
  let noted: Buffer | undefined;
  const cut = t.mock.method(fs.promises, 'rename', async (from: string, to: string) => {
    if (!from.endsWith(long + '.pms')) { await rename(from, to); return; }
    noted = fs.readFileSync(note);
    throw new Error('the program ended');
  });
  await choose();
  cut.mock.restore();
  // Before the file had its name nothing happens
  fs.writeFileSync(note, noted!);
  env.names.finish();
  assert.deepEqual([said(long), fs.existsSync(note)], [OF_LONG, false]);
  fs.renameSync(path.join(env.maps, long + '.pms'), path.join(env.maps, 'ctf_ex1.pms'));
  for (let start = 0; start < 2; start++) {
    fs.writeFileSync(note, noted!);
    env.names.finish();
    await env.scanner.scanAsync(false);
    assert.deepEqual([said('ctf_ex1'), fs.existsSync(note)], [OF_LONG, false]);
  }
  const [map] = (await env.ask('removed')).body.maps;
  await env.ask('restore', { files: [map.file] });
  assert.deepEqual(said('ctf_ex1_2'), OF_FIRST);
});

test('saved lists follow the name that was chosen, and an undo gives every line its own name back', async t => {
  const { env, long, choose } = await pair(t), app = express();
  app.use(express.json(), savedRatingListsRouter(env.generatorDir));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, list = `ctf_ex1\n${long}.pms\nctf_plain`;
  const { id } = await (await fetch(url + 'save', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Today', list }) })).json();
  const text = async () => (await (await fetch(url + id)).json()).list;
  const { body } = await choose();
  assert.equal(await text(), 'ctf_ex1\nctf_ex1.pms\nctf_plain');
  await env.ask('undo', body.undo);
  assert.equal(await text(), list);
});

test('an unrated map takes over the stars and the name together, and one undo takes both from it', async t => {
  quiet(t);
  const env = await library(t), long = 'kz_cave_d7278';
  await env.copies(['kz_cave', long]);
  env.judge('kz_cave', 4, 5);
  env.userData.update('kz_cave', { favorite: true, tags: ['jump'] });
  const before = everything(env);
  const { body } = await env.ask('delete', { mapIds: ['kz_cave'], kept: [['kz_cave', long]], names: [[long, 'kz_cave']] });
  assert.deepEqual([env.labels().labels.get('kz_cave'), env.userData.get('kz_cave')], [{ mode: 'climb', category: 'Climb', rating: 5 }, { favorite: true, tags: ['jump'] }]);
  const undone = await env.ask('undo', body.undo);
  assert.deepEqual([undone.status, undone.body.failed, undone.body.takenProblem], [200, [], undefined]);
  assert.deepEqual(everything(env), before);
  // A map that stays without the name it could have had, and one with the name of a map that is there
  const refused = await env.ask('delete', { mapIds: ['kz_cave'], kept: [['kz_cave', long]], names: [[long, 'ctf_good']] });
  assert.match(refused.body.renameFailed[0].error, /ctf_good\.pms already exists/);
  await env.ask('undo', refused.body.undo);
  assert.deepEqual(everything(env), before);
});

test('several maps that stay get their names in one step, and one undo takes all of them back', async t => {
  quiet(t);
  const env = await library(t), ids = ['ctf_a', 'ctf_a_7aa8e487', 'ctf_b', 'ctf_b_98a96', 'ctf_c', 'ctf_c_98a97'];
  await env.copies(ids);
  ids.forEach((id, i) => env.judge(id, null, 1 + i / 2));
  const before = everything(env);
  const { body } = await env.ask('delete', { mapIds: ['ctf_a', 'ctf_b', 'ctf_c'], kept: [['ctf_a', 'ctf_a_7aa8e487'], ['ctf_b', 'ctf_b_98a96'], ['ctf_c', 'ctf_c_98a97']],
    // The last one cannot have the name of a map that is there
    names: [['ctf_a_7aa8e487', 'ctf_a'], ['ctf_b_98a96', 'ctf_b'], ['ctf_c_98a97', 'ctf_good']] });
  assert.deepEqual([body.renamed.length, body.renameFailed.map((map: { name: string }) => map.name)], [2, ['ctf_c_98a97']]);
  assert.deepEqual(['ctf_a', 'ctf_b', 'ctf_c_98a97', 'ctf_good'].map(id => env.labels().labels.get(id)?.rating), [1.5, 2.5, 3.5, 4.5]);
  await env.ask('undo', body.undo);
  assert.deepEqual(everything(env), before);
});

test('a map is not deleted when its name belongs to another file than the one that was decided about', async t => {
  const { env, long, choose } = await pair(t), before = everything(env), group = (await env.nearCopies()).groups[0];
  const key = (id: string) => group.members.find(m => m.id === id)!.key!;
  const { body } = await choose();
  // The window still shows the kept map under its new name while the undo gives that name back to the other file
  await env.ask('undo', body.undo);
  const stale = await env.ask('delete', { mapIds: ['ctf_ex1'], files: [['ctf_ex1', key(long)]] });
  assert.equal(stale.status, 409);
  assert.deepEqual(everything(env), before);
  assert.equal((await env.ask('delete', { mapIds: ['ctf_ex1'], files: [['ctf_ex1', key('ctf_ex1')], [long, key(long)]] })).body.moved, 1);
});

test('a map that came back under another name while its stars could not follow gets them at the next start', async t => {
  const { env, long, choose, said } = await pair(t), { body } = await choose();
  // The program ended right after the file was back, or the ratings could not be read then
  fs.copyFileSync(path.join(body.backupDir, 'Soldat (main)', 'ctf_ex1.pms'), path.join(env.maps, 'ctf_ex1_2.pms'));
  await env.scanner.scanAsync(false);
  for (let start = 0; start < 2; start++) {
    await env.names.returned();
    assert.deepEqual([env.labels().labels.get('ctf_ex1_2')?.rating, said('ctf_ex1'), env.files().includes(long + '.pms')], [2, OF_LONG, false]);
  }
});

test('of two identical files each keeps its own stars while one has the name of the other', async t => {
  quiet(t);
  const env = await library(t), long = 'ctf_ex1_7aa8e487';
  await env.copies(['ctf_ex1']);
  fs.copyFileSync(path.join(env.maps, 'ctf_ex1.pms'), path.join(env.maps, long + '.pms'));
  await env.scanner.scanAsync(false);
  env.judge('ctf_ex1', 1, 5);
  env.judge(long, 4, 2);
  const before = everything(env), rating = (id: string) => env.labels().labels.get(id)?.rating;
  const choose = () => env.ask('delete', { mapIds: ['ctf_ex1'], kept: [['ctf_ex1', long]], names: [[long, 'ctf_ex1']] });
  const { body } = await choose();
  await env.names.returned();
  assert.equal(rating('ctf_ex1'), 2);
  await env.ask('undo', body.undo);
  assert.deepEqual(everything(env), before);
  const again = (await choose()).body;
  await env.names.returned();
  const file = path.relative(env.backups, path.join(again.backupDir, 'Soldat (main)', 'ctf_ex1.pms')).replaceAll('\\', '/');
  await env.ask('restore', { files: [file] });
  assert.deepEqual([rating('ctf_ex1'), rating('ctf_ex1_2')], [2, 5]);
});

test('two copies the owner keeps both of are left out of every search until one of the files changes', async t => {
  quiet(t);
  const env = await library(t);
  await env.copies(['kz_a', 'kz_b', 'kz_c']);
  const search = async (query: string) => (await env.ask('near-copies?threshold=' + query)).body as NearCopyReport;
  const names = ({ groups }: NearCopyReport) => groups.filter(({ members }) => members.some(({ id }) => id.startsWith('kz_'))).map(({ members }) => members.map(({ id }) => id).sort());
  const first = await search('97'), group = first.groups.find(({ members }) => members.some(({ id }) => id === 'kz_a'))!;
  const key = (id: string) => group.members.find(map => map.id === id)!.key!;
  assert.deepEqual([names(first), first.hidden, group.both], [[['kz_a', 'kz_b', 'kz_c']], 0, undefined]);
  await env.ask('near-copies/decide', { kind: 'both', keys: [key('kz_b'), key('kz_a')], made: true });
  // The third map still joins the two; the group says which of them are decided
  let now = await search('97');
  assert.deepEqual([names(now), now.hidden], [[['kz_a', 'kz_b', 'kz_c']], 1]);
  assert.deepEqual(now.groups.find(({ both }) => both)!.both!.map(both => [...both].sort()), [['kz_a', 'kz_b']]);
  await env.ask('near-copies/decide', { kind: 'both', keys: [key('kz_a'), key('kz_c')], made: true });
  now = await search('95');
  assert.deepEqual([names(now), now.hidden], [[['kz_b', 'kz_c']], 2]);
  assert.deepEqual([names(await search('95&all=1')), (await search('95&all=1')).all], [[['kz_a', 'kz_b', 'kz_c']], true]);
  // A decision taken back needs no Map management; a changed file is asked about again
  env.setting.on = false;
  assert.equal((await env.ask('undo', { decided: { kind: 'both', pairs: [[key('kz_a'), key('kz_c')]] } })).status, 200);
  assert.equal((await search('97')).hidden, 1);
  await env.copies(['kz_a'], { kz_a: map => { map.mapName = 'another'; } });
  assert.equal((await search('97')).hidden, 0);
  assert.equal((await env.ask('near-copies/decide', { kind: 'both', keys: ['x', key('kz_c')], made: true })).status, 400);
});

test('a list left open learns which of its maps are gone or are other files by now', async t => {
  quiet(t);
  const env = await library(t), maps = (await env.ask('near-copies?threshold=97')).body.groups[0].members.map((map: { id: string; key: string }) => [map.id, map.key]);
  assert.deepEqual((await env.ask('near-copies/now', { maps })).body, { gone: [], records: {} });
  const { crc32, fileSize } = env.scanner.getMapEntry('ctf_bad')!;
  assert.deepEqual((await env.ask('near-copies/now', { maps: [...maps, ['ctf_gone', '1/1'], ['ctf_good', '1/1'], ['ctf_bad', `${(crc32 >>> 0).toString(16)}/${fileSize}`]] })).body,
    { gone: ['ctf_gone', 'ctf_good'], records: { ctf_bad: { excluded: true } } });
});

const NEW = 's_tree_3dt8zndavgb2o.png';
type Review = { file: string; reasons: string[]; copy?: { id: string; name: string; key: string; record?: object }; newer: number; play: string[]; swap?: true };
/** Pairs of copies: of each the first one was deleted in one go with the others, and the second one, which stayed, shows the old
 * picture of the tree (unless its name says something else). */
const PAIRS: Array<[string, string]> = [['ctf_new_1a27f', 'ctf_new'], ['kz_two', 'kz_two_d7278'], ['dm_types', 'dm_types_b'], ['dm_fuel', 'dm_fuel_b'], ['dm_same', 'dm_same_b'], ['dm_drawn', 'dm_drawn_2'], ['dm_drawn_b', 'dm_drawn_2']];
async function lost(t: TestContext) {
  quiet(t);
  const env = await library(t);
  for (const [name, side] of [['tree.png', 16], [NEW, 64]] as const) {
    await sharp({ create: { width: side, height: side, channels: 3, background: '#2f7d32' } }).png().toFile(path.join(env.scenery, name));
  }
  const more = ['dm_same_2', 'dm_same_3', 'dm_same_4'], names = [...new Set(PAIRS.flat()), 'dm_alone', 'dm_hand', 'dm_hand_b', ...more];
  await env.copies(names, Object.fromEntries(names.map(name => [name, map => {
    const pair = PAIRS.findIndex(one => one.includes(name.replace(/^dm_same_\d$/, 'dm_same'))), ground = pair === 6 ? 6 : pair < 0 ? name.startsWith('dm_hand') ? 8 : 9 : pair + 1;
    for (const { vertices } of map.polygons) for (const v of vertices) Object.assign(v, { x: v.x * (1 + ground / 10), y: v.y * (ground + 2) + v.x * (name === 'dm_alone' ? -9 : ground) });
    map.scenery[0].filename = [...PAIRS.map(([deleted]) => deleted), 'dm_alone', 'dm_hand'].includes(name) && !/dm_(fuel|same)/.test(name) ? NEW : 'tree.png';
    if (name === 'dm_types') map.polygons[0].polyType = 5;
    if (name === 'dm_fuel') map.startJet = 777;
  }])));
  env.judge('ctf_new', 1, 4);
  env.userData.update('ctf_new', { favorite: true, tags: ['snow'] });
  env.judge('kz_two', 4, 5);
  env.judge('kz_two_d7278', 4, 2);
  env.userData.update('kz_two_d7278', { tags: ['dark'] });
  const bulk = [...PAIRS.map(([deleted]) => deleted), 'dm_alone', ...more];
  assert.equal((await env.ask('delete', { mapIds: bulk })).body.moved, bulk.length);
  await env.ask('delete', { mapIds: ['dm_hand'] });
  const review = async () => {
    for (;;) {
      const { status, body } = await env.ask('removed/review');
      assert.equal(status, 200, body.error);
      if (body.maps) return body.maps as Review[];
      assert.ok(body.done <= body.total);
    }
  };
  const name = (map: { file: string }) => path.posix.basename(map.file, '.pms');
  /** The rows for the button that swaps all of them, as the window sends them */
  const swaps = async (names: Record<string, string> = {}) => (await review()).filter(({ swap }) => swap).map(row => ({ file: row.file, id: row.copy!.id, key: row.copy!.key, name: names[name(row)] }));
  /** Everything he has, and where every file in the backups lies. The list of places keeps a line of a map that came back. */
  const state = () => ({ ...everything(env), backups: (fs.readdirSync(env.backups, { recursive: true }) as string[]).filter(file => file.endsWith('.pms')).sort() });
  const mapName = (id: string) => parsePmsFull(fs.readFileSync(path.join(env.maps, id + '.pms'))).mapName;
  return { env, review, name, swaps, state, mapName };
}

test('the deleted maps whose copies lack something are listed with the copy and the reason, those deleted one by one apart', async t => {
  const { env, review, name } = await lost(t), rows = await review();
  assert.deepEqual(Object.fromEntries(rows.map(row => [name(row), [row.reasons, row.copy?.id, row.newer, row.play, !!row.swap]])), {
    ctf_new_1a27f: [['scenery'], 'ctf_new', 1, [], true], kz_two: [['scenery'], 'kz_two_d7278', 1, [], true],
    dm_types: [['scenery', 'types'], 'dm_types_b', 1, ['Polygon types'], false], dm_fuel: [['play'], 'dm_fuel_b', 0, ['Jet fuel'], false],
    // Two could take the place of one map: the one without a random ending or, as here, the first of equals
    dm_drawn_b: [['scenery'], 'dm_drawn_2', 1, [], true], dm_drawn: [['scenery'], 'dm_drawn_2', 1, [], false],
    dm_alone: [['gone'], undefined, 0, [], false], dm_hand: [['scenery'], 'dm_hand_b', 1, [], false],
  });
  assert.deepEqual(rows.find(row => name(row) === 'ctf_new_1a27f')!.copy!.record, { rating: 4, category: 'CTF' });
  const { maps } = (await env.ask('removed')).body as { maps: Array<{ name: string; bulk?: true }> };
  assert.deepEqual([maps.length, maps.filter(map => !map.bulk).map(map => map.name)], [12, ['dm_hand']]);
  // The window gets the copies the search has found, the nearest first
  const { members } = (await env.ask('removed/similar?file=' + encodeURIComponent(rows.find(row => name(row) === 'dm_types')!.file))).body;
  assert.deepEqual(members.map((map: { name: string }) => map.name), ['dm_types', 'dm_types_b']);
  // A map whose copy the owner had not kept either is no loss
  await env.ask('delete', { mapIds: ['dm_fuel_b'] });
  assert.equal((await review()).some(row => name(row) === 'dm_fuel'), false);
});

test('a map left where it is, one that was swapped and one he keeps both of are not shown again until it is taken back', async t => {
  const { env, review, name, state } = await lost(t), names = async () => (await review()).map(name).sort(), all = await names();
  const rows = await review(), row = (which: string) => rows.find(one => name(one) === which)!, key = async (which: string) => (await env.ask('removed')).body.maps.find((map: { name: string }) => map.name === which).key;
  const fuel: [string, string] = [await key('dm_fuel'), row('dm_fuel').copy!.key], alone = await key('dm_alone');
  assert.equal((await env.ask('near-copies/decide', { kind: 'deleted', keys: fuel, made: true })).status, 200);
  assert.equal((await env.ask('near-copies/decide', { kind: 'deleted', keys: [alone, alone], made: true })).status, 200);
  assert.deepEqual(await names(), all.filter(one => !['dm_fuel', 'dm_alone'].includes(one)));
  env.setting.on = false;
  assert.equal((await env.ask('undo', { decided: { kind: 'deleted', pairs: [fuel, [alone, alone]] } })).status, 200);
  env.setting.on = true;
  assert.deepEqual(await names(), all);

  const before = state(), types = row('dm_types'), both: [string, string] = [await key('dm_types'), types.copy!.key];
  const kept = (await env.ask('restore', { files: [types.file], both })).body;
  assert.deepEqual([kept.restored, kept.undo.decided], [[{ id: 'dm_types', name: 'dm_types' }], { kind: 'both', pairs: [both] }]);
  assert.deepEqual(await names(), all.filter(one => one !== 'dm_types'));
  const offered = async () => ((await env.ask('near-copies?threshold=90')).body as NearCopyReport).groups.some(({ pairs }) => pairs.some(({ a, b }) => [a, b].sort().join() === 'dm_types,dm_types_b'));
  assert.equal(await offered(), false);
  assert.equal((await env.ask('undo', kept.undo)).body.moved, 1);
  assert.deepEqual([await names(), state()], [all, before]);

  const swapped = (await env.ask('removed/swap', { maps: [{ file: types.file, id: types.copy!.id, key: types.copy!.key }] })).body;
  assert.deepEqual([swapped.failed, swapped.restored, env.files().includes('dm_types_b.pms')], [[], [{ file: types.file, copy: 'dm_types_b', id: 'dm_types', name: 'dm_types' }], false]);
  assert.deepEqual(await names(), all.filter(one => one !== 'dm_types'), 'nor the copy that went, beside the map that took its place');
  await env.ask('undo', swapped.undo);
  assert.deepEqual([await names(), state()], [all, before]);
});

test('all maps with new scenery come back in one go with the normal name, keep or take over the stars, and one undo takes everything back', async t => {
  const { env, swaps, state, mapName, review } = await lost(t), before = state(), records = Object.keys(before.records).length, rows = await review();
  const maps = await swaps({ ctf_new_1a27f: 'ctf_new', kz_two: 'kz_two' });
  saveTrainingCheckpoint(env.generatorDir, 'maps', mapTrainingKeys(env.generatorDir), 5);
  for (let round = 0; round < 2; round++) {
    const { status, body } = await env.ask('removed/swap', { maps });
    assert.deepEqual([status, body.moved, body.failed, body.renameFailed, body.takenProblem], [200, 3, [], undefined, undefined]);
    assert.deepEqual(body.restored.map((map: { copy: string; id: string }) => [map.copy, map.id]).sort(), [['ctf_new', 'ctf_new'], ['dm_drawn_2', 'dm_drawn_b'], ['kz_two_d7278', 'kz_two']]);
    assert.deepEqual(env.files().filter(file => /new|two|drawn/.test(file)), ['ctf_new.pms', 'dm_drawn_b.pms', 'kz_two.pms']);
    assert.equal(mapName('ctf_new'), 'ctf_new_1a27f', 'the file with the new scenery');
    // The one without a word of his has that of its copy, the other one its own stars and only the tag of its copy
    const { labels, keys } = env.labels();
    assert.deepEqual([labels.get('ctf_new'), env.userData.get('ctf_new')], [{ mode: 'ctf', category: 'CTF', rating: 4 }, { favorite: true, tags: ['snow'] }]);
    assert.deepEqual([labels.get('kz_two')?.rating, env.userData.get('kz_two')], [5, { tags: ['dark'] }]);
    assert.equal(Object.keys(keys).length, records + 1, 'no record is lost, and one map has one more');
    assert.equal(missingRatings(env.generatorDir), undefined);
    const undone = (await env.ask('undo', body.undo)).body;
    assert.deepEqual([undone.failed, undone.takenProblem, undone.moved, undone.restored.length], [[], undefined, 3, 3]);
    assert.deepEqual(state(), before);
    assert.deepEqual(await review(), rows);
    assert.equal((await env.ask('undo', body.undo)).status, 409, 'once only');
  }
});

test('while all maps are swapped, one that is in use and one that finds the disk full stay as they were, and the rest is done', async t => {
  const { env, swaps, state, name, review } = await lost(t), before = state(), maps = await swaps({ ctf_new_1a27f: 'ctf_new' });
  const rename = fs.promises.rename, busy = (from: string) => { throw Object.assign(new Error('EBUSY: ' + path.basename(from)), { code: 'EBUSY' }); };
  const move = t.mock.method(fs.promises, 'rename', async (from: string, to: string) => /kz_two_d7278\.pms$/.test(from) ? busy(from) : /dm_drawn_b\.pms$/.test(from)
    ? Promise.reject(Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })) : rename(from, to));
  const { body } = await env.ask('removed/swap', { maps });
  move.mock.restore();
  assert.deepEqual([body.moved, body.failed.map((one: { name: string; error: string }) => [one.name, one.error])], [1, [['dm_drawn_b.pms', 'There is no space left on the disk.'],
    ['kz_two_d7278.pms', 'Another program uses this file, or it may not be changed.']]]);
  assert.deepEqual(body.restored.map((map: { id: string }) => map.id), ['ctf_new']);
  const now = state(), others = (all: typeof now) => all.files.filter(([file]) => !file.startsWith('ctf_new'));
  assert.deepEqual([others(now), env.labels().labels.get('kz_two_d7278')?.rating], [others(before), 2]);
  assert.ok(now.backups.some(file => /kz_two\.pms$/.test(file)), 'the map whose copy stayed lies in the backups again');
  assert.deepEqual((await swaps()).map(name).sort(), ['dm_drawn_b', 'kz_two'], 'both can be tried again');
  // Now a copy cannot come back: the map that took its place stays until it is
  const stop = t.mock.method(fs.promises, 'rename', async (from: string) => busy(from));
  const refused = (await env.ask('undo', body.undo)).body;
  stop.mock.restore();
  assert.deepEqual([refused.moved, refused.restored, refused.failed.length > 0, env.files().some(file => file.startsWith('ctf_new'))], [0, [], true, true]);
  assert.deepEqual((await env.ask('undo', body.undo)).body.failed, []);
  assert.deepEqual(state(), before);

  // One place is taken for good: the other swaps are undone all the same, and their maps can be looked at again
  const again = (await env.ask('removed/swap', { maps: await swaps({ kz_two: 'kz_two' }) })).body, blocked = path.join(env.maps, 'dm_drawn_2.pms');
  assert.deepEqual([again.moved, (await review()).filter(({ swap }) => swap)], [3, []]);
  fs.writeFileSync(blocked, 'another file');
  assert.equal((await env.ask('undo', again.undo)).body.failed.length, 1);
  assert.deepEqual((await swaps()).map(name).sort(), ['ctf_new_1a27f', 'kz_two']);
  assert.equal(new CopyDecisions(path.join(env.base, 'copy-decisions.json')).made('deleted')(again.undo.decided.pairs[0][0], again.undo.decided.pairs[0][1]), false);
});

test('what was deleted together with many others stays so after most of it came back', async t => {
  const { env, swaps, review, name } = await lost(t);
  assert.equal((await env.ask('removed/swap', { maps: await swaps() })).body.moved, 3);
  const { maps } = (await env.ask('removed')).body as { maps: Array<{ name: string; bulk?: true }> };
  assert.equal(maps.find(map => map.name === 'dm_types')!.bulk, true);
  assert.deepEqual((await review()).map(name).sort(), ['dm_alone', 'dm_fuel', 'dm_hand', 'dm_types']);
});

test('a map comes back into a folder whose name has other letter case by now, and its copy goes with an undo', async t => {
  quiet(t);
  const env = await library(t), folder = path.join(env.base, 'Soldat', 'downloads', 'maps', 'Sub'), old = parsePmsFull(buildSyntheticPms({ props: 9, title: 'old' }));
  await env.copies(['dm_stays']);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'dm_gone.pms'), serializePms(old));
  await env.scanner.scanAsync(false);
  env.judge('soldat_dl:Sub/dm_gone', 2, 3);
  assert.equal((await env.ask('delete', { mapIds: ['soldat_dl:Sub/dm_gone'] })).body.moved, 1);
  fs.renameSync(folder, path.join(path.dirname(folder), 'sub'));
  const { file } = (await env.ask('removed')).body.maps[0], copy = env.scanner.getMapEntry('dm_stays')!;
  const { status, body } = await env.ask('removed/swap', { maps: [{ file, id: copy.id, key: (copy.crc32 >>> 0).toString(16) + '/' + copy.fileSize }] });
  assert.deepEqual([status, body.moved, body.failed], [200, 1, []]);
  assert.equal(env.labels().labels.get(body.restored[0].id)?.rating, 3);
  assert.deepEqual((await env.ask('undo', body.undo)).body.failed, []);
  assert.ok(env.files().includes('dm_stays.pms'));
});

test('a map that came back is said to be back also when the decision about its copy cannot be noted', async t => {
  const { env, review, name } = await lost(t), row = (await review()).find(one => name(one) === 'dm_types')!;
  const key = (await env.ask('removed')).body.maps.find((map: { name: string }) => map.name === 'dm_types').key;
  fs.mkdirSync(path.join(env.base, 'copy-decisions.json'));
  const { status, body } = await env.ask('restore', { files: [row.file], both: [key, row.copy!.key] });
  assert.deepEqual([status, body.restored?.length, body.undo?.back.length, env.files().includes('dm_types.pms')], [200, 1, 1, true]);
});

test('a swap is refused while Map management is off, never writes over a file, and says so when its copy is gone', async t => {
  const { env, swaps, name, mapName } = await lost(t), [first, ...rest] = (await swaps({ ctf_new_1a27f: 'ctf_new' })).sort((a, b) => name(a).localeCompare(name(b)));
  env.setting.on = false;
  assert.equal((await env.ask('removed/swap', { maps: [first] })).status, 403);
  env.setting.on = true;
  await env.ask('delete', { mapIds: [rest[1].id] });
  // The name wanted for the first one belongs to a map that has nothing to do with it
  const { body } = await env.ask('removed/swap', { maps: [{ ...first, name: 'dm_same_b' }, rest[1], { ...rest[0], key: '1/1' }] });
  assert.deepEqual([body.moved, body.failed.map((one: { name: string }) => one.name), body.renameFailed.map((one: { name: string }) => one.name)], [1, ['kz_two.pms', 'dm_drawn_b.pms'], ['ctf_new_1a27f']]);
  assert.deepEqual([mapName('dm_same_b'), mapName('ctf_new_1a27f'), env.files().includes('ctf_new.pms')], ['dm_same_b', 'ctf_new_1a27f', false]);
  const nothing = (await env.ask('removed/swap', { maps: [{ file: '../x.pms', id: 'ctf_good', key: '1/1' }] })).body;
  assert.deepEqual([nothing.moved, nothing.undo, nothing.failed.length], [0, undefined, 1]);
});

/** `count` maps with random endings and the first names a clean archive knew. The first three are judged, marked and in a saved list. */
async function randomNames(t: TestContext, count: number) {
  quiet(t);
  const env = await library(t), now = Array.from({ length: count }, (_, i) => `dm_map${i}_${(0x1a2b0 + i).toString(16)}`), first = now.map((_, i) => `dm_Mapa${i}`);
  await env.copies(now);
  const key = (id: string) => auditKey(env.scanner.getMapEntry(id)!), remember = (names: Record<string, string>) => env.firstNames.add(Object.fromEntries(Object.entries(names).map(([id, name]) => [key(id), name])));
  remember(Object.fromEntries(now.map((id, i) => [id, first[i]])));
  env.judge(now[0], 2, 4.5);
  env.judge(now[1], 6, null);
  env.judge(now[2], null, 3);
  env.userData.update(now[1], { favorite: true, tags: ['snow'] });
  const rows = async () => (await env.ask('first-names')).body.maps as RandomName[];
  const give = (maps: RandomName[]) => env.ask('first-names', { maps: maps.map(({ id, key }) => [id, key]) });
  return { env, now, first, remember, rows, give };
}

test('maps with a random ending are listed with their first names: free ones first, the best of several ticked, names of others with their map', async t => {
  const { env, now, remember, rows } = await randomNames(t, 7);
  // Two want one name in other letter case, one a name with characters no file has, one is too long, two names belong to other maps
  remember({ [now[2]]: 'DM_mapa0', [now[3]]: 'dm_Żółw & co!', [now[4]]: 'dm_a_name_that_is_long', [now[5]]: 'CTF_Good', [now[6]]: 'ctf_~~!' });
  const list = await rows(), row = (id: string) => list.find((map) => map.id === id);
  assert.deepEqual(list.map(({ id, firstName, suggested, holder }) => [id, firstName, !!suggested, holder?.name]), [
    [now[4], 'dm_a_name_that_is_long', false, undefined], [now[0], 'dm_Mapa0', true, undefined], [now[2], 'DM_mapa0', false, undefined], [now[1], 'dm_Mapa1', true, undefined],
    [now[3], 'dm_Zo_w_co', true, undefined], [now[5], 'CTF_Good', false, 'ctf_good']]);
  assert.deepEqual([row(now[0])!.record, row(now[1])!.record], [{ rating: 4.5, category: 'DM' }, { excluded: true }]);
  // Without stars the map with the newer pictures of the sceneries is the better one
  const { copies, scenery } = env;
  for (const [name, side] of [['tree.png', 8], [NEW, 64]] as const) await sharp({ create: { width: side, height: side, channels: 3, background: '#2f7d32' } }).png().toFile(path.join(scenery, name));
  await copies(['dm_old_aaaa1', 'dm_new_aaaa2'], { dm_old_aaaa1: map => { map.scenery[0].filename = 'tree.png'; }, dm_new_aaaa2: map => { map.scenery[0].filename = NEW; } });
  remember({ dm_old_aaaa1: 'dm_Drawn', dm_new_aaaa2: 'dm_Drawn' });
  assert.deepEqual((await rows()).filter(({ firstName }) => firstName === 'dm_Drawn').map(({ id, suggested }) => [id, !!suggested]), [['dm_new_aaaa2', true], ['dm_old_aaaa1', false]]);
});

test('fifty maps get their first names in one step, one in use keeps its own, nothing else changes, and one undo takes all back', async t => {
  const { env, now, first, rows, give } = await randomNames(t, 50), before = everything(env), list = await rows();
  assert.equal(list.filter(({ suggested }) => suggested).length, 50);
  env.setting.on = false;
  assert.equal((await give(list)).status, 403);
  env.setting.on = true;
  const rename = fs.promises.rename, scans = t.mock.method(env.scanner, 'scanAsync');
  const busy = t.mock.method(fs.promises, 'rename', async (from: string, to: string) => {
    if (path.basename(from) === now[24] + '.pms') throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
    return rename(from, to);
  });
  const { status, body } = await give(list);
  busy.mock.restore();
  assert.deepEqual([status, body.renamed.length, body.renameFailed], [200, 49, [{ name: now[24], error: 'Another program uses this file, or it may not be changed.' }]]);
  assert.equal(scans.mock.callCount(), 2, 'one scan before all of them and one after');
  // The same files and the same records under the new names, and nothing else
  const name = (id: string) => { const i = now.indexOf(id); return i < 0 || i === 24 ? id : first[i]; }, idOf = new Map<string, string>(body.renamed.map((map: { from: string; id: string }) => [map.from, map.id]));
  const after = everything(env), idNow = (id: string) => idOf.get(id) ?? id;
  assert.deepEqual(after.files.sort(), before.files.map(([file, bytes]) => [name(file.slice(0, -4)) + '.pms', bytes]).sort());
  assert.deepEqual(after.records, Object.fromEntries(Object.entries(before.records).map(([id, key]) => [idNow(id), key])));
  assert.deepEqual(after.marks.map(([id, mark]) => [id, { ...mark }]).sort(), before.marks.map(([id, mark]) => [idNow(id), { ...mark }]).sort());
  assert.equal(missingRatings(env.generatorDir), undefined);
  assert.deepEqual((await rows()).map(({ id }) => id), [now[24]], 'the one that was in use can be tried again');
  const undone = await env.ask('undo', body.undo);
  assert.deepEqual([undone.status, undone.body.failed, undone.body.renamed.length], [200, [], 49]);
  assert.deepEqual(everything(env), before);
});

test('a first name is never given over another map, nor to a file that is another one by now', async t => {
  const { env, now, rows, give } = await randomNames(t, 5), list = await rows(), before = env.files();
  // Since the list was read one name was taken, one map was changed, and two ask for the same name
  fs.copyFileSync(path.join(env.maps, 'ctf_bad.pms'), path.join(env.maps, 'DM_MAPA0.pms'));
  await env.copies([now[1]], { [now[1]]: map => { map.startJet = 5; } });
  fs.writeFileSync(path.join(env.maps, now[4] + '.pms'), buildSyntheticPms({ props: 7, title: 'by hand' }));
  const { body } = await give([...list, list.find(({ id }) => id === now[2])!]);
  assert.deepEqual(body.renamed.map((map: { from: string }) => map.from), [now[2], now[3]]);
  assert.deepEqual(body.renameFailed.map((map: { name: string }) => map.name), [now[0], now[1], now[4], now[2]]);
  assert.deepEqual(env.files(), [...before.filter(file => ![now[2], now[3]].includes(file.slice(0, -4))), 'DM_MAPA0.pms', 'dm_Mapa2.pms', 'dm_Mapa3.pms'].sort());
});

test('a map that has its first name already is not listed, and of two maps in different folders only one gets the same name', async t => {
  const { env, now, remember, rows, give } = await randomNames(t, 3), extra = path.join(env.base, 'more');
  remember({ [now[0]]: now[0].replace('_1a', '#1A') });
  fs.mkdirSync(extra);
  fs.copyFileSync(path.join(env.maps, now[1] + '.pms'), path.join(extra, now[1] + '.pms'));
  env.scanner.updateConfig(path.dirname(env.maps), [{ id: 'more', label: 'more', path: extra, enabled: true, recursive: false }]);
  await env.scanner.scanAsync(false);
  const list = await rows();
  assert.deepEqual(list.map(({ name, suggested }) => [name, !!suggested]), [[now[1], true], [now[1], false], [now[2], true]]);
  const { body } = await give(list);
  assert.deepEqual([body.renamed.length, body.renameFailed.length], [2, 1]);
  assert.equal([env.maps, extra].filter((dir) => fs.existsSync(path.join(dir, 'dm_Mapa1.pms'))).length, 1);
});

test('near copies and deleted maps carry a first name only while no map of the library has it', async t => {
  const { env, now, remember } = await randomNames(t, 3);
  remember({ [now[1]]: 'ctf_Plain' });
  const members = (await env.nearCopies()).groups.flatMap((group) => group.members).filter(({ id }) => now.includes(id));
  assert.deepEqual(members.map(({ id, firstName }) => [id, firstName]).sort(), [[now[0], 'dm_Mapa0'], [now[1], undefined], [now[2], 'dm_Mapa2']]);
  await env.ask('delete', { mapIds: [now[0]] });
  const [row] = (await env.ask('removed')).body.maps;
  assert.deepEqual([row.name, row.firstName], [now[0], 'dm_Mapa0']);
  const { body } = await env.ask('removed/similar?file=' + encodeURIComponent(row.file));
  assert.equal(body.members[0].firstName, 'dm_Mapa0');
});
