import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import AdmZip from 'adm-zip';
import express from 'express';
import sharp from 'sharp';
import type { LibraryRestoreResult } from '../src/shared/apiTypes';
import type { NearCopyMember, PairComparison } from '../src/shared/nearCopyTypes';
import type { AddedPack, NewMapsAdded, NewMapsReading } from '../src/shared/newMaps';
import { compileMapSectors, createPolygonFromPoints } from '../src/shared/pmsCompiler';
import { parsePmsFull, serializePms, type PmsMapData } from '../src/shared/pmsParser';
import { auditKey } from '../src/server/climbCollections';
import type { MapNotes } from '../src/server/carriedRecords';
import { FirstNames } from '../src/server/firstNames';
import { RemovedMaps, type RemovedMap } from '../src/server/leftOutMaps';
import { createLibraryRouter } from '../src/server/libraryRouter';
import { trainingLabelsRouter } from '../src/server/trainingLabels';
import { asideId, labelledLibrary, mapTrainingKeys, openStore } from '../src/server/trainingStore';
import { UserDataStore } from '../src/server/userDataStore';
import { buildSyntheticPms } from './helpers';
import { openScanner, soldatFolder } from './scratch';

/** A map whose ground is another one for every seed */
function mapOf(seed: number, { scenery = ['rock.png'], title = 'map', texture = 'default.bmp', change }: { scenery?: string[]; title?: string; texture?: string; change?: (map: PmsMapData) => void } = {}): Buffer {
  const map = parsePmsFull(buildSyntheticPms({ props: scenery.length, scenery, title }));
  const at = (n: number) => ((seed * 7919 + n * 104729) % 997) - 498;
  map.polygons = Array.from({ length: 6 + (seed % 5) * 3 }, (_, i) => createPolygonFromPoints([{ x: at(i) * 2, y: at(i + 50) }, { x: at(i) * 2 + 60 + at(i + 9) / 9, y: at(i + 50) + 4 }, { x: at(i) * 2 + 20, y: at(i + 50) + 70 }]))
    .map((polygon, index) => ({ ...polygon, index }));
  map.texture = texture;
  change?.(map);
  return Buffer.from(serializePms({ ...map, ...compileMapSectors(map.polygons) }));
}
/** A picture of coloured stripes, another one for every seed */
function picture(seed: number, size = 32): Promise<Buffer> {
  const pixels = Buffer.alloc(size * size * 3);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const stripe = Math.floor(((seed % 2 ? x : y) / size) * 8);
    pixels.set([(stripe * seed * 53) % 256, (stripe * 91 + seed * 31) % 256, (seed * 97) % 256], (y * size + x) * 3);
  }
  return sharp(pixels, { raw: { width: size, height: size, channels: 3 } }).png().toBuffer();
}
const zip = (files: Record<string, Buffer>) => {
  const archive = new AdmZip();
  for (const [name, bytes] of Object.entries(files)) archive.addFile(name, bytes);
  return archive.toBuffer();
};
/** Every file below a folder with its bytes */
const snapshot = (dir: string) => Object.fromEntries(fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
  .map((entry): [string, string] => { const file = path.join(entry.parentPath, entry.name); return [path.relative(dir, file).replaceAll('\\', '/'), fs.readFileSync(file).toString('base64')]; }).sort());

