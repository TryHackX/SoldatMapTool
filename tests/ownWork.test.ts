import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import express from 'express';
import type { OwnWorkNotice, OwnWorkStatus } from '../src/shared/apiTypes';
import { normalizeConfig } from '../src/server/appConfig';
import { outdatedCopies, OwnWork } from '../src/server/ownWork';
import { ownWorkRouter } from '../src/server/ownWorkRouter';
import { readJsonStoreFile } from '../src/server/jsonStoreFile';
import { restoreRatings } from '../src/server/missingRatings';
import { acquireTrainingLock, saveTrainingCheckpoint } from '../src/server/trainingCheckpoint';
import { mapTrainingKeys, missingRatings, openStore, storeFile } from '../src/server/trainingStore';
import { UserDataStore } from '../src/server/userDataStore';

const DAY = 86_400_000;

/** The data folder of an owner with 60 ratings, 20 of them exclusions, tags, a draft, a corrected map and settings, and a second disk. */
function owner(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sms-own-work-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const data = path.join(root, 'data'), generator = path.join(data, 'generator'), disk = path.join(root, 'disk'), copies = path.join(data, 'backups', 'own-work');
  const write = (name: string, value: unknown) => {
    fs.mkdirSync(path.dirname(path.join(data, name)), { recursive: true });
    fs.writeFileSync(path.join(data, name), typeof value === 'string' ? value : JSON.stringify(value));
  };
  fs.mkdirSync(disk);
  write('config.json', { soldatPath: 'C:/Soldat', copyFolder: disk });
  write('editor-drafts/one.json', { draft: 1 });
  for (const name of ['a.generated.pms', 'a.corrected.pms', 'a.json', 'idle.generated.pms']) write('generator/corrections/' + name, name);
  for (const [id, changed] of [['corrected-1', 0.05], ['unchanged-1', 0]] as const) {
    write(`generator/corrected-drawings/${id}.json`, { version: 1, id, at: '2026-12-25', drawn: ['8/a'], again: [], saves: [{ ground: '8/b', crc32: 1, fileSize: 1, name: 'ctf_a', at: '2026-12-25', changed }] });
    for (const end of ['lists.json', 'planes.gz', 'drawn-0.pms.gz']) write(`generator/corrected-drawings/${id}.${end}`, end);
  }
  write('backups/deleted-maps-2026-12-20/RESTORE.txt', 'C:\\Soldat\\maps\\a.pms\ta.pms');
  write('generator/movements.sqlite', 'stays where it is');
  const tags = new UserDataStore(path.join(data, 'user-data.json'));
  tags.update('m1', { favorite: true, addTags: ['mine'] });
  const change = (sql: string) => {
    const db = openStore(generator, true);
    try { db.exec(sql + '; UPDATE training_state SET revision=revision+1 WHERE id=1'); } finally { db.close(); }
  };
  change(`WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM n WHERE i<59)
    INSERT INTO training_source(id,crc32,fileSize,categoryId,rating) SELECT 'm'||i,1000+i,500,CASE WHEN i<20 THEN 6 ELSE 1 END,CASE WHEN i<20 THEN NULL ELSE 4.5 END FROM n`);
  const revision = () => {
    const db = new DatabaseSync(storeFile(generator), { readOnly: true });
    try { return Number(db.prepare('SELECT revision FROM training_state').get()!.revision); } finally { db.close(); }
  };
  const list = (dir: string) => fs.existsSync(dir) ? fs.readdirSync(dir).filter(name => /^\d/.test(name)).sort() : [];
  return { root, data, generator, disk, second: path.join(disk, 'own-work'), copies, write, change, revision, list, tags, work: new OwnWork(data) };
}

