import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { SoldatMapScanner } from '../src/server/soldatScanner';
import { SoldatAssetResolver } from '../src/server/assetResolver';
import { buildSyntheticPms } from './helpers';
import { openScanner, soldatFolder, tempDir } from './scratch';

const makeTempSoldat = (mapNames: string[]) =>
  soldatFolder('sms-scan-test-', Object.fromEntries(mapNames.map((title) => [title, buildSyntheticPms({ props: 2, title })])));

test('rescans keep working on small collections (no stuck scan promise)', async () => {
  const env = makeTempSoldat(['ctf_a', 'ctf_b']);
  const scanner = openScanner(env.root, [], [], env.cache, env.thumbs);
  const first = await scanner.scanAsync(true);
  assert.equal(first.totalMaps, 2);

  fs.writeFileSync(path.join(env.root, 'maps', 'ctf_c.pms'), buildSyntheticPms({ props: 1 }));
  const second = await scanner.scanAsync(false);
  assert.equal(second.totalMaps, 3, 'a later scan must see files written after the previous scan');
  assert.ok(scanner.getMapEntry('ctf_c'));
});

test('preserved timestamps and file sizes cannot hide PMS changes from the training index',async()=>{
  const {root,cache,thumbs}=makeTempSoldat(['same']);
  const file=path.join(root,'maps','same.pms');
  const time=new Date('2023-02-01');
  fs.utimesSync(file,time,time);
  const scanner = openScanner(root,[],[],cache,thumbs);
  await scanner.scanAsync(true);
  const original=scanner.getMapEntry('same')!;
  await new Promise(resolve=>setTimeout(resolve,35));
  fs.writeFileSync(file, buildSyntheticPms({props:2,title:'next'}));
  fs.utimesSync(file,time,time);
  const restarted=openScanner(root,[],[],cache,thumbs);
  for (const app of [scanner,restarted]) {
    await app.scanAsync(true);
    const updated=app.getMapEntry('same')!;
    assert.equal(updated.fileSize,original.fileSize);
    assert.notEqual(updated.crc32,original.crc32);
    assert.equal(updated.title,'next');
  }
});

test('a map file that still cannot be read keeps its record, so no page loads its list again', async () => {
  const { root, cache, thumbs } = makeTempSoldat(['ctf_a']), file = path.join(root, 'maps', 'broken.pms');
  fs.writeFileSync(file, 'no map');
  const scanner = openScanner(root, [], [], cache, thumbs);
  assert.equal((await scanner.scanAsync(true)).scanStatus.failedFiles, 1);
  const entry = scanner.getMapEntry('broken')!, stamp = scanner.getIndexStamp();
  assert.equal((await scanner.scanAsync(false)).scanStatus.failedFiles, 1);
  assert.equal(scanner.getMapEntry('broken'), entry);
  assert.equal(scanner.getIndexStamp(), stamp);

  fs.writeFileSync(file, 'also no map');
  await scanner.scanAsync(false);
  assert.equal(scanner.getMapEntry('broken')!.fileSize, 11);
  assert.notEqual(scanner.getIndexStamp(), stamp);
  fs.writeFileSync(file, buildSyntheticPms({ title: 'whole' }));
  assert.equal((await scanner.scanAsync(false)).scanStatus.failedFiles, 0);
  assert.equal(scanner.getMapEntry('broken')!.title, 'whole');
});

test('a scan requested while another runs is queued and sees the newly written map', async () => {
  const names = Array.from({ length: 650 }, (_, i) => `map_${i}`); // > CHUNK_SIZE so the scan really yields
  const env = makeTempSoldat(names);
  const scanner = openScanner(env.root, [], [], env.cache, env.thumbs);

  const running = scanner.scanAsync(true);
  // Simulate the workshop writing a derived map while the initial scan is still in progress
  fs.writeFileSync(path.join(env.root, 'maps', 'ctf_new_o.pms'), buildSyntheticPms({ props: 1 }));
  const queued = scanner.scanAsync(true);

  const [a, b] = await Promise.all([running, queued]);
  assert.ok(a.totalMaps >= 650);
  assert.equal(b.totalMaps, 651);
  assert.ok(scanner.getMapEntry('ctf_new_o'), 'queued scan must index the map written during the first scan');
});

