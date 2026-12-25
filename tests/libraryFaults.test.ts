import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import express from 'express';
import type { FaultyMap, LibraryFaults, LibraryMoveResult, RepairedMaps } from '../src/shared/apiTypes';
import { mapFaults, type FaultKind } from '../src/shared/mapFaults';
import type { PairComparison } from '../src/shared/nearCopyTypes';
import { parsePmsFull } from '../src/shared/pmsParser';
import { auditKey } from '../src/server/climbCollections';
import { FirstNames } from '../src/server/firstNames';
import { LibraryHealth } from '../src/server/libraryHealth';
import { createLibraryRouter } from '../src/server/libraryRouter';
import { trainingLabelsRouter } from '../src/server/trainingLabels';
import { labelledLibrary, openStore } from '../src/server/trainingStore';
import { UserDataStore } from '../src/server/userDataStore';
import { cellAt, emptyCell, faultyMap, turnOutward } from './fixtures/faults';
import { openScanner, soldatFolder } from './scratch';

const HOLE = cellAt(-100, 200);
const BROKEN = {
  ctf_wall: faultyMap((map) => turnOutward(map, 2), 'wall'),
  ctf_both: faultyMap((map) => { turnOutward(map, 2); emptyCell(map, HOLE); }, 'both'),
  ctf_gap: faultyMap((map) => emptyCell(map, HOLE), 'gap'),
  ctf_fine: faultyMap(undefined, 'fine'),
};