test('copy, damage, restore: every record, tag and setting is back', async t => {
  const { data, generator, second, copies, write, change, revision, list, work } = owner(t);
  const before = mapTrainingKeys(generator);
  await work.beforeTraining();
  assert.equal(list(copies).length, 1);
  assert.deepEqual(list(second), list(copies), 'the same copy lies on the second disk');
  const [id] = list(copies), files = fs.readdirSync(path.join(copies, id, 'generator'), { recursive: true }).map(String);
  assert.ok(files.includes(path.join('corrections', 'a.generated.pms')));
  assert.ok(!files.some(name => /idle|movements/.test(name)));
  assert.deepEqual(files.filter(name => /(corrected|unchanged)-1/.test(name)).map(name => path.basename(name)).sort(), ['corrected-1.drawn-0.pms.gz', 'corrected-1.json', 'corrected-1.lists.json']);

  // Two days of other work, then the file with the ratings breaks and the tags are gone.
  change("DELETE FROM training_source WHERE crc32>=1010; UPDATE training_source SET categoryId=2");
  const reached = revision();
  fs.writeFileSync(path.join(data, 'user-data.json'), '{ "ver');
  write('config.json', { soldatPath: 'D:/Other', copyFolder: path.dirname(second) });
  fs.rmSync(path.join(data, 'editor-drafts/one.json'));
  fs.rmSync(path.join(data, 'backups/deleted-maps-2026-12-20/RESTORE.txt'));
  const result = work.restore(id);
  assert.deepEqual(result, { before: { records: 10, excluded: 0 }, after: { records: 60, excluded: 20 } });
  assert.deepEqual(mapTrainingKeys(generator), before);
  assert.deepEqual(new UserDataStore(path.join(data, 'user-data.json')).get('m1'), { favorite: true, tags: ['mine'] });
  assert.deepEqual(readJsonStoreFile(path.join(data, 'config.json')), { soldatPath: 'C:/Soldat', copyFolder: path.dirname(second) });
  assert.ok(fs.existsSync(path.join(data, 'editor-drafts/one.json')));
  assert.match(fs.readFileSync(path.join(data, 'backups/deleted-maps-2026-12-20/RESTORE.txt'), 'utf8'), /a\.pms/);
  assert.ok(revision() > reached, 'a window opened before the restore must notice it');

  // The state before the restore is a copy too, so the restore can be taken back.
  const present = work.status().copies.find(copy => copy.id !== id)!;
  assert.deepEqual([present.count, present.here], [{ records: 10, excluded: 0 }, true]);
  work.restore(present.id);
  assert.equal(Object.keys(mapTrainingKeys(generator)).length, 10);
});

test('a damaged file with ratings keeps no other file from its copy, stays beside the restored one, and never pushes out good copies', async t => {
  const { data, generator, copies, list, work, change } = owner(t);
  await work.beforeTraining();
  const [id] = list(copies);
  fs.writeFileSync(storeFile(generator), Buffer.alloc(5000, 7));
  const db = new DatabaseSync(path.join(generator, 'saved-rating-lists.sqlite'));
  db.exec("CREATE TABLE lists(id TEXT) STRICT; INSERT INTO lists VALUES('new')");
  db.close();
  await work.beforeTraining();
  const status = work.status();
  assert.deepEqual([status.now, status.copies.map(copy => copy.id), status.fewer], [undefined, [id], true], 'only a copy with ratings is offered');
  assert.match(status.problem!, /training-labels/);
  assert.equal(work.notice()?.place, 'here');
  assert.ok(fs.existsSync(path.join(copies, list(copies)[1], 'generator', 'saved-rating-lists.sqlite')));
  assert.deepEqual(work.restore(id).after, { records: 60, excluded: 20 });
  assert.equal(work.notice(), undefined, 'the damaged file is gone from its place');
  assert.equal(fs.readdirSync(generator).filter(name => /^training-labels\.damaged-\d+\.sqlite$/.test(name)).length, 1);
  change('UPDATE training_source SET rating=5 WHERE rating=4.5');
  await work.beforeTraining();
  assert.deepEqual([work.status().problem, work.notice()], [undefined, undefined]);
  assert.ok(fs.existsSync(path.join(data, 'backups')));
});

test('a bad place on the disk that changed neither size nor time does not stop the way back', async t => {
  const { generator, copies, list, work } = owner(t), file = storeFile(generator), time = new Date(2026, 11, 20);
  fs.utimesSync(file, time, time);
  await work.beforeTraining();
  const handle = fs.openSync(file, 'r+');
  fs.writeSync(handle, Buffer.alloc(4096, 7), 0, 4096, 0);
  fs.closeSync(handle);
  fs.utimesSync(file, time, time);
  await work.beforeTraining();
  assert.equal(list(copies).length, 1, 'nothing seems to have changed');
  assert.deepEqual(work.restore(list(copies)[0]), { before: undefined, after: { records: 60, excluded: 20 } });
  assert.equal(fs.readdirSync(generator).filter(name => /^training-labels\.damaged-\d+\.sqlite$/.test(name)).length, 1);
});