test('summaries of deleted maps are pruned from the cache', async () => {
  const env = makeTempSoldat(['ctf_keep', 'ctf_gone']);
  const scanner = openScanner(env.root, [], [], env.cache, env.thumbs);
  await scanner.scanAsync(true);
  fs.rmSync(path.join(env.root, 'maps', 'ctf_gone.pms'));
  const meta = await scanner.scanAsync(true);
  assert.equal(meta.totalMaps, 1);
  assert.equal(scanner.getMapEntry('ctf_gone'), null);
});

test('sidebar selections on different levels add up instead of excluding each other', async () => {
  const env = makeTempSoldat(['ctf_cs_alpha', 'tw_bravo', 'kz_charlie']);
  const scanner = openScanner(env.root, [], [], env.cache, env.thumbs);
  await scanner.scanAsync(true);

  // RSCS group (Ctrl+click) + the tw_ prefix of another group: used to match nothing (AND)
  const ids = scanner.queryMatchingIds({ modeGroupIds: ['rscs'], prefixes: ['tw_'] }).sort();
  assert.deepEqual(ids, ['ctf_cs_alpha', 'tw_bravo']);
  assert.deepEqual(scanner.queryMatchingIds({ prefixes: ['kz_'] }), ['kz_charlie']);
});

test('the list is sorted in both directions, and words found in the name stay in front', async () => {
  const env = soldatFolder('sms-scan-sort-', { a_two: buildSyntheticPms({ props: 2 }), b_three: buildSyntheticPms({ props: 3 }),
    c_one: buildSyntheticPms({ props: 1 }), d: buildSyntheticPms({ props: 4 }) });
  const scanner = openScanner(env.root, [], [], env.cache, env.thumbs);
  await scanner.scanAsync(true);
  const names = (request: Parameters<typeof scanner.queryMaps>[0]) => scanner.queryMaps(request).items.map((item) => item.baseName);
  assert.deepEqual(names({ sortField: 'name', sortDir: 'desc' }), ['d', 'c_one', 'b_three', 'a_two']);
  assert.deepEqual(names({ sortField: 'props' }), ['d', 'b_three', 'a_two', 'c_one']);
  assert.deepEqual(names({ sortField: 'props', sortDir: 'asc' }), ['c_one', 'a_two', 'b_three', 'd']);
});

test('built-in prefix edits update the sidebar, search and startup classification and can be reset', async () => {
  const env = makeTempSoldat(['awp_demo','ka_arena','ctf_cs_alpha','Arena']);
  const rules = [{id:'clan',name:'Clan',prefixes:['zz_'],priority:15,enabled:true,badgeColor:'#334455'}];
  const scanner = openScanner(env.root, [], rules, env.cache, env.thumbs);
  await scanner.scanAsync(true);
  const changes = {awp_:null,ka_:'weapon_arena',ctf_cs_:null,__none__:null};
  const meta = scanner.updateCustomRules(rules,changes);
  assert.deepEqual(meta.builtinPrefixOverrides,changes);
  assert.deepEqual(scanner.queryMatchingIds({modeGroupIds:['rscs']}),[]);
  assert.deepEqual(scanner.queryMatchingIds({modeGroupIds:['weapon_arena']}),['ka_arena']);
  assert.equal(scanner.getMapEntry('ctf_cs_alpha')?.prefix,'ctf_');
  assert.equal(scanner.getMapEntry('awp_demo')?.modeGroupId,'other');
  assert.equal(scanner.getMapEntry('Arena')?.modeGroupId,'other');
  assert.equal(meta.modeGroups.find(g=>g.prefixes.some(p=>p.prefix==='ka_'))?.id,'weapon_arena');
  const restarted = openScanner(env.root, [], rules, env.cache, env.thumbs,changes);
  await restarted.scanAsync(true);
  assert.equal(restarted.getMapEntry('ka_arena')?.modeGroupId,'weapon_arena');
  const reset = restarted.updateCustomRules(rules,{});
  assert.deepEqual(reset.customRules,rules);
  assert.equal(restarted.queryMatchingIds({modeGroupIds:['rscs']}).length,3);
  assert.equal(restarted.getMapEntry('Arena')?.modeGroupId,'dm');
});

