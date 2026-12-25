import assert from 'node:assert/strict';
import { ChildProcess, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import express from 'express';
import type { AutomaticTraining } from '../src/shared/courseModel';
import type { MissingRatings } from '../src/shared/trainingLabels';
import { GeneratorService } from '../src/server/generatorService';
import { readTrainingCheckpoint, saveTrainingCheckpoint, type TrainingKeys } from '../src/server/trainingCheckpoint';
import { trainingLabelsRouter } from '../src/server/trainingLabels';
import {
  labelledLibrary, mapTrainingKeys, missingRatings, openStore, RatingsMissing, storeFile, takeNames, trainingLibrary,
} from '../src/server/trainingStore';

const hour = 3600_000;
const automatic: AutomaticTraining = { enabled: true, maps: 1, scenery: 1, quietMinutes: 1, intervalMinutes: 5 };
const scanner = { isIndexReady: () => true, getMapEntry: () => null, getMapEntryWithUserData: () => null, getAllEntries: () => [], queryMatchingCompacts: () => [] };

/** 100 maps the owner judged, 40 of them excluded, and a recognition model trained on all of it; then the store
 * goes back to an older copy: 30 maps are not in it, and ten that were excluded later still have their old category. */
function owner(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sms-missing-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const dir = path.join(root, 'data', 'generator');
  const change = (work: (db: DatabaseSync) => void) => {
    const db = openStore(dir, true);
    try { work(db); db.exec('UPDATE training_state SET revision=revision+1 WHERE id=1'); } finally { db.close(); }
  };
  change(db => {
    db.exec("INSERT INTO training_category(name,folded,mode) VALUES('Junk','junk','exclude'),('Old junk','old junk','climb')");
    const id = (name: string) => db.prepare('SELECT id FROM training_category WHERE name=?').get(name)!.id as number;
    const add = db.prepare('INSERT INTO training_source(id,crc32,fileSize,categoryId,rating) VALUES(?,?,?,?,?)');
    for (let i = 0; i < 100; i++) add.run('maps/m' + i, 1000 + i, 500, i < 40 ? id(i % 2 ? 'Junk' : 'Exclude') : id('CTF'), i < 40 ? null : 0.5 + i % 10 / 2);
  });
  const keys = mapTrainingKeys(dir), trainedAt = Date.now() - 10 * hour;
  saveTrainingCheckpoint(dir, 'maps', keys, trainedAt);
  return { root, dir, keys, trainedAt, change,
    older: () => change(db => db.exec(`DELETE FROM training_source WHERE crc32 BETWEEN 1010 AND 1039;
      UPDATE training_source SET categoryId=(SELECT id FROM training_category WHERE name='DM') WHERE crc32<1010`)),
    remove: () => fs.rmSync(storeFile(dir)) };
}
/** The service with trainers that only leave their name. */
function service(dir: string, sceneryDue = false) {
  const started: string[] = [];
  const scenery: TrainingKeys = sceneryDue ? { tree: 'ok' } : {};
  const generator = new GeneratorService(dir, () => scenery, url => {
    started.push(path.basename(String(url)));
    return new ChildProcess();
  });
  generator.configure({ device: 'cpu', automatic });
  return { generator, started };
}
async function ask(t: TestContext, dir: string) {
  const app = express();
  app.use('/training', trainingLabelsRouter(dir, scanner));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/training/`;
  const post = async (route: string, body: unknown) => {
    const response = await fetch(url + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  return { post, missing: async () => await (await fetch(url + 'missing')).json() as MissingRatings | null };
}

test('a lost store is not replaced by an empty one, and nothing trains without it', t => {
  let clock = Date.now();
  t.mock.method(Date, 'now', () => clock);
  const { dir, remove } = owner(t);
  remove();
  const { generator, started } = service(dir, true);
  // The sidebar and the window ask for the ratings; that used to create an empty file.
  assert.throws(() => trainingLabelsRouter(dir, scanner).libraryView(), RatingsMissing);
  assert.throws(() => openStore(dir), RatingsMissing);
  assert.throws(() => takeNames(dir, [{ was: 'maps/m1', id: 'maps/new', crc32: 1, fileSize: 1 }]), RatingsMissing);
  assert.throws(() => labelledLibrary(dir, []), /100 of the 100/);
  assert.equal(fs.existsSync(storeFile(dir)), false);
  // An empty file somebody created before is the same loss.
  openStore(dir, true).close();
  for (const empty of [true, false]) {
    if (!empty) fs.writeFileSync(storeFile(dir), '');
    assert.throws(() => openStore(dir), RatingsMissing);
    assert.throws(() => trainingLibrary(dir, []), RatingsMissing);
    const queue = generator.status(true).queue!;
    assert.deepEqual([queue.missing?.lost, queue.missing?.total, queue.missing?.now.records], [100, 100, 0]);
    assert.equal(queue.maps.nextAt ?? queue.scenery.nextAt, undefined);
    clock += 48 * hour;
    assert.equal(generator.checkSchedule(), false);
    for (const by of [() => generator.start(), () => generator.start(true), () => generator.start(false, false, true)]) assert.equal(by(), false);
  }
  assert.deepEqual(started, []);
});

test('a new installation starts empty, and an owner who clears a few ratings himself is not asked', t => {
  const { dir, keys, change } = owner(t);
  const fresh = path.join(path.dirname(dir), 'fresh');
  assert.equal(missingRatings(fresh), undefined);
  openStore(fresh).close();
  assert.equal(labelledLibrary(fresh, []).labels.size, 0);
  change(db => db.exec('DELETE FROM training_source WHERE crc32<1020'));
  assert.equal(missingRatings(dir), undefined, 'twenty may have gone by hand');
  change(db => db.exec('DELETE FROM training_source WHERE crc32<1021'));
  assert.equal(missingRatings(dir)?.lost, 21);
  // Few records, all cleared by hand: the store has counted his edits.
  saveTrainingCheckpoint(dir, 'maps', { one: keys['maps/m1'] }, Date.now());
  change(db => db.exec('DELETE FROM training_source'));
  assert.equal(missingRatings(dir), undefined);
  openStore(dir).close();
});

test('renamed maps and maps saved again in place are not lost', t => {
  const { dir, change } = owner(t);
  change(db => db.exec("UPDATE training_source SET id='renamed/'||id WHERE crc32<1050; UPDATE training_source SET crc32=crc32+5000 WHERE crc32>=1050"));
  assert.equal(missingRatings(dir), undefined);
  assert.equal(service(dir).generator.start(), true);
});

test('an older copy of the ratings holds every training until the owner puts the rest back', async t => {
  const { dir, keys, older } = owner(t);
  older();
  const { generator, started } = service(dir);
  assert.equal(generator.checkSchedule() || generator.start(), false);
  assert.throws(() => trainingLibrary(dir, []), /30 of the 100/);
  // Tools and lists go on with what is there.
  assert.equal(labelledLibrary(dir).labels.size, 70);
  const { missing, post } = await ask(t, dir);
  const asked = (await missing())!;
  assert.deepEqual([asked.total, asked.lost, asked.changed], [100, 30, 10]);
  assert.deepEqual([asked.now, asked.added, asked.full],
    [{ records: 70, excluded: 0 }, { records: 100, excluded: 30 }, { records: 100, excluded: 40 }]);

  assert.equal((await post('missing', { action: 'everything' })).status, 400);
  const before = mapTrainingKeys(dir);
  const { status, body } = await post('missing', { action: 'replace' });
  assert.deepEqual([status, body.count], [200, 40]);
  assert.deepEqual(mapTrainingKeys(dir), keys);
  assert.equal(await missing(), null);
  // The file as it was stays beside it.
  const copy = new DatabaseSync(path.join(dir, body.copy), { readOnly: true });
  const { n } = copy.prepare('SELECT count(*) AS n FROM training_source').get()!;
  copy.close();
  assert.equal(n, Object.keys(before).length);
  assert.equal((await post('missing', { action: 'add' })).status, 409, 'nothing is missing any more');
  assert.equal(generator.start(), true);
  assert.deepEqual(started, ['train-generator.ts']);
});

test('only adding the missing ones keeps what was changed since', async t => {
  const { dir, keys, older } = owner(t);
  older();
  const { post } = await ask(t, dir);
  assert.equal((await post('missing', { action: 'add' })).body.count, 30);
  const now = mapTrainingKeys(dir);
  assert.equal(Object.keys(now).length, 100);
  assert.deepEqual(Object.keys(keys).filter(id => now[id] !== keys[id]), Array.from({ length: 10 }, (_, i) => 'maps/m' + i));
});

test('a lost store comes back whole, and an exclusion never returns as an ordinary category', async t => {
  const { dir, keys, remove, change } = owner(t);
  remove();
  const { post, missing } = await ask(t, dir);
  assert.deepEqual((await post('page', { filter: {} })).body, { error: 'missing' });
  // The new store has a category of the same name that stands for something else.
  change(db => db.exec("INSERT INTO training_category(name,folded,mode) VALUES('Junk','junk','climb')"));
  assert.equal((await missing())?.added.excluded, 40);
  assert.equal((await post('missing', { action: 'add' })).body.count, 100);
  const now = mapTrainingKeys(dir);
  for (const id of Object.keys(keys)) {
    const [crc32, size, rating, category, mode] = JSON.parse(now[id]), [oldCrc, oldSize, oldRating, oldCategory, oldMode] = JSON.parse(keys[id]);
    assert.deepEqual([crc32, size, rating, mode], [oldCrc, oldSize, oldRating, oldMode]);
    assert.equal(category, oldCategory === 'Junk' ? 'Junk 2' : oldCategory);
  }
  assert.equal(missingRatings(dir), undefined);
  assert.equal((await post('page', { filter: {} })).status, 200);
});

test('a map renamed since the older copy and an excluded copy of a rated file get their records back too', async t => {
  for (const action of ['add', 'replace']) {
    const { dir, keys, older, change } = owner(t);
    // At the last training m60 had already been renamed, and m70 was excluded while its copy m71 kept stars.
    const then: TrainingKeys = { ...keys, 'maps/renamed': keys['maps/m60'], 'maps/m70': JSON.stringify([1070, 500, null, 'Exclude', 'exclude']),
      'maps/m71': JSON.stringify([1070, 500, 4, 'CTF', 'ctf']) };
    delete then['maps/m60'];
    saveTrainingCheckpoint(dir, 'maps', then, Date.now());
    older();
    change(db => db.exec("DELETE FROM training_source WHERE id='maps/m70'; UPDATE training_source SET crc32=1070,rating=4 WHERE id='maps/m71'"));
    const { post, missing } = await ask(t, dir);
    const promised = (await missing())![action === 'add' ? 'added' : 'full'];
    assert.equal((await post('missing', { action })).status, 200);
    const now = mapTrainingKeys(dir);
    assert.equal(now['maps/renamed'], then['maps/renamed']);
    assert.equal(now['maps/m70'], then['maps/m70']);
    assert.equal(labelledLibrary(dir).excluded({ crc32: 1070, fileSize: 500 }), true);
    assert.deepEqual(promised, { records: Object.keys(now).length, excluded: Object.values(now).filter(v => JSON.parse(v)[4] === 'exclude').length });
  }
});

test('no map is renamed while its ratings are missing, or they would come back under the old name', t => {
  const { dir, older } = owner(t);
  older();
  const before = mapTrainingKeys(dir);
  for (const id of ['maps/m20', 'maps/m60']) assert.throws(() => takeNames(dir, [{ was: id, id: 'maps/new', crc32: 1, fileSize: 1 }]), RatingsMissing);
  assert.deepEqual(mapTrainingKeys(dir), before);
});

test('a restore that is interrupted changes nothing', async t => {
  const { dir, older, change } = owner(t);
  older();
  change(db => db.exec("CREATE TRIGGER full BEFORE INSERT ON training_source WHEN NEW.id='maps/m30' BEGIN SELECT RAISE(ABORT,'disk full'); END"));
  const before = mapTrainingKeys(dir);
  t.mock.method(console, 'error', () => {});
  const { post, missing } = await ask(t, dir);
  assert.equal((await post('missing', { action: 'replace' })).status, 500);
  assert.deepEqual(mapTrainingKeys(dir), before);
  assert.equal((await missing())?.lost, 30);
});

test('the owner may say that they are meant to be gone; the last file that knew them is kept', async t => {
  const { dir, keys, trainedAt, older, change } = owner(t);
  older();
  const { post, missing } = await ask(t, dir);
  assert.equal((await post('missing', { action: 'accept' })).status, 200);
  assert.equal(await missing(), null);
  // The word holds for these, with room for ordinary edits, and not for another loss.
  change(db => db.exec('DELETE FROM training_source WHERE crc32 BETWEEN 1040 AND 1049'));
  assert.equal(missingRatings(dir), undefined);
  change(db => db.exec('DELETE FROM training_source WHERE crc32 BETWEEN 1050 AND 1069'));
  assert.equal(missingRatings(dir)?.lost, 60);
  assert.equal((await post('missing', { action: 'accept' })).status, 200);
  assert.equal(service(dir).generator.start(), true);

  saveTrainingCheckpoint(dir, 'maps', mapTrainingKeys(dir), trainedAt + hour);
  const previous = JSON.parse(fs.readFileSync(path.join(dir, 'trained-maps.previous.json'), 'utf8'));
  assert.deepEqual(previous.keys, { ...keys });
  // An ordinary training does not touch it again.
  saveTrainingCheckpoint(dir, 'maps', mapTrainingKeys(dir), trainedAt + 2 * hour);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'trained-maps.previous.json'), 'utf8')).keys, { ...keys });
  assert.equal(readTrainingCheckpoint(dir, 'maps').trainedAt, trainedAt + 2 * hour);
});

test('the newest training of either model says what is missing', t => {
  const { dir, keys, trainedAt, change } = owner(t);
  const some = Object.fromEntries(Object.entries(keys).slice(0, 60));
  fs.writeFileSync(path.join(dir, 'trained-mapai.json'), JSON.stringify({ trainedAt: trainedAt + hour, keys: some }));
  change(db => db.exec('DELETE FROM training_source WHERE crc32>=1060'));
  assert.equal(missingRatings(dir), undefined, 'the later Map AI training did not know them any more');
  change(db => db.exec('DELETE FROM training_source WHERE crc32>=1030'));
  assert.equal(missingRatings(dir)?.lost, 30);
  fs.writeFileSync(path.join(dir, 'trained-mapai.json'), 'half a fi');
  assert.equal(missingRatings(dir)?.lost, 70, 'an unreadable snapshot remembers nothing');
});

test('a trainer started by hand refuses as well, before it writes anything', t => {
  const { root, dir, older } = owner(t);
  older();
  fs.mkdirSync(path.join(root, 'soldat', 'maps'), { recursive: true });
  fs.writeFileSync(path.join(root, 'data', 'config.json'), JSON.stringify({ soldatPath: path.join(root, 'soldat') }));
  const checkpoint = fs.readFileSync(path.join(dir, 'trained-maps.json'));
  const trainer = fileURLToPath(new URL('../scripts/ai/train-generator.ts', import.meta.url));
  const run = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), trainer, 'cpu'], { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 60000 });
  assert.equal(run.status, 1, run.stderr);
  assert.match(run.stderr, /30 of the 100 known from the last training/);
  assert.deepEqual(fs.readFileSync(path.join(dir, 'trained-maps.json')), checkpoint);
  assert.match(JSON.parse(fs.readFileSync(path.join(dir, 'failed-maps.json'), 'utf8')).message, /ratings and categories are missing/);
});

test('exclusions that are gone hold the trainings as well, and come back beside what was said since', async t => {
  const { dir, change } = owner(t);
  // Somebody gave thirty excluded maps another category: every record is still there.
  change(db => db.exec("UPDATE training_source SET categoryId=(SELECT id FROM training_category WHERE name='DM'),rating=3 WHERE crc32<1030"));
  const { generator } = service(dir);
  assert.equal(generator.start(), false);
  assert.throws(() => trainingLibrary(dir, []), /excluded would be learned from again: 30/);
  const { missing, post } = await ask(t, dir);
  const asked = (await missing())!;
  assert.deepEqual([asked.lost, asked.freed, asked.now, asked.added], [0, 30, { records: 100, excluded: 10 }, { records: 130, excluded: 40 }]);
  assert.deepEqual((await post('missing', { action: 'add' })).body.count, 30);
  const { labels, excluded } = trainingLibrary(dir, [{ id: 'maps/m3', crc32: 1003, fileSize: 500 }]);
  assert.deepEqual(labels.get('maps/m3'), { mode: 'symmetric', category: 'DM', rating: 3 });
  assert.deepEqual([excluded({ crc32: 1003, fileSize: 500 }), excluded({ crc32: 1050, fileSize: 500 })], [true, false]);
  assert.equal(await missing(), null);
});

test('exclusions the owner lifted himself are accepted once, and the training that forgets them keeps the last file that knew them', async t => {
  const { dir, keys, trainedAt, change } = owner(t);
  const free = (count: number) => change(db => db.exec(`UPDATE training_source SET categoryId=1 WHERE crc32<${1000 + count}`));
  free(20);
  assert.equal(missingRatings(dir), undefined, 'twenty may have been lifted by hand');
  free(25);
  const { missing, post } = await ask(t, dir);
  assert.equal((await missing())?.freed, 25);
  await post('missing', { action: 'accept' });
  assert.equal(await missing(), null);
  saveTrainingCheckpoint(dir, 'maps', mapTrainingKeys(dir), trainedAt + hour);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'trained-maps.previous.json'), 'utf8')).keys, { ...keys });
});

test('a file with ratings that is no database any more opens the same choice and is kept', async t => {
  const { dir, keys } = owner(t);
  for (const action of ['add', 'accept']) {
    fs.writeFileSync(storeFile(dir), Buffer.alloc(4096, action));
    assert.throws(() => openStore(dir), RatingsMissing);
    assert.throws(() => mapTrainingKeys(dir), RatingsMissing, 'never read as if he had removed all of it');
    assert.throws(() => trainingLibrary(dir, []), /damaged/);
    assert.equal(service(dir).generator.start(), false);
    const { missing, post } = await ask(t, dir);
    const asked = (await missing())!;
    assert.deepEqual([asked.damaged, asked.now.records, asked.added.records], [true, 0, 100]);
    assert.equal((await post('missing', { action })).status, 200);
    assert.deepEqual(mapTrainingKeys(dir), action === 'add' ? keys : Object.create(null));
    assert.equal(await missing(), null);
    const kept = fs.readdirSync(dir).filter(name => /^training-labels\.damaged-\d+\.sqlite$/.test(name));
    assert.ok(kept.some(name => fs.readFileSync(path.join(dir, name)).equals(Buffer.alloc(4096, action))));
  }
});