test('the folder for the second copy comes back with lost settings, and a file that was damaged in the copy is left as it is', async t => {
  const { data, disk, copies, write, list, work } = owner(t);
  await work.beforeTraining();
  const [whole] = list(copies);
  write('config.json', { soldatPath: 'C:/Soldat', copyFolder: '' });
  work.restore(whole);
  assert.equal((readJsonStoreFile(path.join(data, 'config.json')) as { copyFolder: string }).copyFolder, disk);

  write('config.json', '{ "soldat');
  await work.beforeTraining();
  const damaged = list(copies).at(-1)!;
  write('config.json', { soldatPath: 'D:/New', copyFolder: disk });
  assert.equal(work.restore(damaged).after.records, 60);
  assert.equal((readJsonStoreFile(path.join(data, 'config.json')) as { soldatPath: string }).soldatPath, 'D:/New');
});

test('the first change of a day makes one copy, and none when nothing changed', t => {
  const { copies, list, change, data } = owner(t);
  let clock = new Date(2026, 11, 20, 9).getTime();
  t.mock.method(Date, 'now', () => clock);
  const day = (work: OwnWork) => { work.beforeChange(); change("UPDATE training_source SET rating=3 WHERE id='m50'"); work.beforeChange(); return list(copies).length; };
  assert.equal(day(new OwnWork(data)), 1);
  assert.equal(day(new OwnWork(data)), 1, 'started again on the same day');
  clock += DAY;
  assert.equal(day(new OwnWork(data)), 2);
  clock += 5 * DAY;
  const quiet = new OwnWork(data);
  quiet.beforeChange();
  clock += DAY;
  quiet.beforeChange();
  assert.equal(list(copies).length, 3, 'a day without a change needs no copy');
});

test('while he works a further copy is made every two hours, and of a file as large as the recordings only one', async t => {
  const { data, generator, copies, second, list, change } = owner(t);
  const start = new Date(2026, 11, 20, 9).getTime();
  let clock = start;
  t.mock.method(Date, 'now', () => clock);
  const work = new OwnWork(data);
  const rate = (minutes: number, stars: number) => {
    clock = start + minutes * 60_000;
    work.beforeChange();
    change(`UPDATE training_source SET rating=${stars} WHERE id='m50'`);
    return list(copies).length;
  };
  assert.deepEqual([rate(0, 1), rate(119, 2), rate(121, 3), rate(240, 4), rate(242, 5)], [1, 1, 2, 2, 3]);
  // Nothing was changed for a whole afternoon; the change after it is copied soon.
  clock = start + 500 * 60_000;
  work.beforeChange();
  assert.equal(list(copies).length, 4);
  clock = start + 700 * 60_000;
  work.beforeChange();
  assert.equal(rate(701, 1), 4);
  assert.equal(rate(712, 2), 5);
  await work.beforeTraining();

  const recordings = (dir: string) => fs.readdirSync(dir).filter(name => name.startsWith('movements'));
  assert.equal(recordings(copies).length, 1);
  assert.deepEqual(recordings(second), recordings(copies));
  const file = path.join(generator, 'movements.sqlite');
  fs.rmSync(file);
  work.restore(list(copies)[0]);
  assert.equal(fs.readFileSync(file, 'utf8'), 'stays where it is');
  await work.beforeTraining();
  assert.equal(recordings(copies).length, 1, 'the one that came back is known');
  fs.writeFileSync(file, 'more of them');
  await work.beforeTraining();
  assert.equal(recordings(copies).length, 2, 'and never written over');
});

test('the program copies what changed when it ends, and nothing when it is ended before it started', async t => {
  const { data, copies, list, change, work } = owner(t);
  const module = new URL('../src/server/ownWork.ts', import.meta.url).href;
  const end = (code: string) => execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e',
    `import { OwnWork } from ${JSON.stringify(module)}; const work = new OwnWork(${JSON.stringify(data)}); ${code}`], { stdio: 'pipe' });
  end('process.exit()');
  assert.equal(list(copies).length, 0);
  end('work.saveAtExit(); process.exit()');
  assert.equal(list(copies).length, 1);
  change("UPDATE training_source SET rating=2 WHERE id='m50'");
  end("work.saveAtExit(); process.emit('SIGHUP'); setInterval(() => {}, 1000)");
  assert.equal(list(copies).length, 2, 'also when its window is closed');
  end('work.saveAtExit(); process.exit()');
  assert.equal(list(copies).length, 2);
  await work.beforeTraining();
});