test('the program starts before the pictures are looked at, and looks at many of them at a time', async (t) => {
  const env = makeTempSoldat(Array.from({ length: 40 }, (_, i) => 'ctf_' + i)), folder = path.join(env.root, 'scenery-gfx');
  fs.mkdirSync(folder);
  for (let i = 0; i < 100; i++) fs.writeFileSync(path.join(folder, `tree${i}.png`), 'tree');
  // A disk that takes 10 ms for each file nobody has looked at yet
  const seen = new Set<string>(), alone: string[] = [], stat = fs.promises.stat, statSync = fs.statSync;
  t.mock.method(fs.promises, 'stat', async (file: string) => { await new Promise((done) => setTimeout(done, 10)); seen.add(String(file)); return stat(file); });
  t.mock.method(fs, 'statSync', (file: string, ...rest: never[]) => { if (/\.(png|pms)$/.test(String(file)) && !seen.has(String(file))) alone.push(String(file)); return statSync(file, ...rest); });
  const scanner = openScanner(env.root, [], [], env.cache, env.thumbs), start = performance.now();
  let turns = 0;
  const beat = setInterval(() => { turns++; }, 5);
  t.after(() => clearInterval(beat));
  const meta = await scanner.scanAsync(true), took = performance.now() - start;
  assert.deepEqual([meta.totalMaps, alone, seen.size], [40, [], 140]);
  assert.ok(took < 1000, `${took} ms`);
  assert.ok(turns >= 3, 'others get their turn meanwhile');
  await scanner.scanAsync(true);
  assert.equal(seen.size, 140);
  // Whoever needs a picture before the first scan gets it all the same
  assert.equal(openScanner(env.root, [], [], env.cache, env.thumbs).getResolver().findBestRenderFile('scenery-gfx', 'tree7.bmp')?.diskName, 'tree7.png');
});

test('a picture deleted outside the application is replaced by its other variant at once', async () => {
  const env = makeTempSoldat([]);
  const folder = path.join(env.root, 'scenery-gfx'), put = (name: string) => fs.writeFileSync(path.join(folder, name), name);
  fs.mkdirSync(folder);
  for (const name of ['tree.bmp', 'tree.png', 'rock.bmp', 'rock.png']) put(name);
  const resolver = new SoldatAssetResolver(env.root);
  const served = (name: string) => resolver.findExistingRenderFile('scenery-gfx', name)?.diskName;
  assert.equal(served('tree.bmp'), 'tree.png');
  let reloads = 0;
  const reload = resolver.reload.bind(resolver);
  resolver.reload = () => { reloads++; reload(); };
  for (const name of ['tree.png', 'rock.png']) fs.rmSync(path.join(folder, name));
  assert.deepEqual([served('tree.bmp'), served('rock.bmp'), reloads], ['tree.bmp', 'rock.bmp', 1]);
  // Many files that go one after another do not make every request read all folders.
  for (const name of ['tree.bmp', 'rock.bmp']) fs.rmSync(path.join(folder, name));
  assert.deepEqual([served('tree.bmp'), served('rock.bmp'), reloads], [undefined, undefined, 1]);
});

test('thumbnails that fit no map go after a month, but not while a source is away', async () => {
  const env = makeTempSoldat(['ctf_a']);
  const archive = path.join(path.dirname(env.root), 'archive');
  fs.mkdirSync(archive);
  const source = { id: 's', label: 'Archive', path: archive, recursive: true, enabled: false };
  const scanner = openScanner(env.root, [source], [], env.cache, env.thumbs);
  await scanner.scanAsync(true);
  const crc = (scanner.getMapEntry('ctf_a')!.crc32 >>> 0).toString(16);
  const used = scanner.thumbnailKey(crc, 'ctf_a') + '.webp', old = new Date(Date.now() - 40 * 86400_000);
  for (const name of [used, crc + '.webp', 'abc-s0.webp', 'new.webp']) {
    fs.writeFileSync(path.join(env.thumbs, name), 'picture');
    if (name !== 'new.webp') fs.utimesSync(path.join(env.thumbs, name), old, old);
  }
  const left = () => fs.readdirSync(env.thumbs).sort();
  await scanner.scanAsync(true);
  scanner.removeOldThumbnails();
  assert.equal(left().length, 4, 'one source is turned off');
  scanner.updateConfig(env.root, [{ ...source, enabled: true, path: archive + ' unplugged' }]);
  await scanner.scanAsync(true);
  scanner.removeOldThumbnails();
  assert.equal(left().length, 4, 'one source cannot be read');
  scanner.updateConfig(env.root, [{ ...source, enabled: true }]);
  await scanner.scanAsync(true);
  scanner.removeOldThumbnails();
  assert.deepEqual(left(), [used, 'new.webp'].sort());
  assert.equal(scanner.getMapEntry('ctf_a')!.hasThumbnail, true);
});