/** A small game folder with these maps, and /api/library asked over HTTP */
async function library(t: TestContext, maps: Record<string, Uint8Array> = BROKEN) {
  t.mock.method(console, 'log', () => {});
  const { base, root, cache, thumbs } = soldatFolder('sms-faults-', maps), folder = path.join(root, 'maps'), generatorDir = path.join(base, 'generator');
  const scanner = openScanner(root, [], [], cache, thumbs), userData = new UserDataStore(path.join(base, 'user-data.json'));
  await scanner.scanAsync(false);
  scanner.setUserDataStore(userData);
  const judge = (id: string, category: number | null, rating: number | null) => {
    const { crc32, fileSize } = scanner.getMapEntry(id)!, db = openStore(generatorDir);
    db.prepare('INSERT INTO training_source(id,crc32,fileSize,categoryId,rating) VALUES(?,?,?,?,?)').run(id, crc32, fileSize, category, rating);
    db.exec('UPDATE training_state SET revision=revision+1 WHERE id=1');
    db.close();
  };
  const firstNames = new FirstNames(path.join(base, 'first-names.json'));
  const router = createLibraryRouter({ scanner, userData, generatorDir, cacheDir: cache, backupsDir: path.join(base, 'backups'), decisionsFile: path.join(base, 'decisions.json'), firstNames,
    exclude: trainingLabelsRouter(generatorDir, scanner).exclude, management: { read: () => ({ enabled: true, atOnce: false }), change: () => {} }, notes: { userData, firstNames, lastDeleted: () => undefined } });
  const server = express().use(express.json({ limit: '5mb' })).use('/api/library', router).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); router.close(); });
  const ask = async <T>(route: string, body?: unknown) => {
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/library/${route}`,
      body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
    return { status: response.status, body: await response.json() as T };
  };
  const faults = async () => (await ask<LibraryFaults>('faults')).body as Extract<LibraryFaults, { maps: FaultyMap[] }>;
  const repair = (kind: FaultKind, ...ids: string[]) => ask<RepairedMaps>('faults/repair', { kind, maps: ids.map((id) => [id, auditKey(scanner.getMapEntry(id)!)]) });
  return { ask, faults, repair, judge, scanner, folder, generatorDir, cache, userData, files: () => fs.readdirSync(folder).sort(), bytes: (name: string) => fs.readFileSync(path.join(folder, name + '.pms')) };
}
const brief = (maps: FaultyMap[]) => maps.map(({ name, faults }) => [name, faults]);

test('maps with faults are listed, his best ones first and excluded ones last', async (t) => {
  const { faults, judge } = await library(t);
  judge('ctf_gap', 1, 4.5);
  judge('ctf_both', 6, null);
  const { maps, unread } = await faults();
  assert.deepEqual([brief(maps), unread], [[['ctf_gap', { gaps: 1 }], ['ctf_wall', { walls: 1 }], ['ctf_both', { walls: 1, gaps: 1 }]], 0]);
  assert.deepEqual(maps[0].record, { rating: 4.5, category: 'CTF' });
});

test('many maps are read by helpers after a start, a stop keeps what was read, and later only new maps are', async (t) => {
  const maps = Object.fromEntries(Array.from({ length: 130 }, (_, i) => ['dm_' + i, faultyMap((map) => { if (i % 2) emptyCell(map, HOLE); }, 'map ' + i)]));
  const { ask, scanner, folder } = await library(t, maps);
  const untilDone = async () => {
    for (;;) {
      const { status, body } = await ask<LibraryFaults>('faults');
      assert.equal(status, 200);
      if (body.maps) return body;
      assert.ok(body.done <= body.total);
    }
  };
  assert.deepEqual((await ask('faults')).body, { maps: [], unread: 130, unreadable: 0 }, 'nothing is read without being asked for');
  await ask('faults', {});
  await ask('faults', { stop: true });
  const stopped = await untilDone();
  assert.ok(stopped.unread > 0 && stopped.unread <= 130);
  await ask('faults', {});
  const done = await untilDone();
  assert.deepEqual([done.maps.length, done.unread], [65, 0]);
  fs.writeFileSync(path.join(folder, 'dm_new.pms'), faultyMap((map) => turnOutward(map, 3), 'new'));
  fs.writeFileSync(path.join(folder, 'dm_torn.pms'), faultyMap().subarray(0, 700));
  await scanner.scanAsync(true);
  const now = await untilDone();
  assert.deepEqual([now.maps.length, now.unread, now.unreadable], [66, 0, 1]);
});

test('a helper that ends in the middle is told once, and the next search goes on from there', async (t) => {
  t.mock.method(console, 'error', () => {});
  const maps = Object.fromEntries(Array.from({ length: 60 }, (_, i) => ['dm_' + i, faultyMap((map) => emptyCell(map, HOLE), 'map ' + i)]));
  const { base, root, cache, thumbs } = soldatFolder('sms-faults-', maps), scanner = openScanner(root, [], [], cache, thumbs);
  await scanner.scanAsync(false);
  const health = new LibraryHealth({ scanner, generatorDir: path.join(base, 'generator'), cacheDir: cache });
  t.after(() => health.close());
  const all = async () => { for (;;) { const found = await health.list(() => undefined, 200); if (found.maps) return found; } };
  health.start();
  for (const helper of (health as unknown as { last: { helpers: Set<ChildProcess> } }).last.helpers) helper.kill();
  await assert.rejects(all(), /ended early/);
  assert.equal((await all()).unread, 60);
  health.start();
  assert.deepEqual([(await all()).maps.length, (await all()).unread], [60, 0]);
});

test('a file another program holds is no damaged map and is read again later', async (t) => {
  const { faults, folder } = await library(t), file = path.join(folder, 'ctf_gap.pms'), read = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (...args: Parameters<typeof read>) => {
    if (args[0] === file) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
    return read(...args);
  });
  const held = await faults();
  assert.deepEqual([brief(held.maps).map(([name]) => name), held.unreadable], [['ctf_both', 'ctf_wall'], 0]);
  t.mock.restoreAll();
  assert.deepEqual(brief((await faults()).maps).map(([name]) => name), ['ctf_both', 'ctf_gap', 'ctf_wall']);
});

test('a repair writes a copy beside the map, which stays byte for byte, and follows its category but not its stars', async (t) => {
  const { faults, repair, judge, files, bytes, generatorDir, scanner, ask } = await library(t);
  judge('ctf_both', 1, 5);
  const { status, body } = await repair('gaps', 'ctf_both');
  assert.deepEqual([status, body.failed, body.copies], [200, [], [{ id: 'ctf_both', name: 'ctf_both', copy: { id: 'ctf_both_f', name: 'ctf_both_f' }, repaired: { gaps: 1 } }]]);
  assert.deepEqual(files(), ['ctf_both.pms', 'ctf_both_f.pms', 'ctf_fine.pms', 'ctf_gap.pms', 'ctf_wall.pms']);
  assert.ok(bytes('ctf_both').equals(BROKEN.ctf_both));
  assert.deepEqual(mapFaults(parsePmsFull(bytes('ctf_both_f'))), { walls: 1 }, 'the wall is solid only when that was asked for');
  assert.deepEqual(labelledLibrary(generatorDir, scanner.getAllEntries()).labels.get('ctf_both_f'), { mode: 'ctf', category: 'CTF' });
  const listed = (await faults()).maps.find(({ name }) => name === 'ctf_both')!;
  assert.deepEqual(listed.copies, [{ id: 'ctf_both_f', name: 'ctf_both_f', kinds: ['gaps'] }]);

  // The same repair again finds its copy, another one gets the next name
  assert.deepEqual((await repair('gaps', 'ctf_both')).body.copies.map(({ copy, already }) => [copy.name, already]), [['ctf_both_f', true]]);
  assert.deepEqual((await repair('walls', 'ctf_both')).body.copies.map(({ copy, repaired }) => [copy.name, repaired]), [['ctf_both_2_f', { walls: 1, gaps: 1 }]]);
  assert.equal(mapFaults(parsePmsFull(bytes('ctf_both_2_f'))), undefined);

  const { body: comparison } = await ask<PairComparison>('near-copies/compare?a=ctf_both&b=ctf_both_2_f');
  assert.deepEqual(comparison.differences.map(({ params }) => [params!.label, params!.left, params!.right]), [['Walls players walk through', 1, 0], ['Gaps inside walls', 1, 0]]);
});

test('the repaired copy takes the place of the map with its name, stars and marks, and one undo takes it back', async (t) => {
  const { repair, judge, files, ask, scanner, generatorDir, userData, bytes } = await library(t);
  judge('ctf_wall', 1, 4);
  userData.update('ctf_wall', { favorite: true, tags: ['fun'] });
  await repair('walls', 'ctf_wall');
  const repaired = bytes('ctf_wall_f'), key = (id: string) => auditKey(scanner.getMapEntry(id)!), record = () => labelledLibrary(generatorDir, scanner.getAllEntries()).labels.get('ctf_wall');
  const { body } = await ask<LibraryMoveResult>('delete', { mapIds: ['ctf_wall'], kept: [['ctf_wall', 'ctf_wall_f']], names: [['ctf_wall_f', 'ctf_wall']], files: [['ctf_wall', key('ctf_wall')], ['ctf_wall_f', key('ctf_wall_f')]] });
  assert.deepEqual([body.failed, files()], [[], ['ctf_both.pms', 'ctf_fine.pms', 'ctf_gap.pms', 'ctf_wall.pms']]);
  assert.ok(bytes('ctf_wall').equals(repaired));
  assert.deepEqual([record(), userData.get('ctf_wall')?.favorite, userData.get('ctf_wall')?.tags], [{ mode: 'ctf', category: 'CTF', rating: 4 }, true, ['fun']]);
  assert.equal((await ask('undo', body.undo)).status, 200);
  assert.ok(bytes('ctf_wall').equals(BROKEN.ctf_wall) && bytes('ctf_wall_f').equals(repaired));
  assert.deepEqual(record(), { mode: 'ctf', category: 'CTF', rating: 4 });
});

test('the copy of an excluded map is excluded, and still is when it has taken its place', async (t) => {
  const { repair, judge, ask, scanner, generatorDir } = await library(t);
  judge('ctf_wall', 6, 2);
  await Promise.all([repair('walls', 'ctf_wall'), repair('walls', 'ctf_wall')]);
  const excluded = () => scanner.getAllEntries().filter(labelledLibrary(generatorDir, scanner.getAllEntries()).excluded).map(({ baseName }) => baseName).sort();
  assert.deepEqual(excluded(), ['ctf_wall', 'ctf_wall_f'], 'two windows at once write one copy');
  const key = (id: string) => auditKey(scanner.getMapEntry(id)!);
  const { body } = await ask<LibraryMoveResult>('delete', { mapIds: ['ctf_wall'], kept: [['ctf_wall', 'ctf_wall_f']], names: [['ctf_wall_f', 'ctf_wall']], files: [['ctf_wall', key('ctf_wall')], ['ctf_wall_f', key('ctf_wall_f')]] });
  assert.deepEqual([body.failed, excluded()], [[], ['ctf_wall']]);
  await ask('undo', body.undo);
  assert.deepEqual(excluded(), ['ctf_wall', 'ctf_wall_f']);
});

test('a long name is cut to what servers take, and what cannot be repaired is said', async (t) => {
  const { repair, ask, folder, scanner, files } = await library(t, { ctf_a_rather_long_name: BROKEN.ctf_gap, ctf_fine: BROKEN.ctf_fine });
  assert.equal((await repair('gaps', 'ctf_a_rather_long_name')).body.copies[0].copy.name, 'ctf_a_rather_l_f');
  const fine = await repair('gaps', 'ctf_fine');
  assert.deepEqual([fine.body.copies, fine.body.failed], [[], [{ name: 'ctf_fine', error: 'There is nothing to repair on this map any more.' }]]);
  const old = auditKey(scanner.getMapEntry('ctf_a_rather_long_name')!);
  fs.writeFileSync(path.join(folder, 'ctf_a_rather_long_name.pms'), faultyMap((map) => emptyCell(map, HOLE), 'another map'));
  const { body } = await ask<RepairedMaps>('faults/repair', { kind: 'gaps', maps: [['ctf_a_rather_long_name', old]] });
  assert.match(body.failed[0].error, /no longer in the library/);
  assert.deepEqual(files().length, 3);
  assert.equal((await ask('faults/repair', { kind: 'colour', maps: [['ctf_fine', '']] })).status, 400);
});

test('the number of maps with a picture is the one the search for it finds', async (t) => {
  const other = faultyMap((map) => { map.scenery[0].filename = 'CRATE.png'; }), without = faultyMap((map) => { map.props = []; });
  const { ask, scanner } = await library(t, { dm_a: BROKEN.ctf_fine, dm_b: other, dm_c: without });
  assert.deepEqual((await ask('picture-use', { files: ['crate.bmp', 'nothing.png'] })).body, { maps: { 'crate.bmp': 2, 'nothing.png': 0 } });
  assert.equal(scanner.queryMaps({ searchQuery: 'uses:"crate.bmp"' }).totalFiltered, 2);
});