test('a copy that fails is told and never holds up the change', async t => {
  const { data, disk, copies, second, list, work } = owner(t);
  const other = path.join(path.dirname(disk), 'gone');
  fs.renameSync(disk, other);
  let clock = Date.now();
  t.mock.method(Date, 'now', () => clock);
  await work.beforeTraining();
  assert.equal(list(copies).length, 1);
  assert.equal(fs.existsSync(disk), false, 'a drive that is not there is not replaced by a folder');
  assert.match(work.status().problem!, /ENOENT/);
  assert.equal(work.notice(), undefined, 'it may only be unplugged');
  clock += 4 * DAY;
  await work.beforeTraining();
  assert.equal(work.notice()?.place, 'second');
  fs.renameSync(other, disk);
  await work.beforeTraining();
  assert.deepEqual([list(second), work.notice(), work.status().problem], [list(copies), undefined, undefined]);

  // A file stands where the folder of the copies belongs.
  fs.rmSync(copies, { recursive: true });
  fs.writeFileSync(copies, '');
  const broken = new OwnWork(data);
  assert.doesNotThrow(() => broken.beforeChange());
  assert.throws(() => broken.restore('2026-01-01-00-00-00'));
});

test('old copies go by day and month; the one with the most ratings stays, and none goes while ratings vanish', () => {
  const copy = (daysAgo: number, records: number, hour = 12) => {
    const at = new Date(2026, 11, 24, hour).getTime() - daysAgo * DAY, date = new Date(at - new Date(at).getTimezoneOffset() * 60_000);
    return { id: date.toISOString().slice(0, 19).replace(/[:T]/g, '-'), at, count: { records, excluded: 0 } };
  };
  const steady = Array.from({ length: 300 }, (_, i) => copy(i, 4000 - i));
  const gone = outdatedCopies(steady), kept = steady.filter(one => !gone.includes(one)).map(one => one.id.slice(0, 10));
  assert.equal(kept.length, 14 + 5, '14 days and the ends of five earlier months');
  assert.deepEqual(kept.slice(-2), ['2026-08-31', '2026-07-31']);
  assert.deepEqual(outdatedCopies([copy(0, 100), copy(0, 99, 10), copy(0, 98, 8), copy(1, 97), copy(1, 96, 10), copy(1, 95, 8)]).map(one => one.count.records), [96],
    'of a day that is over the first and the last copy stay');
  const lost = [copy(0, 2000), ...steady.slice(1)];
  assert.deepEqual(outdatedCopies(lost), []);
  // A month later the loss is meant, and still the fullest copy stays.
  const later = [...Array.from({ length: 40 }, (_, i) => copy(i, 2000)), ...steady.slice(40)];
  const left = later.filter(one => !outdatedCopies(later).includes(one));
  assert.equal(Math.max(...left.map(one => one.count.records)), 3960);
  assert.ok(left.length < 25);
});

test('unfinished and damaged copies are never put back, and copies of another installation stay', async t => {
  const { data, copies, second, list, work, generator, change } = owner(t);
  await work.beforeTraining();
  const [id] = list(copies);
  const unfinished = path.join(copies, '2026-01-01-10-00-00');
  fs.mkdirSync(unfinished);
  fs.utimesSync(unfinished, new Date(0), new Date(0));
  const foreign = path.join(second, '2020-01-01-10-00-00');
  fs.cpSync(path.join(second, id), foreign, { recursive: true });
  const manifest = JSON.parse(fs.readFileSync(path.join(foreign, 'manifest.json'), 'utf8'));
  fs.writeFileSync(path.join(foreign, 'manifest.json'), JSON.stringify({ ...manifest, from: 'e:\\other\\data', at: Date.UTC(2020, 0, 1) }));
  change("UPDATE training_source SET rating=2 WHERE id='m30'");
  await work.beforeTraining();
  assert.equal(fs.existsSync(unfinished), false);
  assert.equal(work.status().copies.find(copy => copy.id === '2020-01-01-10-00-00')?.from, 'e:\\other\\data');

  fs.appendFileSync(path.join(copies, id, 'user-data.json'), ' ');
  work.restore(id);
  assert.match(mapTrainingKeys(generator).m30, /4\.5/, 'the copy of the second disk is whole');
  fs.appendFileSync(path.join(second, id, 'user-data.json'), ' ');
  change("UPDATE training_source SET rating=1 WHERE id='m30'");
  assert.throws(() => work.restore(id), /damaged/);
  assert.match(mapTrainingKeys(generator).m30, /,1,/);
  assert.ok(fs.existsSync(path.join(data, 'config.json')));
});