/** A library with a scanner; `fresh` is what another scanner finds that starts now */
function watched(names: string[]) {
  const env = makeTempSoldat(names), maps = path.join(env.root, 'maps');
  const start = (cache: string) => openScanner(env.root, [], [], cache, env.thumbs);
  const state = (scanner: SoldatMapScanner) => {
    const { index: _index, scanStatus: _status, scanDurationMs: _ms, ...meta } = scanner.getMeta();
    return structuredClone({ meta, maps: scanner.getAllEntries().map((entry) => ({ ...entry })), list: scanner.queryMaps({ sortField: 'size' }).items,
      copies: scanner.getDuplicateEntryGroups().map((group) => group.map((entry) => entry.id)) });
  };
  const fresh = async () => { const other = start(tempDir('sms-scan-cache-')); await other.scanAsync(true); return state(other); };
  return { ...env, maps, scanner: start(env.cache), state, fresh, write: (name: string, props: number) => fs.writeFileSync(path.join(maps, name + '.pms'), buildSyntheticPms({ props, title: 'same' })) };
}

test('taking deleted maps out of the index leaves what a new scan would find, without a scan', async (t) => {
  const { scanner, maps, write, state, fresh } = watched(['ctf_a', 'dm_b', 'ctf_z']);
  for (const [name, props] of [['kz_one', 3], ['kz_two', 3], ['kz_three', 3], ['tw_x', 4], ['tw_y', 4]] as const) write(name, props);
  await scanner.scanAsync(true);
  assert.deepEqual(scanner.getMapEntry('kz_two')!.duplicateMapIds, ['kz_one', 'kz_three']);
  const before = scanner.getIndexStamp(), scans = t.mock.method(scanner, 'scanAsync');
  const remove = async (...names: string[]) => {
    for (const name of names) fs.rmSync(path.join(maps, name + '.pms'));
    return scanner.removeMaps([...names, 'ctf_a', 'unknown']);
  };
  assert.equal((await remove('kz_two', 'dm_b')).totalMaps, 6);
  assert.deepEqual(state(scanner), await fresh());
  await remove('kz_three', 'tw_x');
  assert.deepEqual(state(scanner), await fresh());
  assert.deepEqual([scanner.getMapEntry('kz_one')!.duplicateCount, scanner.getMapEntry('kz_one')!.duplicateMapIds], [1, []]);
  assert.equal(scans.mock.callCount(), 0);
  assert.ok(scanner.getMapEntry('ctf_a'), 'a map whose file is still there stays');
  assert.deepEqual(scanner.removedSince(before), ['kz_two', 'dm_b', 'kz_three', 'tw_x']);
  assert.deepEqual(scanner.removedSince(scanner.getIndexStamp()), []);
  write('tw_x', 4);
  await scanner.scanAsync(false);
  assert.equal(scanner.removedSince(before), undefined, 'more than deletions happened since');
  assert.deepEqual(state(scanner), await fresh());
});

test('maps deleted while a scan is under way are gone when the answer comes', async () => {
  const { scanner, maps } = watched(Array.from({ length: 650 }, (_, i) => `map_${i}`));
  await scanner.scanAsync(true);
  const running = scanner.scanAsync(true);
  fs.rmSync(path.join(maps, 'map_7.pms'));
  assert.equal((await scanner.removeMaps(['map_7'])).totalMaps, 649);
  await running;
  assert.equal(scanner.getMapEntry('map_7'), null);
});

