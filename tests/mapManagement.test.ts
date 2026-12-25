import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';
import { mapFileNameProblem, mapFileStem } from '../src/shared/mapFileName';
import { normalizeConfig } from '../src/server/appConfig';
import { deleteMapFiles, LibraryError, renameMapFile } from '../src/server/libraryTools';
import { SoldatMapScanner } from '../src/server/soldatScanner';
import { takeNames } from '../src/server/trainingStore';
import { UserDataStore } from '../src/server/userDataStore';
import { buildSyntheticPms } from './helpers';
import { tempDir } from './scratch';
import { inEnglish } from '../src/shared/i18n';

async function library(t: TestContext, names: string[]) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sms-manage-'));
  const root = path.join(base, 'Soldat');
  for (const dir of ['maps', 'scenery-gfx', 'textures']) fs.mkdirSync(path.join(root, dir), { recursive: true });
  names.forEach((name, i) =>
    fs.writeFileSync(path.join(root, 'maps', `${name}.pms`), buildSyntheticPms({ props: i + 1, title: name })));
  const cache = path.join(base, 'cache');
  fs.mkdirSync(path.join(cache, 'thumbnails'), { recursive: true });
  const scanner = new SoldatMapScanner(root, [], [], cache, path.join(cache, 'thumbnails'));
  t.after(() => {
    scanner.close();
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  await scanner.scanAsync(false);
  return { base, maps: path.join(root, 'maps'), backups: path.join(base, 'backups'), scanner };
}

test('map file names: extension, ASCII only, forbidden characters, dots and reserved names', () => {
  assert.equal(mapFileStem('  ctf_Ash.PMS '), 'ctf_Ash');
  assert.equal(mapFileStem('ctf_Ash.pms.PMS .pms'), 'ctf_Ash');
  assert.equal(mapFileNameProblem('ctf_Ash (v2)-final'), null);
  const said = (name: string, exists?: boolean) => { const problem = mapFileNameProblem(name, exists); return problem && inEnglish(...problem); };
  assert.equal(said(''), 'Enter a new file name.');
  assert.equal(said('x'.repeat(65)), 'The name is too long (at most 64 characters).');
  assert.equal(said('ctf_łódź'), 'Use only English letters, digits and simple punctuation.');
  assert.equal(mapFileNameProblem('ctf_łódź', true), null);
  assert.match(said('a\tb', true)!, /only English letters/);
  for (const bad of ['a/b', 'a\\b', 'a:b', 'a*b', 'a?b', 'a"b', 'a<b', 'a|b']) {
    assert.match(said(bad)!, /cannot contain/, bad);
  }
  assert.equal(said('map.'), 'The name cannot start or end with a dot.');
  assert.equal(said('COM1'), 'COM1 is reserved by Windows — choose another name.');
  assert.equal(mapFileNameProblem('console'), null);
});

test('map management is off unless the config turns it on', () => {
  assert.equal(normalizeConfig({ soldatPath: 'C:/Soldat' }).mapManagement, false);
  assert.equal(normalizeConfig({ soldatPath: 'C:/Soldat', mapManagement: 'yes' }).mapManagement, false);
  assert.equal(normalizeConfig({ soldatPath: 'C:/Soldat', mapManagement: true }).mapManagement, true);
});

test('renaming a map keeps its folder and refuses names that are taken in any letter case', async (t) => {
  const env = await library(t, ['ctf_alpha', 'ctf_beta']);
  await assert.rejects(renameMapFile(env.scanner, 'ctf_alpha', 'CTF_BETA', env.backups),
    (err: unknown) => err instanceof LibraryError && err.status === 409);
  await assert.rejects(renameMapFile(env.scanner, 'ctf_alpha', 'ctf_alpha', env.backups), LibraryError);
  await assert.rejects(renameMapFile(env.scanner, 'ctf_alpha', 'bad/name', env.backups), LibraryError);
  await assert.rejects(renameMapFile(env.scanner, 'missing', 'ctf_new', env.backups),
    (err: unknown) => err instanceof LibraryError && err.status === 404);

  const before = fs.readFileSync(path.join(env.maps, 'ctf_alpha.pms'));
  const renamed = await renameMapFile(env.scanner, 'ctf_alpha', 'ctf_gamma.pms', env.backups);
  assert.equal(renamed.to, path.join(env.maps, 'ctf_gamma.pms'));
  assert.deepEqual(fs.readFileSync(renamed.to), before, 'the content is untouched');
  assert.equal(fs.existsSync(path.join(env.maps, 'ctf_alpha.pms')), false);
  assert.match(fs.readFileSync(path.join(env.backups, 'map-renames.log'), 'utf-8'), /ctf_alpha\.pms\tC?.*ctf_gamma\.pms/);

  await env.scanner.scanAsync(false);
  assert.ok(env.scanner.getMapEntry('ctf_gamma'));
  // A letter-case-only rename goes through a temporary name, so it works on Windows too
  const caseOnly = await renameMapFile(env.scanner, 'ctf_gamma', 'CTF_Gamma', env.backups);
  assert.deepEqual(fs.readdirSync(env.maps).sort(), ['CTF_Gamma.pms', 'ctf_beta.pms']);
  assert.equal(path.basename(caseOnly.to), 'CTF_Gamma.pms');
});

test('deleting maps moves them to a backup folder with a RESTORE list, never a file changed since the scan', async (t) => {
  const env = await library(t, ['ctf_keep', 'ctf_drop', 'ctf_newer']);
  const newer = path.join(env.maps, 'ctf_newer.pms');
  fs.appendFileSync(newer, Buffer.from([0]));
  await assert.rejects(deleteMapFiles(env.scanner, ['ctf_newer'], env.backups),
    (err: unknown) => err instanceof LibraryError && err.status === 409);
  assert.ok(fs.existsSync(newer));
  await assert.rejects(deleteMapFiles(env.scanner, ['ctf_drop', 'nope'], env.backups), LibraryError);
  assert.ok(fs.existsSync(path.join(env.maps, 'ctf_drop.pms')), 'nothing moves when one id is unknown');

  const result = await deleteMapFiles(env.scanner, ['ctf_drop', 'ctf_drop'], env.backups);
  assert.equal(result.moved, 1);
  assert.deepEqual(result.failed, []);
  assert.equal(fs.existsSync(path.join(env.maps, 'ctf_drop.pms')), false);
  assert.match(path.basename(result.backupDir!), /^deleted-maps-/);
  const copies = fs.readdirSync(result.backupDir!, { recursive: true }).map(String);
  assert.ok(copies.some((p) => p.endsWith('ctf_drop.pms')));
  assert.ok(fs.readFileSync(path.join(result.backupDir!, 'RESTORE.txt'), 'utf-8').includes(path.join(env.maps, 'ctf_drop.pms')));
  assert.ok(fs.existsSync(path.join(env.maps, 'ctf_keep.pms')));
});

test('the selected maps are deleted in one go, and the selection keeps only the maps that stayed', async (t) => {
  const names = Array.from({ length: 40 }, (_, i) => `tw_weak_${String(i).padStart(2, '0')}`);
  const env = await library(t, [...names, 'tw_keep']);
  const selected = [...names, 'tw_gone_earlier'];
  const result = await deleteMapFiles(env.scanner, names, env.backups);
  assert.equal(result.moved, 40);
  assert.deepEqual(result.failed, []);
  assert.deepEqual(fs.readdirSync(env.maps), ['tw_keep.pms']);
  const restore = fs.readFileSync(path.join(result.backupDir!, 'RESTORE.txt'), 'utf-8');
  assert.equal(restore.split('\r\n').filter((line) => line.includes('\t')).length, 40, 'one RESTORE list for the whole batch');
  await env.scanner.scanAsync(false);
  // The library asks which selected maps are still indexed and drops the rest from the selection
  assert.deepEqual(env.scanner.queryMatchingIds({ statusFilter: 'in_pack', packMapIds: [...selected, 'tw_keep'] }), ['tw_keep']);
});

const listed = (dir: string) => fs.readFileSync(path.join(dir, 'RESTORE.txt'), 'utf-8').split('\r\n').filter((line) => line.includes('\t')).map((line) => line.split('\t'));
const copiesIn = (dir: string) => fs.readdirSync(dir, { recursive: true }).map(String).filter((name) => name.endsWith('.pms')).map((name) => path.basename(name)).sort();
/** The game on one drive and the backups on another: a file cannot simply be renamed from one to the other */
function onAnotherDrive(t: TestContext, before: (from: string, to: string) => void = () => {}) {
  t.mock.method(fs.promises, 'rename', async (from: string, to: string) => {
    before(from, to);
    throw Object.assign(new Error('EXDEV: cross-device link not permitted'), { code: 'EXDEV' });
  });
}

test('the list of original places is complete on the disk before the first file leaves its place', async (t) => {
  const env = await library(t, ['ctf_a', 'ctf_b', 'ctf_c']);
  const seen: string[][][] = [];
  onAnotherDrive(t, () => { seen.push(listed(path.join(env.backups, fs.readdirSync(env.backups)[0]))); });
  const result = await deleteMapFiles(env.scanner, ['ctf_a', 'ctf_b', 'ctf_c'], env.backups);
  assert.deepEqual([result.moved, result.failed], [3, []]);
  const all = ['ctf_a', 'ctf_b', 'ctf_c'].map((name) => path.join(env.maps, name + '.pms'));
  assert.deepEqual(seen[0].map(([from]) => from), all, 'an interruption after the first file leaves the whole list');
  assert.deepEqual(listed(result.backupDir!).map(([from]) => from), all);
  for (const [from, to] of listed(result.backupDir!)) assert.deepEqual([fs.existsSync(from), fs.existsSync(to)], [false, true]);
});

test('no file is moved when the list of their original places cannot be written', async (t) => {
  const env = await library(t, ['ctf_a', 'ctf_b']);
  const write = fs.writeFileSync;
  t.mock.method(fs, 'writeFileSync', (file: fs.PathOrFileDescriptor, ...rest: [string]) => {
    if (String(file).includes('RESTORE')) throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
    return write(file, ...rest);
  });
  await assert.rejects(deleteMapFiles(env.scanner, ['ctf_a', 'ctf_b'], env.backups),
    (err: unknown) => err instanceof LibraryError && /No file was touched.*no space left/.test(err.message));
  assert.deepEqual(fs.readdirSync(env.maps), ['ctf_a.pms', 'ctf_b.pms']);
  assert.deepEqual(fs.readdirSync(env.backups), [], 'no folder that looks like a deletion');
});

test('a map that could not leave its place is not left in the backups, neither the file nor the line', async (t) => {
  const env = await library(t, ['ctf_a', 'ctf_open', 'ctf_z']);
  onAnotherDrive(t);
  const unlink = fs.promises.unlink;
  t.mock.method(fs.promises, 'unlink', async (file: string) => {
    if (file.endsWith('ctf_open.pms')) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
    return unlink(file);
  });
  const result = await deleteMapFiles(env.scanner, ['ctf_a', 'ctf_open', 'ctf_z'], env.backups);
  assert.deepEqual([result.moved, result.failed.map((f) => f.name)], [2, ['ctf_open.pms']]);
  assert.deepEqual(copiesIn(result.backupDir!), ['ctf_a.pms', 'ctf_z.pms']);
  assert.deepEqual(listed(result.backupDir!).map(([from]) => path.basename(from)), ['ctf_a.pms', 'ctf_z.pms']);
  assert.deepEqual(fs.readdirSync(env.maps), ['ctf_open.pms']);
  await env.scanner.scanAsync(false);
  const alone = await deleteMapFiles(env.scanner, ['ctf_open'], env.backups);
  assert.deepEqual([alone.moved, alone.failed.length, alone.backupDir], [0, 1, null]);
  assert.equal(fs.readdirSync(env.backups).length, 1, 'only the folder of the maps that went');
});

test('all maps that could not be moved are named, however many they are', async (t) => {
  const names = Array.from({ length: 201 }, (_, i) => `ctf_${i}`), env = await library(t, names);
  const log = t.mock.method(console, 'error', () => {});
  t.mock.method(fs.promises, 'rename', async (from: string) => {
    throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY', path: from });
  });
  const result = await deleteMapFiles(env.scanner, names, env.backups);
  assert.deepEqual([result.moved, result.failed.length], [0, 201]);
  assert.match(result.failed[0].error, /Another program uses this file/);
  assert.equal(log.mock.callCount(), 201);
});

test('the only copy of a map whose original disappeared meanwhile stays in the backups and in the list', async (t) => {
  const env = await library(t, ['ctf_a', 'ctf_gone']);
  onAnotherDrive(t);
  const unlink = fs.promises.unlink, gone = path.join(env.maps, 'ctf_gone.pms'), bytes = fs.readFileSync(gone);
  t.mock.method(fs.promises, 'unlink', async (file: string) => {
    await unlink(file);
    if (file === gone) throw Object.assign(new Error('ENOENT: no such file or directory'), { code: 'ENOENT' });
  });
  const alone = await deleteMapFiles(env.scanner, ['ctf_gone'], env.backups);
  assert.deepEqual([alone.moved, alone.failed.length], [0, 1]);
  assert.deepEqual(listed(alone.backupDir!).map(([from, to]) => [from, fs.readFileSync(to)]), [[gone, bytes]]);
  fs.writeFileSync(gone, bytes);
  await env.scanner.scanAsync(true);
  const both = await deleteMapFiles(env.scanner, ['ctf_a', 'ctf_gone'], env.backups);
  assert.deepEqual([both.moved, listed(both.backupDir!).length, copiesIn(both.backupDir!)], [1, 2, ['ctf_a.pms', 'ctf_gone.pms']]);
});

test('a copy that is too short never replaces its original, and a read-only map can be deleted', async (t) => {
  const env = await library(t, ['ctf_a', 'ctf_locked']);
  onAnotherDrive(t);
  const locked = path.join(env.maps, 'ctf_locked.pms'), bytes = fs.readFileSync(locked);
  fs.chmodSync(locked, 0o444);
  await env.scanner.scanAsync(false);
  const copyFile = fs.promises.copyFile;
  const short = t.mock.method(fs.promises, 'copyFile', async (from: string, to: string) => { await copyFile(from, to); fs.truncateSync(to, 100); });
  const failed = await deleteMapFiles(env.scanner, ['ctf_a'], env.backups);
  assert.deepEqual([failed.moved, failed.failed[0].error], [0, 'the copy has a different size than the original']);
  assert.ok(fs.existsSync(path.join(env.maps, 'ctf_a.pms')));
  short.mock.restore();
  const result = await deleteMapFiles(env.scanner, ['ctf_locked'], env.backups);
  assert.deepEqual([result.moved, result.failed, fs.existsSync(locked)], [1, [], false]);
  const [[, copy]] = listed(result.backupDir!);
  assert.deepEqual(fs.readFileSync(copy), bytes);
  const { mode } = fs.statSync(copy);
  fs.chmodSync(copy, 0o666);
  assert.equal(mode & 0o200, 0, 'still read-only');
});

test('a renamed map keeps its favourite mark, tags, training rating and correction', () => {
  const dir = tempDir('sms-manage-labels-');
  const store = new UserDataStore(path.join(dir, 'user-data.json'));
  store.update('ctf_old', { favorite: true, tags: ['fun'] });
  store.update('ctf_new', { tags: ['old leftover'] });
  const before = store.entriesList(), undo = store.move('ctf_old', 'ctf_new', 'removed||ctf_new');
  assert.equal(store.get('ctf_old'), undefined);
  assert.deepEqual(new UserDataStore(path.join(dir, 'user-data.json')).entriesList().sort(), [['ctf_new', { favorite: true, tags: ['fun'] }], ['removed||ctf_new', { tags: ['old leftover'] }]],
    'the tags of a map that had the name before are not taken for this one');
  undo();
  assert.deepEqual([store.entriesList(), new UserDataStore(path.join(dir, 'user-data.json')).entriesList()], [before, before]);

  const old = { was: 'ctf_old', id: 'ctf_new', crc32: 7, fileSize: 99 };
  assert.equal(takeNames(dir, [old]), false, 'no database yet: nothing is created');
  assert.equal(fs.existsSync(path.join(dir, 'training-labels.sqlite')), false);
  fs.writeFileSync(path.join(dir, 'training-labels.sqlite'), '');
  assert.equal(takeNames(dir, [old]), false, 'an empty database gets its tables');
  const db = new DatabaseSync(path.join(dir, 'training-labels.sqlite'));
  try {
    db.exec("INSERT INTO training_source(id,crc32,fileSize,categoryId,rating) VALUES('ctf_old',7,99,NULL,4.5)");
    db.exec("INSERT INTO training_corrections(id) VALUES('ctf_old')");
    const revision = () => Number((db.prepare('SELECT revision FROM training_state WHERE id=1').get() as { revision: number } | undefined)?.revision ?? 0);
    const start = revision();
    assert.equal(takeNames(dir, [old]), true);
    assert.deepEqual(db.prepare('SELECT id,crc32,fileSize,rating FROM training_source').all().map((r) => ({ ...r })),
      [{ id: 'ctf_new', crc32: 7, fileSize: 99, rating: 4.5 }]);
    assert.deepEqual(db.prepare('SELECT id FROM training_corrections').all().map((r) => r.id), ['ctf_new']);
    assert.equal(revision(), start + 1, 'open training views see the change');
    // The record of a deleted map waits aside while another map has its name: an exclusion would be lost without a word
    db.exec("INSERT INTO training_category(name,folded,mode) VALUES('Junk','junk','exclude')");
    const junk = Number((db.prepare("SELECT id FROM training_category WHERE folded='junk'").get() as { id: number }).id);
    db.prepare("INSERT INTO training_source(id,crc32,fileSize,categoryId,rating) VALUES('ctf_gone',1,10,?,NULL)").run(junk);
    db.exec("INSERT INTO training_corrections(id) VALUES('ctf_gone')");
    const rows = () => db.prepare('SELECT id,crc32,categoryId,rating FROM training_source ORDER BY id').all().map((r) => Object.values(r));
    const marks = () => db.prepare('SELECT id FROM training_corrections ORDER BY id').all().map((r) => r.id);
    const first = [rows(), marks()], named = { was: 'ctf_new', id: 'ctf_gone', crc32: 7, fileSize: 99 };
    assert.equal(takeNames(dir, [named]), true);
    assert.deepEqual([rows(), marks()], [[['ctf_gone', 7, null, 4.5], ['removed|1/10|ctf_gone', 1, junk, null]], ['ctf_gone', 'removed|1/10|ctf_gone']]);
    // It comes back while the other map has its name, and once more under its own name after that one left
    assert.equal(takeNames(dir, [{ was: 'ctf_gone', id: 'ctf_gone_2', crc32: 1, fileSize: 10, back: true }]), true);
    assert.deepEqual(rows(), [['ctf_gone', 7, null, 4.5], ['ctf_gone_2', 1, junk, null]]);
    takeNames(dir, [{ was: 'ctf_gone', id: 'ctf_new', crc32: 7, fileSize: 99 }, { was: 'ctf_gone_2', id: 'ctf_gone', crc32: 1, fileSize: 10 }]);
    assert.deepEqual([rows(), marks()], first);
    // A map without a word of its own does not get that of the deleted one, unless it is the same file
    const plain = { was: 'ctf_unrated', id: 'ctf_gone', crc32: 5, fileSize: 50 };
    assert.equal(takeNames(dir, [{ ...plain, crc32: 1, fileSize: 10 }]), false);
    assert.equal(takeNames(dir, [plain]), true);
    assert.deepEqual(rows(), [['ctf_new', 7, null, 4.5], ['removed|1/10|ctf_gone', 1, junk, null]]);
    assert.equal(takeNames(dir, [{ was: 'ctf_gone', id: 'ctf_gone', crc32: 1, fileSize: 10, back: true }]), true);
    assert.deepEqual([rows(), marks()], first);
    // A map that comes back finds an older record of its own under its name, or that of a deleted map that had the name since
    const other = { was: 'ctf_gone', id: 'ctf_gone', crc32: 5, fileSize: 50, back: true };
    assert.equal(takeNames(dir, [other]), false);
    assert.equal(takeNames(dir, [other], new Set(['1/10'])), true);
    assert.deepEqual(rows().at(-1), ['removed|1/10|ctf_gone', 1, junk, null]);
  } finally {
    db.close();
  }
});