async function library(t: TestContext, maps: Record<string, Buffer>, pictures: Record<string, Buffer> = {}) {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  const { base, root, cache, thumbs } = soldatFolder('sms-new-maps-', maps), backups = path.join(base, 'backups'), generatorDir = path.join(base, 'generator');
  for (const folder of ['scenery-gfx', 'textures/edges']) fs.mkdirSync(path.join(root, folder), { recursive: true });
  for (const [file, bytes] of Object.entries({ 'textures/default.bmp': await picture(1), ...pictures })) fs.writeFileSync(path.join(root, file), bytes);
  const scanner = openScanner(root, [], [], cache, thumbs), userData = new UserDataStore(path.join(base, 'user-data.json')), firstNames = new FirstNames(path.join(base, 'first-names.json'));
  await scanner.scanAsync(true);
  const removed = new RemovedMaps(path.join(base, 'removed-maps.json'), backups);
  let gone: RemovedMap[] = [];
  const notes: MapNotes = { userData, firstNames, lastDeleted: (id) => router.names.lastDeleted(id, gone) };
  const training = trainingLabelsRouter(generatorDir, scanner, () => new Map(), () => gone, () => router.excludedCopies);
  const router = createLibraryRouter({ scanner, userData, generatorDir, cacheDir: cache, backupsDir: backups, decisionsFile: path.join(base, 'copy-decisions.json'), firstNames, removedMaps: removed, exclude: training.exclude, notes,
    management: { read: () => ({ enabled: true, atOnce: false }), change: () => {} } });
  const app = express();
  app.use(express.json());
  app.use('/api/library', router);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => { server.close(); server.closeAllConnections(); router.close(); });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/library/`;
  const ask = async <T>(route: string, body?: unknown, method = body ? 'POST' : 'GET'): Promise<T> => {
    const response = await fetch(url + route, { method, ...(body instanceof Buffer ? { body: new Uint8Array(body) } : body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
    const answer = await response.json();
    if (!response.ok) throw Object.assign(new Error(answer.error), { status: response.status });
    return answer;
  };
  const judge = (id: string, category: number | null, rating: number | null) => {
    const { crc32, fileSize } = scanner.getMapEntry(id)!, db = openStore(generatorDir);
    db.prepare('INSERT INTO training_source(id,crc32,fileSize,categoryId,rating) VALUES(?,?,?,?,?)').run(id, crc32, fileSize, category, rating);
    db.exec('UPDATE training_state SET revision=revision+1 WHERE id=1');
    db.close();
  };
  const remove = async (id: string) => { await ask('delete', { mapIds: [id] }); gone = await removed.list(); };
  /** Sends the files as the window does, and waits until they are read */
  const open = async (files: Record<string, Buffer>): Promise<NewMapsReading> => {
    const { id } = await ask<NewMapsReading>('new-maps', {});
    for (const [name, bytes] of Object.entries(files)) await ask(`new-maps/${id}/file?name=${encodeURIComponent(name)}`, bytes, 'PUT');
    await ask(`new-maps/${id}/read`, {});
    for (;;) {
      const state = await ask<NewMapsReading>('new-maps/' + id);
      if (state.step === 'ready' || state.step === 'failed') return state;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  const add = ({ id, maps }: NewMapsReading, names = maps.map(({ name }) => name)) => ask<NewMapsAdded>(`new-maps/${id}/add`, { maps: maps.filter(({ name }) => names.includes(name)).map((map) => map.id) });
  const labels = () => labelledLibrary(generatorDir, scanner.getAllEntries()).labels;
  return { root, cache, backups, scanner, userData, generatorDir, ask, judge, remove, open, add, labels, removed, find: router.newMaps };
}

test('of a pack only the maps are offered that he does not have, has not deleted and has not excluded', async (t) => {
  const env = await library(t, {
    ctf_have: mapOf(1), ctf_clean: mapOf(2, { scenery: ['s_rock_0123456789abc.png'] }), ctf_gone: mapOf(3), ctf_out: mapOf(4), dm_kept: mapOf(5), dm_kept_too: mapOf(5, { title: 'another name' }),
  }, { 'scenery-gfx/rock.png': await picture(3), 'scenery-gfx/s_rock_0123456789abc.png': await picture(3) });
  env.judge('ctf_out', 6, null);
  await env.remove('ctf_gone');
  // Of a map he deleted a copy stayed: he has it
  await env.remove('dm_kept');
  const pack = zip({
    'maps/ctf_have_x.pms': mapOf(1), 'maps/ctf_clean.pms': mapOf(2), 'maps/ctf_gone.pms': mapOf(3, { title: 'saved again' }), 'maps/ctf_out_b.pms': mapOf(4, { title: 'saved again' }),
    'maps/dm_kept.pms': mapOf(5), 'maps/ctf_new.pms': mapOf(6), 'more/maps/ctf_new_again.pms': mapOf(6), 'maps/broken.pms': Buffer.from('no map at all'), 'readme.txt': Buffer.from('hello'), 'scenery-gfx/rock.png': await picture(3),
  });
  const { maps, leftOut, step, unread } = await env.open({ 'pack.zip': pack });
  assert.deepEqual([step, unread], ['ready', []]);
  assert.deepEqual(maps.map(({ name, missing, renamed, like }) => ({ name, missing, renamed, like })), [{ name: 'ctf_new', missing: [], renamed: 0, like: undefined }]);
  assert.deepEqual(leftOut.map(({ name, why, as }) => [name, why, as]), [
    ['broken', 'broken', undefined], ['ctf_clean', 'library', undefined], ['ctf_gone', 'deleted', undefined], ['ctf_have_x', 'library', 'ctf_have'], ['ctf_out_b', 'excluded', 'ctf_out'], ['dm_kept', 'library', 'dm_kept_too'],
  ]);
});

test('added maps look as in their pack, no file of the game changes, and one undo removes exactly what was written', async (t) => {
  const [tree, otherTree, rock, ground, edge] = await Promise.all([picture(3), picture(4), picture(5), picture(6), picture(7)]);
  const env = await library(t, { ctf_old: mapOf(1, { scenery: ['tree.png'], texture: 'ground.bmp' }) },
    { 'scenery-gfx/tree.png': tree, 'scenery-gfx/known.png': rock, 'textures/ground.bmp': await picture(8) });
  const before = snapshot(env.root), made = new Date('2009-05-17T10:00:00Z');
  const archive = new AdmZip(zip({
    'maps/ctf_a.pms': mapOf(2, { scenery: ['tree.png', 'new.png', 'known.png'], texture: 'ground.bmp' }), 'maps/ctf_b.pms': mapOf(3, { scenery: ['new.png'] }), 'maps/ctf_c.pms': mapOf(9, { scenery: ['nowhere.png'] }),
    'scenery-gfx/tree.png': otherTree, 'scenery-gfx/new.png': await picture(9), 'scenery-gfx/known.png': rock, 'scenery-gfx/unused.png': await picture(10), 'textures/ground.bmp': ground, 'textures/edges/ground.png': edge,
  }));
  for (const entry of archive.getEntries()) entry.header.time = made;
  const reading = await env.open({ 'pack.zip': archive.toBuffer() });
  assert.deepEqual(reading.maps.map(({ name, renamed, missing }) => [name, renamed, missing]), [['ctf_a', 2, []], ['ctf_b', 0, []], ['ctf_c', 0, ['nowhere.png']]]);
  assert.deepEqual(snapshot(env.root), before, 'looking at a pack writes nothing into the game folder');
  // Shown in the window with the pictures of the pack
  const shown = env.find.find(reading.maps[0].id)!.entry;
  assert.deepEqual(shown.sceneryAssets.map(({ diskFullPath }) => fs.readFileSync(diskFullPath!).toString('base64')), [otherTree, await picture(9), rock].map((one) => one.toString('base64')));

  const { added, files, failed, undo } = await env.add(reading, ['ctf_a', 'ctf_b']);
  assert.deepEqual([added.map(({ id, name }) => [id, name]), failed], [[['ctf_a', 'ctf_a'], ['ctf_b', 'ctf_b']], []]);
  const after = snapshot(env.root), written = Object.keys(after).filter((file) => !(file in before));
  for (const file of Object.keys(before)) assert.equal(after[file], before[file], file);
  assert.deepEqual(files.map((file) => path.relative(env.root, file).replaceAll('\\', '/')).sort(), written);
  assert.deepEqual(written.map((file) => file.replace(/_[0-9a-f]{8}\./, '_#.')), ['maps/ctf_a.pms', 'maps/ctf_b.pms', 'scenery-gfx/new.png', 'scenery-gfx/tree_#.png', 'textures/edges/ground_#.png', 'textures/ground_#.bmp']);
  assert.equal(after['maps/ctf_b.pms'], mapOf(3, { scenery: ['new.png'] }).toString('base64'), 'a map whose pictures keep their names stays the same file');
  const map = env.scanner.getMapEntry('ctf_a')!, bytes = (file?: string | null) => fs.readFileSync(file!).toString('base64');
  assert.deepEqual([...map.sceneryAssets.map(({ diskFullPath }) => bytes(diskFullPath)), bytes(map.textureInfo.diskFullPath), bytes(map.textureInfo.edgeFullPath)],
    [otherTree, await picture(9), rock, ground, edge].map((one) => one.toString('base64')));
  // The time of a ZIP has no time zone
  assert.equal(new Date(map.mtimeMs).getFullYear(), 2009);
  const open = async () => (await env.ask<NewMapsReading>('new-maps/' + reading.id)).maps.filter((map) => !map.added).map(({ name }) => name);
  assert.deepEqual(await open(), ['ctf_c']);

  const back = await env.ask<LibraryRestoreResult>('undo', undo);
  assert.deepEqual([back.left, back.failed, back.changed], [['ctf_a', 'ctf_b'], [], undefined]);
  assert.deepEqual(await open(), ['ctf_a', 'ctf_b', 'ctf_c'], 'they can be added again');
  assert.deepEqual(snapshot(env.root), before);
  assert.deepEqual(env.scanner.getAllEntries().map(({ id }) => id), ['ctf_old']);
  await assert.rejects(env.ask('undo', undo), (err: { status: number }) => err.status === 410);
  assert.deepEqual(fs.readdirSync(env.backups), []);
});

test('the same pack once more: maps with new names of their pictures are recognised, and the pictures are not written twice', async (t) => {
  const env = await library(t, { ctf_old: mapOf(1, { scenery: ['tree.png'] }) }, { 'scenery-gfx/tree.png': await picture(3) });
  const other = await picture(4), first = await env.open({ 'a.zip': zip({ 'ctf_a.pms': mapOf(2, { scenery: ['tree.png'] }), 'tree.png': other }) });
  await env.add(first);
  const second = await env.open({ 'a.zip': zip({ 'ctf_a.pms': mapOf(2, { scenery: ['tree.png'] }), 'ctf_b.pms': mapOf(3, { scenery: ['tree.png'] }), 'tree.png': other }) });
  assert.deepEqual([second.maps.map(({ name }) => name), second.leftOut.map(({ name, why }) => [name, why])], [['ctf_b'], [['ctf_a', 'library']]]);
  const { files } = await env.add(second);
  assert.deepEqual(files.map((file) => path.basename(file)), ['ctf_b.pms']);
  assert.equal(env.scanner.getMapEntry('ctf_b')!.missingAssetsCount, 0);
});

test('where the game has a larger drawing of the same picture the map keeps its reference and shows that one', async (t) => {
  const env = await library(t, {}, { 'scenery-gfx/tree.png': await picture(3, 128) });
  const { maps } = await env.open({ 'a.zip': zip({ 'ctf_a.pms': mapOf(2, { scenery: ['tree.bmp'] }), 'scenery-gfx/tree.bmp': await picture(3, 32) }) });
  assert.deepEqual(maps.map(({ renamed, missing }) => [renamed, missing]), [[0, []]]);
  const { files } = await env.add(await env.ask<NewMapsReading>('new-maps/' + maps[0].id.split('/')[1]));
  assert.deepEqual(files.map((file) => path.basename(file)), ['ctf_a.pms']);
  // The other way round the pack has the newer drawing, and a map he has already is worth a look for it
  await env.add(await env.open({ 'b.zip': zip({ 'ctf_b.pms': mapOf(3, { scenery: ['bush.png'] }), 'bush.png': await picture(5, 32) }) }));
  const newer = await env.open({ 'c.zip': zip({ 'ctf_b.pms': mapOf(3, { scenery: ['bush.png'] , title: 'new pictures' }), 'bush.png': await picture(5, 128) }) });
  assert.deepEqual(newer.maps.map(({ name, inPack, renamed, like }) => [name, inPack, renamed, like?.name, like?.score]), [['ctf_b_2', 'ctf_b', 1, 'ctf_b', 1]]);
});

test('a new map under the name of a deleted one starts without its stars, and that one gets them back', async (t) => {
  const env = await library(t, { ctf_x: mapOf(1), ctf_y: mapOf(2) }, { 'scenery-gfx/rock.png': await picture(3) });
  env.judge('ctf_x', 1, 4.5);
  env.userData.update('ctf_x', { favorite: true });
  const key = auditKey(env.scanner.getMapEntry('ctf_x')!);
  await env.remove('ctf_x');
  const { undo } = await env.add(await env.open({ 'a.zip': zip({ 'ctf_x.pms': mapOf(7) }) }));
  assert.deepEqual([env.labels().get('ctf_x'), env.userData.get('ctf_x')], [undefined, undefined]);
  assert.ok(Object.hasOwn(mapTrainingKeys(env.generatorDir), asideId('ctf_x', key)), 'the stars wait for the deleted map');
  await env.ask('undo', undo);
  const { maps } = await env.ask<{ maps: Array<{ file: string }> }>('removed');
  await env.ask('restore', { files: maps.map(({ file }) => file) });
  assert.deepEqual([env.labels().get('ctf_x')?.rating, env.userData.get('ctf_x')?.favorite], [4.5, true]);
});

test('a map with a name that is taken gets a number, stands behind the new ones as a copy, and can be compared', async (t) => {
  const env = await library(t, { ctf_x: mapOf(1, { scenery: ['rock.png', 'rock.png', 'rock.png'] }) }, { 'scenery-gfx/rock.png': await picture(3) });
  const version = mapOf(1, { scenery: ['rock.png', 'rock.png', 'rock.png'], change: (map) => { map.spawnpoints.push({ index: 0, active: true, x: 40, y: 0, team: 1 }); } });
  const reading = await env.open({ 'ctf_x.pms': version, 'ctf_z.pms': mapOf(8) });
  assert.deepEqual(reading.maps.map(({ name, inPack, like }) => [name, inPack, like?.name]), [['ctf_z', undefined, undefined], ['ctf_x_2', 'ctf_x', 'ctf_x']]);
  const [, copy] = reading.maps, { members } = await env.ask<{ members: NearCopyMember[] }>(`new-maps/${reading.id}/similar?map=${encodeURIComponent(copy.id)}`);
  assert.deepEqual(members.map(({ id }) => id), [copy.id, 'ctf_x']);
  const comparison = await env.ask<PairComparison>(`near-copies/compare?a=ctf_x&b=${encodeURIComponent(copy.id)}`);
  assert.ok(comparison.differences.some(({ params }) => params?.label === 'Spawn points'));
  const { added } = await env.add(reading, ['ctf_x_2']);
  assert.deepEqual(added.map(({ id }) => id), ['ctf_x_2']);
});

test('taking an adding back leaves a map he has changed since, with its pictures, and a picture another map uses by now', async (t) => {
  const env = await library(t, {});
  const { undo } = await env.add(await env.open({ 'a.zip': zip({
    'ctf_a.pms': mapOf(2, { scenery: ['one.png'] }), 'ctf_b.pms': mapOf(3, { scenery: ['two.png'] }), 'ctf_c.pms': mapOf(4, { scenery: ['three.png'] }), 'one.png': await picture(3), 'two.png': await picture(4), 'three.png': await picture(5) }) }));
  fs.writeFileSync(path.join(env.root, 'maps', 'ctf_a.pms'), mapOf(2, { scenery: ['one.png'], title: 'worked on' }));
  fs.writeFileSync(path.join(env.root, 'maps', 'ctf_own.pms'), mapOf(9, { scenery: ['two.png'] }));
  await env.scanner.scanAsync(true);
  const { left, changed } = await env.ask<LibraryRestoreResult>('undo', undo);
  assert.deepEqual([left, changed], [['ctf_b', 'ctf_c'], ['ctf_a']]);
  assert.deepEqual([fs.readdirSync(path.join(env.root, 'maps')), fs.readdirSync(path.join(env.root, 'scenery-gfx'))], [['ctf_a.pms', 'ctf_own.pms'], ['one.png', 'two.png']]);
});

test('a map of the pack that lies in the bin keeps its pictures when the pack is taken back', async (t) => {
  const env = await library(t, {});
  const { undo } = await env.add(await env.open({ 'a.zip': zip({
    'ctf_a.pms': mapOf(2, { scenery: ['one.png'] }), 'ctf_b.pms': mapOf(3, { scenery: ['two.png'] }), 'one.png': await picture(3), 'two.png': await picture(4) }) }));
  await env.remove('ctf_a');
  assert.deepEqual((await env.ask<LibraryRestoreResult>('undo', undo)).left, ['ctf_b']);
  assert.deepEqual(fs.readdirSync(path.join(env.root, 'scenery-gfx')), ['one.png']);
  const { maps } = await env.ask<{ maps: Array<{ file: string }> }>('removed');
  await env.ask('restore', { files: maps.map(({ file }) => file) });
  assert.deepEqual(env.scanner.getMapEntry('ctf_a')?.sceneryAssets.map(({ status }) => status), ['custom']);
});

test('a second window that adds at the same time does not offer the pack that is just being added', async (t) => {
  const env = await library(t, {}), reading = await env.open({ 'a.zip': zip({ 'ctf_a.pms': mapOf(2), 'ctf_b.pms': mapOf(3) }) }), scan = env.scanner.scanAsync.bind(env.scanner);
  let calls = 0, seen: AddedPack[] | undefined, status: number | undefined;
  t.mock.method(env.scanner, 'scanAsync', async (...args: Parameters<typeof scan>) => {
    // The second reading of the library comes when everything is written
    if (++calls === 2) {
      status = await env.add(reading).then(() => 200, (err) => err.status);
      seen = await env.ask<AddedPack[]>('new-maps/lately');
    }
    return scan(...args);
  });
  await env.add(reading);
  assert.deepEqual([status, seen], [409, []]);
  assert.equal((await env.ask<AddedPack[]>('new-maps/lately')).length, 1);
});

test('a pack is offered for taking back for 30 days, also one whose adding was cut off', async (t) => {
  const env = await library(t, { ctf_old: mapOf(1) }), before = snapshot(env.root), lately = () => env.ask<AddedPack[]>('new-maps/lately');
  const { undo } = await env.add(await env.open({ 'Winter maps.part1.zip': zip({ 'maps/ctf_a.pms': mapOf(2), 'maps/ctf_b.pms': mapOf(3) }) }));
  const [pack, ...more] = await lately();
  assert.deepEqual([pack.folder, pack.name, pack.maps, pack.unfinished, more], [undo!.added, 'Winter maps', 2, undefined, []]);
  assert.ok(Math.abs(pack.at - Date.now()) < 60_000);
  // The program ended while the second map was on its way: the list has it, its place has only the beginning of a copy
  const folder = path.join(env.backups, undo!.added!), about = path.join(folder, 'pack.json'), told = JSON.parse(fs.readFileSync(about, 'utf8')), later = (days: number) => fs.writeFileSync(about, JSON.stringify({ name: told.name, at: Date.now() - days * 86_400_000 }));
  later(29);
  fs.renameSync(path.join(env.root, 'maps', 'ctf_b.pms'), path.join(env.root, 'maps', 'ctf_b.pms.part'));
  env.find.removeLeftovers();
  await env.scanner.scanAsync(true);
  assert.deepEqual((await lately()).map(({ maps, unfinished }) => [maps, unfinished]), [[1, true]]);
  await env.ask('undo', { added: undo!.added });
  assert.deepEqual([snapshot(env.root), await lately()], [before, []]);

  // One from before the packs had names is called by its first map; after 30 days only the list goes, the maps stay
  const next = await env.add(await env.open({ 'ctf_c.pms': mapOf(4) })), dir = path.join(env.backups, next.undo!.added!);
  fs.rmSync(path.join(dir, 'pack.json'));
  assert.deepEqual((await lately()).map(({ name, maps, unfinished }) => [name, maps, unfinished]), [['ctf_c', 1, undefined]]);
  const old = new Date(Date.now() - 31 * 86_400_000);
  fs.utimesSync(path.join(dir, 'files.jsonl'), old, old);
  assert.deepEqual(await lately(), []);
  env.find.removeLeftovers();
  assert.deepEqual([fs.existsSync(dir), fs.existsSync(path.join(env.root, 'maps', 'ctf_c.pms'))], [false, true]);
});

test('a taking back that ended in the middle is offered again until its pictures are gone too', async (t) => {
  const env = await library(t, {}), before = snapshot(env.root), lately = () => env.ask<AddedPack[]>('new-maps/lately');
  const { undo } = await env.add(await env.open({ 'a.zip': zip({ 'ctf_a.pms': mapOf(2, { scenery: ['one.png'] }), 'one.png': await picture(3) }) }));
  // The map is gone when the program ends, its picture is still there
  const mocked = t.mock.method(env.scanner, 'removeMaps', async () => { throw new Error('ended'); });
  await assert.rejects(env.ask('undo', undo));
  mocked.mock.restore();
  assert.deepEqual([fs.readdirSync(path.join(env.root, 'maps')), fs.readdirSync(path.join(env.root, 'scenery-gfx'))], [[], ['one.png']]);
  assert.deepEqual((await lately()).map(({ name, maps, takingBack }) => [name, maps, takingBack]), [['a', 0, true]]);
  await env.ask('undo', { added: undo!.added });
  assert.deepEqual([snapshot(env.root), await lately()], [before, []]);
});

test('while a map cannot be taken away nothing is forgotten, and the undo works once it can', async (t) => {
  const env = await library(t, {}), { undo } = await env.add(await env.open({ 'a.zip': zip({ 'ctf_a.pms': mapOf(2, { scenery: ['one.png'] }), 'ctf_b.pms': mapOf(3), 'one.png': await picture(3) }) }));
  const unlink = fs.promises.unlink, mocked = t.mock.method(fs.promises, 'unlink', async (file: string) => {
    if (file.endsWith('ctf_a.pms')) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    return unlink(file);
  });
  const first = await env.ask<LibraryRestoreResult>('undo', undo);
  assert.deepEqual([first.left, first.failed.map(({ name }) => name), env.scanner.getMapEntry('ctf_a')!.missingAssetsCount], [['ctf_b'], ['ctf_a.pms'], 0]);
  mocked.mock.restore();
  const second = await env.ask<LibraryRestoreResult>('undo', undo);
  assert.deepEqual([second.left, second.failed, fs.readdirSync(path.join(env.root, 'scenery-gfx'))], [['ctf_a'], [], []]);
});

test('a picture that came into the game folder meanwhile is not written over: its map stays out, the others are added', async (t) => {
  const env = await library(t, {}), reading = await env.open({ 'a.zip': zip({ 'ctf_a.pms': mapOf(2, { scenery: ['one.png'] }), 'ctf_b.pms': mapOf(3, { scenery: ['two.png'] }), 'one.png': await picture(3), 'two.png': await picture(4) }) });
  const own = await picture(11);
  fs.writeFileSync(path.join(env.root, 'scenery-gfx', 'one.png'), own);
  fs.writeFileSync(path.join(env.root, 'maps', 'ctf_b.pms'), 'put there by hand');
  const { added, failed } = await env.add(reading);
  assert.deepEqual([added.map(({ name }) => name), failed.map(({ name }) => name)], [['ctf_b_2'], ['ctf_a']]);
  assert.ok(fs.readFileSync(path.join(env.root, 'scenery-gfx', 'one.png')).equals(own));
  assert.equal(fs.readFileSync(path.join(env.root, 'maps', 'ctf_b.pms'), 'utf8'), 'put there by hand');
});

test('names no computer can store are changed, and every map in the pack is still told by its own', async (t) => {
  const env = await library(t, {}), reading = await env.open({ 'a.zip': zip({ 'maps/con.pms': mapOf(1), 'maps/za\u017c\u00f3\u0142\u0107 g\u0119\u015bl\u0105.pms': mapOf(2), 'maps/???.pms': mapOf(3) }) });
  assert.deepEqual(reading.maps.map(({ name, inPack }) => [name, inPack]), [['map', '???'], ['map_con', 'con'], ['zazo_c_gesla', 'za\u017c\u00f3\u0142\u0107 g\u0119\u015bl\u0105']]);
  const { added, failed } = await env.add(reading);
  assert.deepEqual([added.length, failed], [3, []]);
});

test('a pack that cannot be read says why, and one that was given up leaves nothing behind', async (t) => {
  const env = await library(t, { ctf_x: mapOf(1) });
  const damaged = await env.open({ 'set.part02.rar': Buffer.from('the first volume is missing'), 'bad.zip': Buffer.from('no archive') });
  assert.deepEqual([damaged.step, damaged.maps, damaged.unread.map(({ path: file }) => file)], ['ready', [], ['bad.zip', 'set.part02.rar']]);
  await assert.rejects(env.ask(`new-maps/${(await env.ask<NewMapsReading>('new-maps', {})).id}/file?name=setup.exe`, Buffer.from('x'), 'PUT'), /setup\.exe/);
  const reading = await env.open({ 'a.zip': zip({ '../../ctf_out.pms': mapOf(5), 'ctf_in.pms': mapOf(6) }) });
  assert.deepEqual(reading.maps.map(({ name }) => name).filter((name) => name !== 'ctf_out'), ['ctf_in']);
  await env.ask('new-maps/' + reading.id, undefined, 'DELETE');
  assert.deepEqual(fs.readdirSync(path.join(env.cache, 'new-maps')), []);
  await assert.rejects(env.ask('new-maps/' + reading.id), (err: { status: number }) => err.status === 404);
  assert.equal(env.find.find(reading.maps[0].id), undefined);
});

test('a damaged map whose pictures would need new names is told, and the other maps of the pack are offered', async (t) => {
  const env = await library(t, {}, { 'scenery-gfx/tree.png': await picture(3) }), whole = mapOf(2, { scenery: ['tree.png'] });
  const files: Record<string, Buffer> = { 'ctf_fine.pms': mapOf(3, { scenery: ['tree.png'] }), 'tree.png': await picture(4) };
  for (let cut = 4; cut < whole.length; cut += 40) files[`cut_${cut}.pms`] = Buffer.from(whole.subarray(0, whole.length - cut));
  const { step, maps, leftOut } = await env.open({ 'a.zip': zip(files) });
  assert.equal(step, 'ready');
  assert.ok(maps.some(({ name, renamed }) => name === 'ctf_fine' && renamed === 1));
  assert.ok(leftOut.every(({ why, reason }) => why === 'broken' && reason));
  assert.equal(maps.length + leftOut.length, Object.keys(files).length - 1);
});

test('when the disk is full in the middle nothing half written stays, and the list names only what is there', async (t) => {
  const env = await library(t, {}), before = snapshot(env.root);
  const reading = await env.open({ 'a.zip': zip({ 'ctf_a.pms': mapOf(2, { scenery: ['one.png'] }), 'ctf_b.pms': mapOf(3, { scenery: ['two.png'] }), 'ctf_c.pms': mapOf(4, { scenery: ['one.png'] }),
    'one.png': await picture(3), 'two.png': await picture(4) }) });
  const copyFile = fs.promises.copyFile, full = (...names: string[]) => t.mock.method(fs.promises, 'copyFile', async (from: string, to: string) => {
    await copyFile(from, to);
    if (names.some((name) => to.endsWith(name + '.part'))) throw Object.assign(new Error('full'), { code: 'ENOSPC' });
  });
  let mocked = full('two.png', 'ctf_c.pms');
  const { files, added, failed, undo } = await env.add(reading);
  mocked.mock.restore();
  assert.deepEqual([added.map(({ name }) => name), failed.map(({ name }) => name)], [['ctf_a'], ['ctf_b', 'ctf_c']]);
  const names = () => Object.keys(snapshot(env.root)).filter((file) => !(file in before));
  assert.deepEqual(names(), ['maps/ctf_a.pms', 'scenery-gfx/one.png']);
  assert.deepEqual(files.map((file) => path.relative(env.root, file).replaceAll('\\', '/')).sort(), names());
  await env.ask('undo', undo);
  assert.deepEqual(snapshot(env.root), before);
  mocked = full('.pms', '.png');
  const nothing = await env.add(await env.ask<NewMapsReading>('new-maps/' + reading.id));
  mocked.mock.restore();
  assert.deepEqual([nothing.files, nothing.undo, snapshot(env.root), fs.readdirSync(env.backups)], [[], undefined, before, []]);
});

test('an undo sees maps that came into the folder by hand a moment before, and leaves their pictures', async (t) => {
  const env = await library(t, {}), { undo } = await env.add(await env.open({ 'a.zip': zip({ 'ctf_a.pms': mapOf(2, { scenery: ['one.png'] }), 'one.png': await picture(3) }) }));
  fs.writeFileSync(path.join(env.root, 'maps', 'ctf_mine.pms'), mapOf(9, { scenery: ['one.png'] }));
  await env.ask('undo', undo);
  assert.deepEqual([fs.readdirSync(path.join(env.root, 'maps')), fs.readdirSync(path.join(env.root, 'scenery-gfx'))], [['ctf_mine.pms'], ['one.png']]);
});

test('a pack that is given up while its maps are being added waits for them, also after a second click', async (t) => {
  const env = await library(t, {}), reading = await env.open({ 'a.zip': zip({ 'ctf_a.pms': mapOf(2, { scenery: ['one.png'] }), 'ctf_b.pms': mapOf(3, { scenery: ['one.png'] }), 'one.png': await picture(3) }) });
  const first = env.add(reading), second = assert.rejects(env.add(reading), (err: { status: number }) => err.status === 409);
  await second;
  await env.ask('new-maps/' + reading.id, undefined, 'DELETE');
  const { added, failed } = await first;
  assert.deepEqual([added.length, failed], [2, []]);
});

test('what he said of an added map waits for it when it is taken back, and goes to no other map of that name', async (t) => {
  const env = await library(t, { ctf_x: mapOf(1) }, { 'scenery-gfx/rock.png': await picture(3) });
  await env.remove('ctf_x');
  const reading = await env.open({ 'a.zip': zip({ 'ctf_x.pms': mapOf(7) }) }), first = await env.add(reading);
  env.judge('ctf_x', 1, 4.5);
  env.userData.update('ctf_x', { favorite: true });
  await env.ask('undo', first.undo);
  const again = await env.add(await env.ask<NewMapsReading>('new-maps/' + reading.id));
  assert.deepEqual([env.labels().get('ctf_x')?.rating, env.userData.get('ctf_x')?.favorite], [4.5, true]);
  await env.ask('undo', again.undo);
  // Another map of that name in between
  const other = await env.add(await env.open({ 'b.zip': zip({ 'ctf_x.pms': mapOf(8) }) }));
  assert.deepEqual([env.labels().get('ctf_x'), env.userData.get('ctf_x')], [undefined, undefined]);
  await env.ask('undo', other.undo);
  const third = await env.add(await env.open({ 'a.zip': zip({ 'ctf_x.pms': mapOf(7) }) }));
  assert.deepEqual([env.labels().get('ctf_x')?.rating, env.userData.get('ctf_x')?.favorite], [4.5, true]);
  await env.ask('undo', third.undo);
  const { maps } = await env.ask<{ maps: Array<{ file: string }> }>('removed');
  await env.ask('restore', { files: maps.map(({ file }) => file) });
  assert.deepEqual([env.labels().get('ctf_x'), env.userData.get('ctf_x')?.favorite], [undefined, undefined]);
});
