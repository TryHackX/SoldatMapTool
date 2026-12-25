import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import AdmZip from 'adm-zip';
import express from 'express';
import sharp from 'sharp';
import { SoldatMapWorkshop } from '../src/server/mapFixerOptimizer';
import { GeneratedOutputRegistry } from '../src/server/safeFileWriter';
import { ServerMaps } from '../src/server/serverMaps';
import { serverMapsRouter } from '../src/server/serverMapsRouter';
import { openStore, storeFile } from '../src/server/trainingStore';
import type { ExtraMapSource, OptimizeMapOptions } from '../src/shared/apiTypes';
import { repairFaults } from '../src/shared/mapFaults';
import { isBottomless, parsePmsFull, serializePms, type PmsMapData } from '../src/shared/pmsParser';
import type { ServerMap, ServerMapsAdded, ServerPack } from '../src/shared/serverMaps';
import { buildSyntheticPms } from './helpers';
import { openScanner, soldatFolder } from './scratch';

/** Every file below a folder with its content */
function filesOf(folder: string): Record<string, string> {
  if (!fs.existsSync(folder)) return {};
  return Object.fromEntries(fs.readdirSync(folder, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
    .map(entry => path.join(entry.parentPath, entry.name)).sort().map(file => [path.relative(folder, file).replace(/\\/g, '/'), fs.readFileSync(file, 'base64')]));
}

/** A map as the editor saves it, with its collision grid */
const solidPms = (map: Parameters<typeof buildSyntheticPms>[0]) => repairFaults(buildSyntheticPms(map), ['walls']);
const changed = (bytes: Uint8Array, work: (map: PmsMapData) => void) => { const map = parsePmsFull(bytes); work(map); return serializePms(map); };
const picture = (width: number, height: number) => sharp({ create: { width, height, channels: 4, background: '#407020' } }).png().toBuffer();

/** A game folder with maps and pictures, and /api/server-maps asked over HTTP */
async function open(t: TestContext, maps: Record<string, Uint8Array>, sources: ExtraMapSource[] = []) {
  const { base, root, cache, thumbs } = soldatFolder('sms-server-maps-', maps);
  for (const folder of ['scenery-gfx', 'textures']) fs.mkdirSync(path.join(root, folder));
  fs.writeFileSync(path.join(root, 'textures', 'default.bmp'), 'ground');
  fs.writeFileSync(path.join(root, 'scenery-gfx', 'tree.png'), await picture(32, 16));
  const scanner = openScanner(root, sources, [], cache, thumbs);
  await scanner.scanAsync(true);
  const generatorDir = path.join(base, 'generator'), packs = path.join(base, 'packs');
  const registry = new GeneratedOutputRegistry(path.join(cache, 'generated-outputs.json'));
  const workshop = new SoldatMapWorkshop(scanner, path.join(base, 'exports'), cache, path.join(base, 'backups'), generatorDir, registry);
  const runs = new ServerMaps({ scanner, workshop, packsDir: packs, generatorDir, registry });
  const app = express();
  app.use(express.json());
  app.use('/api/server-maps', serverMapsRouter(runs, { downloadLink: file => '/download/' + path.basename(file), meta: () => scanner.getMeta() }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/server-maps`;
  const ask = async <T>(url: string, body?: unknown, init: RequestInit = {}) => {
    const response = await fetch(address + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}), ...init });
    return { status: response.status, body: await response.json() as T };
  };
  const start = async () => (await ask<{ id: string; folder: string }>('')).body;
  const prepare = async (id: string, ids: Array<string | { id: string; merged?: string; notMerged?: string }>) =>
    (await ask<ServerMap[]>(`/${id}/prepare`, { maps: ids.map(map => typeof map === 'string' ? { id: map } : map) })).body;
  return { base, root, cache, scanner, workshop, runs, packs, generatorDir, registry, ask, start, prepare };
}

test('ticked maps become one pack: repaired copies get a name of their own, good maps stay byte for byte, one that fails stops nobody', async t => {
  const good = solidPms({ props: 2, scenery: ['tree.png'], propSizes: Array(2).fill({ width: 32, height: 16 }), title: 'good' });
  const env = await open(t, {
    ctf_good: good,
    // The picture is 37 x 20, the map says a power of two that has other proportions
    ctf_sizes: solidPms({ props: 1, scenery: ['bush.png'], propSizes: [{ width: 32, height: 16 }], title: 'sizes' }),
    ctf_missing: solidPms({ props: 4, scenery: ['tree.png', 'gone.png', 'rock.png'], propSizes: Array(4).fill({ width: 32, height: 16 }) }),
    ctf_letters: solidPms({ props: 1, scenery: ['TREE.png'], propSizes: [{ width: 32, height: 16 }], title: 'letters' }),
    ctf_full: solidPms({ props: 501, scenery: ['tree.png'], propSizes: Array(501).fill({ width: 32, height: 16 }), title: 'full' }),
    ctf_hidden: changed(solidPms({ props: 501, scenery: ['tree.png'], propSizes: Array(501).fill({ width: 32, height: 16 }) }),
      map => { for (const prop of map.props.slice(0, 40)) { prop.active = false; prop.raw = undefined; } }),
    ctf_broken: good.slice(0, 90),
  });
  fs.writeFileSync(path.join(env.root, 'scenery-gfx', 'bush.png'), await picture(37, 20));
  fs.writeFileSync(path.join(env.root, 'scenery-gfx', 'rock.bmp'), 'a picture under the other ending');
  const before = filesOf(env.root), { id, folder } = await env.start();
  assert.ok(folder.startsWith(env.workshop.serverMapsRoot));
  const lines = new Map((await env.prepare(id, ['ctf_good', 'ctf_sizes', 'ctf_missing', 'ctf_broken', 'ctf_letters', 'ctf_full', 'ctf_hidden', 'ctf_nowhere'])).map(line => [line.id, line]));
  const seen = (map: string) => { const { state, fileName, done, notes } = lines.get(map)!; return [state, fileName, ...done, ...notes]; };

  assert.deepEqual(seen('ctf_good'), ['fine', 'ctf_good.pms']);
  assert.deepEqual(seen('ctf_sizes'), ['repaired', 'ctf_sizes_f.pms', '1 object has the size meant for it again']);
  assert.deepEqual(seen('ctf_missing'), ['repaired', 'ctf_missing_f.pms', '1 missing picture found under another ending: rock.png → rock.bmp',
    '1 missing picture taken out with its objects: gone.png × 1']);
  assert.deepEqual(seen('ctf_letters'), ['fine', 'ctf_letters.pms', '1 file gets the letter case this map uses, for servers on Linux']);
  assert.deepEqual(seen('ctf_full'), ['left-out', undefined, 'The game does not load the map, it has too much of: Sceneries placed 501 > 500. Merging the layers would help.']);
  assert.deepEqual(seen('ctf_hidden').slice(0, 3), ['repaired', 'ctf_hidden_f.pms', '40 switched-off objects taken out, so that the map fits the limits of the game']);
  assert.deepEqual(seen('ctf_broken'), ['left-out', undefined, 'The file is damaged: Truncated PMS file: sector table runs past end of file']);
  assert.deepEqual(seen('ctf_nowhere'), ['left-out', undefined, 'The map is no longer in the library.']);

  const { body: pack } = await env.ask<ServerPack>(`/${id}/pack`, { packName: 'My server' });
  assert.equal(pack.fileName, 'My server.zip');
  const zip = new AdmZip(pack.outputPath), names = zip.getEntries().map(entry => entry.entryName);
  assert.deepEqual(names.filter(name => /^(maps|scenery-gfx)\//.test(name)).sort(), [
    'maps/ctf_good.pms', 'maps/ctf_hidden_f.pms', 'maps/ctf_letters.pms', 'maps/ctf_missing_f.pms', 'maps/ctf_sizes_f.pms',
    'scenery-gfx/TREE.png', 'scenery-gfx/bush.png', 'scenery-gfx/rock.bmp', 'scenery-gfx/tree.png']);
  assert.deepEqual(zip.readFile('maps/ctf_good.pms'), Buffer.from(good));
  const repaired = parsePmsFull(zip.readFile('maps/ctf_missing_f.pms')!), original = parsePmsFull(fs.readFileSync(path.join(env.root, 'maps', 'ctf_missing.pms')));
  assert.deepEqual(repaired.scenery.map(entry => entry.filename), ['tree.png', 'rock.bmp']);
  assert.deepEqual(repaired.props.map(prop => [prop.style, prop.x]), [[1, 0], [2, 80], [1, 120]]);
  assert.deepEqual([repaired.polygons, repaired.spawnpoints, repaired.sectorsPolys], [original.polygons, original.spawnpoints, original.sectorsPolys]);
  assert.deepEqual(parsePmsFull(zip.readFile('maps/ctf_sizes_f.pms')!).props.map(prop => [prop.width, prop.height]), [[37, 20]]);
  assert.match(zip.readAsText(names.find(name => name.startsWith('mapslist'))!), /ctf_missing_f/);

  const report = fs.readFileSync(pack.reportPath, 'utf8');
  assert.match(report, /Repaired \(3\)[\s\S]*ctf_sizes → ctf_sizes_f\.pms[\s\S]*Left out \(3\)[\s\S]*ctf_full[\s\S]*Fine as they were \(2\)/);
  assert.deepEqual(filesOf(env.root), before, 'the game folder is as it was');
  assert.equal(fs.existsSync(storeFile(env.generatorDir)), false, 'nothing was written into the ratings');

  await env.ask(`/${id}`, undefined, { method: 'DELETE' });
  assert.deepEqual(filesOf(env.workshop.serverMapsRoot), {});
  assert.ok(fs.existsSync(pack.outputPath), 'the pack stays');
  assert.equal((await env.ask<{ error: string }>(`/${id}/library`)).status, 404);
});

test('a map saved without its collision grid gets one in the pack, the original stays', async t => {
  const sizes = Array(2).fill({ width: 32, height: 16 });
  const env = await open(t, { ctf_air: buildSyntheticPms({ props: 2, scenery: ['tree.png'], propSizes: sizes }), ctf_solid: solidPms({ props: 2, scenery: ['tree.png'], propSizes: sizes, title: 'solid' }) });
  const before = filesOf(env.root), { id } = await env.start(), [air, solid] = await env.prepare(id, ['ctf_air', 'ctf_solid']);
  assert.deepEqual([air.state, air.fileName, air.done], ['repaired', 'ctf_air_f.pms', ['Nothing was solid: players fell through the whole map. The copy has solid ground.']]);
  assert.deepEqual([solid.state, solid.done], ['fine', []]);
  const { body: pack } = await env.ask<ServerPack>(`/${id}/pack`, { packName: 'Air' });
  const copy = parsePmsFull(new AdmZip(pack.outputPath).readFile('maps/ctf_air_f.pms')!);
  assert.equal(isBottomless(copy), false);
  assert.ok(copy.sectorsPolys!.some(cell => cell.includes(1)));
  assert.deepEqual(filesOf(env.root), before);
});

test('the repaired maps go into the library by an extra step: beside the original, with its category, and never over another file', async t => {
  const missing = (title: string) => solidPms({ props: 2, scenery: ['tree.png', 'gone.png'], propSizes: Array(2).fill({ width: 32, height: 16 }), title });
  const env = await open(t, { ctf_a: missing('a'), ctf_b: missing('b'), ctf_b_f: solidPms({ title: 'another map' }), ctf_c: missing('c'),
    ctf_fine: solidPms({ props: 1, scenery: ['tree.png'], propSizes: [{ width: 32, height: 16 }] }) });
  const { crc32, fileSize } = env.scanner.getMapEntry('ctf_a')!, db = openStore(env.generatorDir);
  db.prepare('INSERT INTO training_source(id,crc32,fileSize,categoryId,rating) VALUES(?,?,?,?,?)').run('ctf_a', crc32, fileSize, 1, 5);
  db.close();
  const { id } = await env.start();
  const lines = await env.prepare(id, ['ctf_a', 'ctf_b', 'ctf_c', 'ctf_fine']);
  assert.deepEqual(lines.map(line => line.fileName), ['ctf_a_f.pms', 'ctf_b_2_f.pms', 'ctf_c_f.pms', 'ctf_fine.pms']);
  await env.ask(`/${id}/pack`, { packName: 'Pack' });
  const other = path.join(env.root, 'maps', 'ctf_c_f.pms');
  fs.writeFileSync(other, 'made meanwhile');
  const { body } = await env.ask<ServerMapsAdded>(`/${id}/library`);
  assert.deepEqual([body.added, body.failed.map(({ name }) => name)], [['ctf_a_f.pms', 'ctf_b_2_f.pms'], ['ctf_c_f.pms']]);
  assert.equal(fs.readFileSync(other, 'utf8'), 'made meanwhile');
  assert.ok(env.scanner.getMapEntry('ctf_a_f') && env.scanner.getMapEntry('ctf_b_2_f'));
  const store = openStore(env.generatorDir);
  assert.deepEqual(store.prepare('SELECT id,categoryId,rating FROM training_source ORDER BY id').all().map(row => ({ ...row })),
    [{ id: 'ctf_a', categoryId: 1, rating: 5 }, { id: 'ctf_a_f', categoryId: 1, rating: null }]);
  store.close();
  // The next run knows its own repair again instead of making a third version
  const next = await env.start();
  assert.deepEqual((await env.prepare(next.id, ['ctf_a'])).map(line => line.fileName), ['ctf_a_f.pms']);
  assert.deepEqual((await env.ask<ServerMapsAdded>(`/${next.id}/library`)).body.failed, []);
});

const MERGE: OptimizeMapOptions = { mergeBack: true, mergeMid: true, mergeFront: true, supersample: 1, maxTilePx: 2048, preserveGiantProps: true, giantPropThresholdPx: 1600,
  skipIsolatedSingleProps: false, removeUnusedScenery: true, preferClassicBmp: false, maxBaseLength: 24, destination: 'custom', fixFirst: true };

test('merged layers go into the pack under names no other map uses, and nothing is noted about them before they are in the library', async t => {
  const env = await open(t, {
    ctf_m: solidPms({ props: 6, scenery: ['tree.png'], propSizes: Array(6).fill({ width: 32, height: 16 }), title: 'm' }),
    ctf_m_o: solidPms({ props: 1, scenery: ['ctf_m_o_b1.png'] }),
  });
  fs.writeFileSync(path.join(env.root, 'scenery-gfx', 'ctf_m_o_b1.png'), 'the layer of the map that is there');
  const { crc32, fileSize } = env.scanner.getMapEntry('ctf_m')!, db = openStore(env.generatorDir);
  db.prepare("INSERT INTO training_source(id,crc32,fileSize,categoryId) VALUES('ctf_m',?,?,(SELECT id FROM training_category WHERE mode='exclude'))").run(crc32, fileSize);
  db.close();
  const kept = fs.readFileSync(storeFile(env.generatorDir)), before = filesOf(env.root);
  const { id, folder } = await env.start(), options = { ...MERGE, customOutputFolder: path.join(folder, 'merged', '0') };
  const plan = await env.workshop.planSceneryOptimization('ctf_m', options), session = env.workshop.startOptimizeSession('ctf_m', options);
  for (const { level, insertOrderKey, groupId } of plan.groups) {
    await env.workshop.addOptimizeTile(session, { tileFileName: `${plan.derivedBaseName}_${groupId}.png`, level, insertOrderKey, worldX: 0, worldY: 0, scaleX: 1, scaleY: 1 }, await picture(20 + level, 10));
  }
  await env.workshop.commitOptimizeSession(session, 'never', true);
  assert.deepEqual(fs.readFileSync(storeFile(env.generatorDir)), kept);
  assert.equal(env.registry.getRecord(path.join(folder, 'merged', '0', 'maps', 'ctf_m_o.pms')), null);

  const [line] = await env.prepare(id, [{ id: 'ctf_m', merged: '0' }]);
  assert.deepEqual([line.state, line.fileName, line.done], ['repaired', 'ctf_m_2_o.pms', ['Layers merged: 6 objects became 3']]);
  const { body: pack } = await env.ask<ServerPack>(`/${id}/pack`, { packName: 'Merged' });
  const zip = new AdmZip(pack.outputPath), layers = ['ctf_m_2_o_b1.png', 'ctf_m_2_o_f1.png', 'ctf_m_2_o_m1.png'];
  assert.deepEqual(parsePmsFull(zip.readFile('maps/ctf_m_2_o.pms')!).scenery.map(entry => entry.filename).sort(), layers);
  assert.deepEqual(zip.getEntries().map(entry => entry.entryName).filter(name => name.startsWith('scenery-gfx/')).sort(), layers.map(name => 'scenery-gfx/' + name));
  assert.deepEqual(filesOf(env.root), before);

  assert.deepEqual((await env.ask<ServerMapsAdded>(`/${id}/library`)).body.failed, []);
  for (const name of layers) assert.ok(fs.existsSync(path.join(env.root, 'scenery-gfx', name)), name);
  assert.equal(env.scanner.getMapEntry('ctf_m_2_o')!.missingAssetsCount, 0);
  assert.equal(fs.readFileSync(path.join(env.root, 'scenery-gfx', 'ctf_m_o_b1.png'), 'utf8'), 'the layer of the map that is there');
  // What comes from an excluded map stays excluded
  const store = openStore(env.generatorDir);
  assert.equal(store.prepare("SELECT COUNT(*) n FROM training_source WHERE id='ctf_m_2_o' AND categoryId=(SELECT id FROM training_category WHERE mode='exclude')").get()!.n, 1);
  store.close();
  // The same merging once more gives the map that is there and no third version
  const again = await env.start(), merged = path.join(again.folder, 'merged', '0');
  fs.cpSync(path.join(folder, 'merged', '0'), merged, { recursive: true });
  assert.equal((await env.prepare(again.id, [{ id: 'ctf_m', merged: '0' }]))[0].fileName, 'ctf_m_2_o.pms');
  // Merging that failed does not cost the map
  const next = await env.start();
  const [plain] = await env.prepare(next.id, [{ id: 'ctf_m', notMerged: 'the graphics card went away' }]);
  assert.deepEqual([plain.state, plain.notes], ['fine', ['The layers were not merged: the graphics card went away']]);
});

test('two maps with one name both get into the pack, the same map twice only once', async t => {
  const bytes = (title: string) => solidPms({ props: 1, scenery: ['tree.png'], propSizes: [{ width: 32, height: 16 }], title });
  const { base } = soldatFolder('sms-server-sources-'), folder = (name: string, title: string) => {
    fs.mkdirSync(path.join(base, name, 'maps'), { recursive: true });
    fs.writeFileSync(path.join(base, name, 'maps', 'ctf_x.pms'), bytes(title));
    return { id: name, label: name, path: path.join(base, name, 'maps'), enabled: true, recursive: true };
  };
  const env = await open(t, { ctf_x: bytes('one') }, [folder('same', 'one'), folder('other', 'two')]);
  const { id } = await env.start();
  const lines = await env.prepare(id, ['ctf_x', 'same:ctf_x', 'other:ctf_x']);
  assert.deepEqual(lines.map(line => [line.state, line.fileName, line.notes[0]]), [
    ['fine', 'ctf_x.pms', undefined], ['left-out', undefined, 'The same map is in the pack already.'],
    ['fine', 'ctf_x_2.pms', 'Another map in the pack has the same name, so this one gets a number.']]);
  const { body: pack } = await env.ask<ServerPack>(`/${id}/pack`, { packName: 'Names' });
  assert.deepEqual(new AdmZip(pack.outputPath).readFile('maps/ctf_x_2.pms'), Buffer.from(bytes('two')));
});

test('pictures taken out while a map folder cannot be read come with a warning', async t => {
  const away = path.join(soldatFolder('sms-server-away-').base, 'unplugged', 'maps');
  const env = await open(t, { ctf_a: solidPms({ props: 2, scenery: ['tree.png', 'gone.png'], propSizes: Array(2).fill({ width: 32, height: 16 }) }) },
    [{ id: 'usb', label: 'usb', path: away, enabled: true, recursive: true }]);
  const [line] = await env.prepare((await env.start()).id, ['ctf_a']);
  assert.equal(line.state, 'repaired');
  assert.deepEqual(line.notes, [`These map folders cannot be read now: ${away}. If the missing pictures lie there, connect the drive and make the pack again.`]);
});

test('a run that is cancelled leaves nothing behind, neither while the pack is written nor after the program was closed', async t => {
  const env = await open(t, { ctf_a: solidPms({ props: 1, scenery: ['tree.png'], propSizes: [{ width: 32, height: 16 }] }) });
  // A picture that takes a while to pack
  const noise = Buffer.alloc(60_000_000, 0).map((_, i) => (i * 2654435761) >>> 13);
  fs.writeFileSync(path.join(env.root, 'scenery-gfx', 'tree.png'), noise);
  const { id } = await env.start();
  await env.prepare(id, ['ctf_a']);
  assert.match(env.runs.atWork()!, /pack of maps for a server/);
  const stop = new AbortController(), packing = env.ask(`/${id}/pack`, { packName: 'Stopped' }, { signal: stop.signal });
  while (!Object.keys(filesOf(env.packs)).length) await new Promise(resolve => setTimeout(resolve, 5));
  const now = Date.now;
  Date.now = () => now() + 3600_000;
  try { assert.match(env.runs.atWork()!, /pack of maps/, 'a pack that is written for an hour is still work'); } finally { Date.now = now; }
  stop.abort();
  await assert.rejects(packing);
  await env.ask(`/${id}`, undefined, { method: 'DELETE' });
  assert.deepEqual([filesOf(env.packs), filesOf(env.workshop.serverMapsRoot), env.runs.atWork()], [{}, {}, undefined]);

  const left = await env.start();
  await env.prepare(left.id, ['ctf_a']);
  env.runs.removeLeftovers();
  assert.equal(fs.existsSync(env.workshop.serverMapsRoot), false);
});