test('a scan keeps the records of unchanged maps, and what it finds is what a new start finds', async () => {
  const { root, scanner, maps, write, state, fresh } = watched(['ctf_a', 'dm_b', 'ctf_z']);
  write('kz_one', 3);
  await scanner.scanAsync(true);
  const entry = scanner.getMapEntry('ctf_a')!, stamp = scanner.getIndexStamp();
  await scanner.scanAsync(false);
  await scanner.scanAsync(true);
  assert.equal(scanner.getMapEntry('ctf_a'), entry, 'nothing was worked out again');
  assert.equal(scanner.getIndexStamp(), stamp, 'and no page has to load its list again');

  fs.renameSync(path.join(maps, 'dm_b.pms'), path.join(maps, 'tw_b.pms'));
  write('ctf_z', 5);
  write('kz_two', 3);
  await scanner.scanAsync(false);
  assert.equal(scanner.getMapEntry('ctf_a'), entry);
  assert.notEqual(scanner.getIndexStamp(), stamp);
  assert.equal(scanner.getMapEntry('kz_one')!.duplicateCount, 2);
  assert.deepEqual(state(scanner), await fresh());

  // A picture that comes, and the rules for prefixes, change records whose files did not
  const used = entry.sceneryAssets.find((asset) => asset.usedCount)!.referencedName;
  assert.equal(entry.sceneryAssets.find((asset) => asset.usedCount)!.status, 'missing');
  fs.mkdirSync(path.join(root, 'scenery-gfx'));
  fs.writeFileSync(path.join(root, 'scenery-gfx', used), 'picture');
  await scanner.scanAsync(true);
  assert.equal(scanner.getMapEntry('ctf_a')!.sceneryAssets.find((asset) => asset.usedCount)!.status, 'custom');
  assert.deepEqual(state(scanner), await fresh());
  scanner.updateCustomRules([{ id: 'mine', name: 'Mine', prefixes: ['ctf_'], priority: 1, enabled: true, badgeColor: '#334455' }]);
  await scanner.scanAsync(false);
  assert.equal(scanner.getMapEntry('ctf_a')!.modeGroupId, 'custom:mine');
});

test('while a scan runs the list of before stays, and before the first scan there is none', async () => {
  const names = Array.from({ length: 650 }, (_, i) => `map_${i}`), { scanner, maps } = watched([...names, 'ctf_twin']);
  fs.copyFileSync(path.join(maps, 'ctf_twin.pms'), path.join(maps, 'ctf_twin_b.pms'));
  const first = scanner.scanAsync(true);
  assert.equal(scanner.isIndexReady(), false);
  scanner.updateCustomRules([]);
  assert.equal(scanner.isIndexReady(), false, 'saving a prefix rule makes no list');
  await first;
  assert.equal(scanner.isIndexReady(), true);

  for (let i = 0; i < 100; i++) fs.rmSync(path.join(maps, `map_${i}.pms`));
  const second = scanner.scanAsync(true), seen = new Set<string>();
  let running = true;
  void second.finally(() => { running = false; });
  while (running) {
    seen.add([scanner.isIndexReady(), scanner.queryMaps({}).totalFiltered, scanner.getMapEntry('ctf_twin')!.duplicateCount].join());
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.deepEqual([...seen].slice(0, 1), ['true,652,2']);
  assert.ok(seen.size <= 2 && [...seen].every((one) => one === 'true,652,2' || one === 'true,552,2'), [...seen].join(' '));
  assert.equal(scanner.queryMaps({}).totalFiltered, 552);
});

test('every series of two maps and more is sent, however many there are',async()=>{
  const map=buildSyntheticPms({props:0}),letters='abcdefghijklmnopqrstuvwxyz',maps:Record<string,Uint8Array>={};
  for(let i=0;i<210;i++)for(const end of ['one','two'])maps[`ctf_${letters[i%26]}${letters[Math.floor(i/26)]}q_${end}`]=map;
  const env=soldatFolder('sms-series-',maps),scanner=openScanner(env.root,[],[],env.cache,env.thumbs);
  const meta=await scanner.scanAsync(true);
  assert.equal(meta.discoveredSubprefixes.length,210);
});
