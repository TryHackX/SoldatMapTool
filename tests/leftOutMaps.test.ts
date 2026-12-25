import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import express from 'express';
import sharp from 'sharp';
import { analyzeCleanArchive, exportCleanArchive } from '../src/server/archiveCleaner';
import { createArchiveJobs } from '../src/server/archiveJobs';
import { auditKey } from '../src/server/climbCollections';
import { leftOutRequest, mapContentKey, RemovedMaps, resolveLeftOut } from '../src/server/leftOutMaps';
import { deleteMapFiles } from '../src/server/libraryTools';
import { SoldatMapScanner } from '../src/server/soldatScanner';
import type { ArchiveCleanerJob } from '../src/shared/archiveCleanerTypes';
import { parsePmsSummary, serializePms, type PmsProp } from '../src/shared/pmsParser';
import { fixtureMap } from './fixtures/maps';

/** What a test opened, to be closed before its folder goes */
const opened: (() => void)[] = [];
function scratch(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sms-left-out-'));
  t.after(() => {
    for (const close of opened.splice(0)) close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  return dir;
}
/** A map with one picture placed at `x` and an unused definition in front of it */
function mapAt(x: number, scenery = 'Tree.bmp', texture = 'Ground.bmp') {
  const map = fixtureMap('arena', { texture });
  const prop: PmsProp = { active: true, index: 0, style: 2, width: 0, height: 0, x, y: 30, rotation: 0, scaleX: 1, scaleY: 1,
    alpha: 200, color: { r: 144, g: 9, b: 40, a: 255 }, level: 2 };
  map.scenery = ['Unused.bmp', scenery].map((filename, i) => ({ index: i + 1, filename, date: 0, usedCount: i }));
  map.props = [prop];
  map.randomId = x;
  return Buffer.from(serializePms(map));
}
async function libraryOf(game: string, cache: string) {
  const scanner = new SoldatMapScanner(game, [], [], cache, path.join(cache, 'thumbnails'));
  opened.push(() => scanner.close());
  await scanner.scanAsync(true);
  return scanner;
}
const keyOf = (bytes: Buffer) => mapContentKey(bytes, parsePmsSummary(bytes, { inspectSectorReferences: true }));
const picture = (r: number) => sharp({ create: { width: 3, height: 2, channels: 4, background: { r, g: 60, b: 80, alpha: 1 } } }).png().toBuffer();
function put(file: string, bytes: Uint8Array) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
}

test('a map has the same content key before and after a cleaning, another map has another key', async (t) => {
  const dir = scratch(t), original = mapAt(20);
  put(path.join(dir, 'src', 'maps', 'A.PMS'), original);
  put(path.join(dir, 'src', 'scenery-gfx', 'Tree.png'), await picture(1));
  put(path.join(dir, 'src', 'textures', 'Ground.png'), await picture(2));
  await exportCleanArchive(await analyzeCleanArchive(path.join(dir, 'src'), path.join(dir, 'work'), { portableAssetNames: true }), path.join(dir, 'out'));
  const cleaned = fs.readFileSync(path.join(dir, 'out', 'maps', 'a.pms'));
  assert.equal(parsePmsSummary(cleaned).scenery.length, 1, 'the unused definition is gone and the style has another number');
  assert.equal(keyOf(cleaned), keyOf(original));
  assert.notEqual(keyOf(mapAt(21)), keyOf(original));
  const spawns = fixtureMap('arena');
  const before = keyOf(Buffer.from(serializePms(spawns)));
  spawns.spawnpoints[0].x += 5;
  assert.notEqual(keyOf(Buffer.from(serializePms(spawns))), before);
});

test('deleted maps are still known when the backups were emptied, also after a restart', async (t) => {
  const dir = scratch(t), backups = path.join(dir, 'backups'), file = path.join(dir, 'removed-maps.json');
  const removed = new RemovedMaps(file, backups);
  assert.deepEqual(await removed.list(), []);
  assert.equal(fs.existsSync(file), false);
  put(path.join(backups, 'deleted-maps-2026-01-01-10-00-00', 'soldat', 'a.pms'), mapAt(1));
  put(path.join(backups, '2026-01-01-10-00-00', 'overwritten.pms'), mapAt(5));
  assert.deepEqual((await removed.list()).map(map => map.content), [keyOf(mapAt(1))]);
  put(path.join(backups, 'deleted-maps-2026-01-02-10-00-00', 'soldat', 'b.pms'), mapAt(2));
  put(path.join(backups, 'deleted-maps-2026-01-02-10-00-00', 'soldat', 'damaged.pms'), Buffer.from('damaged'));
  const [first, second] = await Promise.all([removed.list(), removed.list()]);
  assert.equal(first.length, 3);
  assert.deepEqual(second, first);
  fs.rmSync(backups, { recursive: true });
  assert.deepEqual(await removed.list(), first);
  assert.deepEqual(await new RemovedMaps(file, backups).list(), first);
});

test('a deleted map that was read while it was still being copied is read again', async (t) => {
  const dir = scratch(t), backups = path.join(dir, 'backups'), copy = path.join(backups, 'deleted-maps-2026-01-01-10-00-00', 'soldat', 'a.pms');
  const removed = new RemovedMaps(path.join(dir, 'removed-maps.json'), backups);
  put(copy, mapAt(1).subarray(0, 300));
  assert.deepEqual((await removed.list()).map(map => map.content), [undefined]);
  put(copy, mapAt(1));
  assert.deepEqual((await removed.list()).map(map => map.content), [keyOf(mapAt(1))]);
});

test('the deleted or excluded file itself is left out although a copy stays and the cleaning changes its bytes', async (t) => {
  const dir = scratch(t), source = path.join(dir, 'archive'), kept = path.join(dir, 'library', 'kept.pms');
  put(path.join(source, 'maps', 'Gone.pms'), mapAt(1));
  put(path.join(source, 'maps', 'Other.pms'), mapAt(1, 'Tree.bmp', 'Soil.bmp'));
  put(path.join(source, 'scenery-gfx', 'Tree.png'), await picture(1));
  for (const name of ['Ground', 'Soil']) put(path.join(source, 'textures', name + '.png'), await picture(name.length));
  put(kept, mapAt(1, 'kept.png'));
  const file = auditKey({ crc32: parsePmsSummary(mapAt(1)).crc32, fileSize: mapAt(1).length });
  const library = [{ path: kept, excluded: false }];
  for (const [i, request] of [{ removed: [{ file, content: keyOf(mapAt(1)) }], excluded: [] }, { removed: [], excluded: [file] }].entries()) {
    const leaveOut = await resolveLeftOut({ ...request, library });
    const plan = await analyzeCleanArchive(source, path.join(dir, 'work-' + i), { portableAssetNames: true, leaveOut });
    assert.deepEqual(plan.maps.map(m => [m.source, m.status]).sort(), [['maps/Gone.pms', 'left-out'], ['maps/Other.pms', 'ready']]);
  }
});

test('the edge of a left out map and an unassigned edge with the same name are both exported for review', async (t) => {
  const dir = scratch(t), source = path.join(dir, 'archive');
  put(path.join(source, 'one', 'maps', 'Gone.pms'), mapAt(1, 'Tree.png', 'Ground.png'));
  put(path.join(source, 'two', 'maps', 'Stays.pms'), mapAt(2, 'Tree.png', 'Soil.png'));
  for (const pack of ['one', 'two']) {
    put(path.join(source, pack, 'scenery-gfx', 'Tree.png'), await picture(1));
    put(path.join(source, pack, 'textures', pack === 'one' ? 'Ground.png' : 'Soil.png'), await picture(2));
    put(path.join(source, pack, 'textures', 'edges', 'Ground.png'), await picture(pack === 'one' ? 3 : 4));
  }
  const leaveOut = await resolveLeftOut({ excluded: [], removed: [{ file: '', content: keyOf(mapAt(1)) }], library: [] });
  const plan = await analyzeCleanArchive(source, path.join(dir, 'work'), { portableAssetNames: false, leaveOut });
  await exportCleanArchive(plan, path.join(dir, 'out'));
  assert.deepEqual(fs.readdirSync(path.join(dir, 'out', 'maps')), ['stays.pms']);
  assert.equal(fs.readdirSync(path.join(dir, 'out', 'review', 'unreferenced', 'textures', 'edges')).length, 2);
});

test('an old archive brings back neither deleted nor excluded maps, unless the user asks for them', { timeout: 60000 }, async (t) => {
  const dir = scratch(t), game = path.join(dir, 'Soldat'), source = path.join(dir, 'archive');
  const backups = path.join(dir, 'data', 'backups');
  // The library as an earlier cleaning left it: other bytes than in the archive, the same content.
  const library = { gone: 1, copy_old: 2, copy_kept: 2, barred: 3, barred_copy: 3, played: 4 };
  for (const [name, x] of Object.entries(library))
    put(path.join(game, 'maps', name + '.pms'), mapAt(x, name === 'barred_copy' ? 'other.png' : `s_${name.slice(0, 6)}.png`, 'soil.png'));
  for (const [name, x] of [['Gone', 1], ['Copy', 2], ['Barred', 3], ['Played', 4], ['Unknown', 5]] as const)
    put(path.join(source, 'maps', name + '.PMS'), mapAt(x));
  put(path.join(source, 'second', 'maps', 'Gone again.pms'), mapAt(1));
  put(path.join(source, 'scenery-gfx', 'Tree.png'), await picture(1));
  put(path.join(source, 'textures', 'Ground.png'), await picture(2));
  const scanner = await libraryOf(game, path.join(dir, 'cache'));
  const deleted = await deleteMapFiles(scanner, ['gone', 'copy_old'], backups);
  assert.equal(deleted.moved, 2);
  await scanner.scanAsync(true);
  const removed = new RemovedMaps(path.join(dir, 'data', 'removed-maps.json'), backups);
  await removed.list();
  fs.rmSync(backups, { recursive: true });
  // Both files of the map are excluded; excluding one of two different files keeps the map.
  let excluded = new Set(['barred', 'barred_copy'].map(id => auditKey(scanner.getMapEntry(id)!)));
  const request = async () => leftOutRequest(scanner.getAllEntries(), excluded, await removed.list());

  const app = express(), exportsDir = path.join(dir, 'exports');
  app.use(express.json());
  app.use('/api/clean', createArchiveJobs(path.join(dir, 'jobs'), exportsDir, () => game, undefined, request));
  const server = app.listen(0, '127.0.0.1');
  opened.push(() => { server.close(); server.closeAllConnections(); });
  await once(server, 'listening');
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/clean/jobs`;
  async function until(id: string, status: string) {
    for (let i = 0; i < 400; i++) {
      const job = await (await fetch(url + '/' + id)).json() as ArchiveCleanerJob;
      assert.ok(!job.error, job.error);
      if (job.status === status) return job;
      await delay(70);
    }
    assert.fail('never ' + status);
  }
  async function analyse(options: object) {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ source, ...options }) });
    assert.equal(res.status, 202);
    return until((await res.json() as ArchiveCleanerJob).id, 'ready');
  }

  const job = await analyse({});
  assert.equal(job.summary?.leftOutMaps, 2);
  assert.equal(job.summary?.readyMaps, 3);
  assert.equal(job.summary?.unresolvedMaps, 0);
  const csv = await (await fetch(`${url}/${job.id}/left-out.csv`)).text();
  assert.deepEqual(csv.trim().split('\r\n').slice(1).map(line => line.split(';').slice(0, 2).join(' ')).sort(),
    ['"maps/Barred.PMS" "Excluded by you"', '"maps/Gone.PMS" "Deleted by you"', '"second/maps/Gone again.pms" "Deleted by you"']);
  assert.equal((await fetch(`${url}/${job.id}/export`, { method: 'POST' })).status, 202);
  const done = await until(job.id, 'complete');
  assert.deepEqual(fs.readdirSync(path.join(done.outputPath!, 'maps')).sort(), ['copy.pms', 'played.pms', 'unknown.pms']);
  assert.equal(await (await fetch(`${url}/${job.id}/left-out.csv`)).text(), csv);

  assert.equal((await analyse({ includeRemoved: true })).summary?.readyMaps, 5);
  excluded = new Set([auditKey(scanner.getMapEntry('barred')!)]);
  assert.equal((await analyse({})).summary?.leftOutMaps, 1, 'the other file with this content is not excluded');
});

test('in a merge the installed maps stay, and artwork only of left out maps does not reach the game folders', async (t) => {
  const dir = scratch(t), game = path.join(dir, 'Soldat'), source = path.join(dir, 'archive');
  const tree = await picture(1), stone = await picture(9), soil = await picture(2);
  put(path.join(source, 'maps', 'Barred.pms'), mapAt(1));
  put(path.join(source, 'maps', 'Gone.pms'), mapAt(2, 'Stone.png'));
  put(path.join(source, 'scenery-gfx', 'Tree.png'), tree);
  put(path.join(source, 'scenery-gfx', 'Stone.png'), stone);
  put(path.join(source, 'textures', 'Ground.png'), soil);
  const options = { portableAssetNames: true };
  await exportCleanArchive(await analyzeCleanArchive(source, path.join(dir, 'work'), options), game);
  const gone = fs.readFileSync(path.join(game, 'maps', 'gone.pms'));
  fs.rmSync(path.join(game, 'maps', 'gone.pms'));
  const scanner = await libraryOf(game, path.join(dir, 'cache'));
  const leaveOut = await resolveLeftOut(leftOutRequest(scanner.getAllEntries(), new Set([auditKey(scanner.getMapEntry('barred')!)]),
    [{ file: auditKey({ crc32: parsePmsSummary(gone).crc32, fileSize: gone.length }), content: keyOf(gone) }]));
  const plan = await analyzeCleanArchive(source, path.join(dir, 'work-2'), { ...options, includeInstalledMaps: true, soldatRoot: game, leaveOut });
  assert.deepEqual(plan.maps.map(m => [m.source, m.status]).sort(), [
    ['@installed/maps/barred.pms', 'duplicate'], ['maps/Barred.pms', 'ready'], ['maps/Gone.pms', 'left-out'],
  ]);
  await exportCleanArchive(plan, path.join(dir, 'out'));
  assert.deepEqual(fs.readdirSync(path.join(dir, 'out', 'scenery-gfx')).map(name => fs.readFileSync(path.join(dir, 'out', 'scenery-gfx', name))), [tree]);
  assert.deepEqual(fs.readFileSync(path.join(dir, 'out', 'maps', 'barred.pms')), fs.readFileSync(path.join(game, 'maps', 'barred.pms')));
});