test('copies older than ten that the restore button made leave the folder only after the daily copy has them', async t => {
  const { generator, copies, list, work, change } = owner(t);
  for (let i = 0; i < 12; i++) {
    saveTrainingCheckpoint(generator, 'maps', mapTrainingKeys(generator), 5 + i);
    change("DELETE FROM training_source WHERE id='m30'");
    restoreRatings(generator, false, new Date(Date.UTC(2026, 11, 1 + i)));
  }
  const beside = () => fs.readdirSync(generator).filter(name => name.includes('before-restore')).sort();
  const all = beside();
  assert.equal(all.length, 12);
  await work.beforeTraining();
  assert.deepEqual(beside(), all.slice(2));
  assert.deepEqual(fs.readdirSync(path.join(copies, list(copies)[0], 'generator')).filter(name => name.includes('before-restore')).sort(), all.slice(0, 2));
});

test('the routes choose the second folder, put a copy back only without a training, and tell what broke', async t => {
  const { data, generator, disk, second, copies, list, write, work, change } = owner(t);
  const app = express();
  let restored = 0;
  app.use(express.json(), ownWorkRouter(work, {
    useFolder: copyFolder => write('config.json', { soldatPath: 'C:/Soldat', copyFolder }),
    restored: async () => { restored++; return {} as never; },
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const ask = async <T>(route: string, body?: object) => {
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/${route}`,
      body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() as T & { error?: string } };
  };
  assert.equal((await ask('folder', { folder: '' })).body.error, undefined);
  assert.deepEqual([list(second), list(copies).length], [[], 1], 'no second folder any more');
  assert.equal((await ask('folder', { folder: path.join(disk, 'nothing') })).status, 400);
  assert.equal((await ask('folder', { folder: path.join(data, 'backups') })).status, 400);
  const chosen = await ask<OwnWorkStatus>('folder', { folder: disk });
  const settings = readJsonStoreFile(path.join(data, 'config.json'));
  assert.equal(normalizeConfig(settings).copyFolder, disk, 'saving other settings keeps it');
  assert.deepEqual([chosen.body.folder, chosen.body.sameDisk, chosen.body.copies.every(copy => copy.here && copy.second)], [disk, true, true]);

  const { id } = chosen.body.copies.at(-1)!;
  const lock = acquireTrainingLock(generator);
  change("DELETE FROM training_source WHERE id='m30'");
  try { assert.equal((await ask('restore', { id })).status, 409); } finally { lock.close(); }
  assert.equal((await ask('restore', { id: '..' })).status, 404);
  assert.deepEqual([restored, Object.keys(mapTrainingKeys(generator)).length], [0, 59]);
  assert.equal((await ask('restore', { id })).status, 200);
  assert.deepEqual([restored, Object.keys(mapTrainingKeys(generator)).length], [1, 60]);

  write('pack-presets.json', '{ "pre');
  t.mock.method(console, 'warn', () => {});
  readJsonStoreFile(path.join(data, 'pack-presets.json'));
  const { body } = await ask<OwnWorkNotice>('notice');
  const last = body.broken.at(-1)!;
  assert.equal(last.file, 'pack-presets.json');
  assert.equal(fs.readFileSync(last.keptAs, 'utf8'), '{ "pre');
});

test('after an older copy the last training offers the rest', async t => {
  const { generator, work, copies, list, change } = owner(t);
  await work.beforeTraining();
  change("INSERT INTO training_source SELECT 'new'||id,crc32+5000,fileSize,categoryId,rating FROM training_source");
  saveTrainingCheckpoint(generator, 'maps', mapTrainingKeys(generator), 5);
  work.restore(list(copies)[0]);
  assert.deepEqual([missingRatings(generator)?.lost, missingRatings(generator)?.added.records], [60, 120]);
  restoreRatings(generator, false);
  assert.equal(Object.keys(mapTrainingKeys(generator)).length, 120);
});
