import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import { SoldatMapWorkshop, WorkshopError } from '../src/server/mapFixerOptimizer';
import { repairFaults } from '../src/shared/mapFaults';
import { isBottomless, parsePmsFull, serializePms } from '../src/shared/pmsParser';
import { buildSyntheticPms } from './helpers';
import { openScanner, soldatFolder } from './scratch';
import type { OptimizeMapOptions } from '../src/shared/apiTypes';

const makeTempEnv = (maps: Record<string, Uint8Array>) => soldatFolder('sms-workshop-test-', maps);

const isConflict = (e: unknown) => e instanceof WorkshopError && e.status === 409;

test('unreadable .pms files stay in the index as incompatible entries', async () => {
  const env = makeTempEnv({
    ctf_ok: buildSyntheticPms({ props: 2 }),
    ctf_broken: Buffer.from('definitely not a soldat map'),
  });
  const scanner = openScanner(env.root, [], [], env.cache, env.thumbs);
  const meta = await scanner.scanAsync(true);

  assert.equal(meta.totalMaps, 2, 'a broken file must not disappear from the index');
  assert.equal(meta.incompatibleMapsCount, 1);
  assert.equal(scanner.getScanStatus().failedFiles, 1);
  const broken = scanner.getMapEntry('ctf_broken');
  assert.ok(broken);
  assert.ok(broken.parseWarnings.some((w) => w.includes('Cannot read')));
  assert.equal(scanner.getMapEntry('ctf_ok')?.parseWarnings.length, 0);
});

test('overwrite policy: "own" replaces only an unchanged previous output of the same map, with a backup', async () => {
  const env = makeTempEnv({ ctf_policy: buildSyntheticPms({ props: 3, scenery: ['a.png', 'unused.png'] }) });
  const scanner = openScanner(env.root, [], [], env.cache, env.thumbs);
  await scanner.scanAsync(true);
  const workshop = new SoldatMapWorkshop(
    scanner,
    path.join(env.base, 'exports'),
    env.cache,
    path.join(env.base, 'backups'), path.join(env.base, 'generator')
  );
  const req = {
    mapId: 'ctf_policy',
    removeUnusedScenery: true,
    maxBaseLength: 24,
    destination: 'exports_fixed' as const,
  };

  const first = await workshop.fixMap171(req, true, 'never');
  assert.equal(first.derivedBaseName, 'ctf_policy_f');
  assert.ok(fs.existsSync(first.outputPath));
  assert.equal(first.backupDir, null, 'nothing was overwritten, so no backup folder');

  await assert.rejects(workshop.fixMap171(req, true, 'never'), isConflict);

  const second = await workshop.fixMap171(req, true, 'own');
  assert.ok(second.backupDir, 'replacing a file must back it up first');
  assert.ok(fs.existsSync(path.join(second.backupDir!, path.basename(second.outputPath))));

  // Someone edited the output: it is not an unchanged Studio file anymore and must never be replaced
  fs.appendFileSync(second.outputPath, Buffer.from([0]));
  await assert.rejects(workshop.fixMap171(req, true, 'own'), isConflict);

  // Explicit confirmation still works
  const third = await workshop.fixMap171(req, true, 'always');
  assert.ok(third.backupDir);
});

test('a derived map name never targets the source file itself', async () => {
  // A 28-char name shortened to fit 24 chars with "_f" must not collide with the source written next to it
  const env = makeTempEnv({ ctf_abcdefghijklmnopqrstuvwx: buildSyntheticPms({ props: 1 }) });
  const scanner = openScanner(env.root, [], [], env.cache, env.thumbs);
  await scanner.scanAsync(true);
  const workshop = new SoldatMapWorkshop(
    scanner,
    path.join(env.base, 'exports'),
    env.cache,
    path.join(env.base, 'backups'), path.join(env.base, 'generator')
  );
  const out = await workshop.fixMap171(
    { mapId: 'ctf_abcdefghijklmnopqrstuvwx', removeUnusedScenery: false, maxBaseLength: 24, destination: 'soldat_maps' },
    true,
    'never'
  );
  assert.notEqual(out.derivedBaseName.toLowerCase(), 'ctf_abcdefghijklmnopqrstuvwx');
  assert.ok(out.derivedBaseName.length <= 24);
  assert.ok(fs.existsSync(path.join(env.root, 'maps', 'ctf_abcdefghijklmnopqrstuvwx.pms')), 'source untouched');
});

test('archive (_a): the map gets its own copies of the sceneries it still uses and of its texture', async () => {
  const env = makeTempEnv({
    // prop 0 (back) is baked, prop 1 (middle) and prop 2 (front) stay single props; unused.png is not used at all
    ctf_arch: buildSyntheticPms({ props: 3, scenery: ['tree.bmp', 'rock.bmp', 'ghost.png', 'unused.png'] }),
  });
  const write = (rel: string, bytes: Buffer) => {
    fs.mkdirSync(path.dirname(path.join(env.root, rel)), { recursive: true });
    fs.writeFileSync(path.join(env.root, rel), bytes);
  };
  const rockPng = await sharp({ create: { width: 6, height: 4, channels: 4, background: { r: 90, g: 60, b: 30, alpha: 1 } } })
    .png()
    .toBuffer();
  write('scenery-gfx/tree.png', rockPng);
  write('scenery-gfx/rock.png', rockPng); // the map asks for rock.bmp: the game loads the HD .png override
  write('scenery-gfx/unused.png', rockPng);
  write('textures/default.bmp', Buffer.from('BM fake texture bytes'));
  write('textures/edges/default.png', Buffer.from('fake edge bytes'));

  const scanner = openScanner(env.root, [], [], env.cache, env.thumbs);
  await scanner.scanAsync(true);
  const workshop = new SoldatMapWorkshop(scanner, path.join(env.base, 'exports'), env.cache, path.join(env.base, 'backups'), path.join(env.base, 'generator'));
  const options = {
    mergeBack: true,
    mergeMid: false,
    mergeFront: false,
    supersample: 2 as const,
    maxTilePx: 2048 as const,
    preserveGiantProps: false,
    giantPropThresholdPx: 1600,
    skipIsolatedSingleProps: false,
    removeUnusedScenery: false, // the archive removes unused entries anyway
    preferClassicBmp: false,
    maxBaseLength: 24,
    destination: 'exports_optimized' as const,
    archive: true,
  };

  const plan = await workshop.planSceneryOptimization('ctf_arch', options);
  assert.equal(plan.derivedBaseName, 'ctf_arch_a');
  assert.equal(plan.groups.length, 1);
  const grp = plan.groups[0];
  const sessionId = workshop.startOptimizeSession('ctf_arch', options);
  await workshop.addOptimizeTile(
    sessionId,
    {
      tileFileName: 'ctf_arch_a_b1.png',
      level: 0,
      insertOrderKey: grp.insertOrderKey,
      worldX: grp.worldBounds.left,
      worldY: grp.worldBounds.top,
      scaleX: 0.5,
      scaleY: 0.5,
    },
    rockPng
  );
  const result = await workshop.commitOptimizeSession(sessionId, 'never', true);

  const outDir = path.join(env.base, 'exports', 'archived_maps');
  assert.equal(result.outputMapPath, path.join(outDir, 'maps', 'ctf_arch_a.pms'));
  const out = parsePmsFull(fs.readFileSync(result.outputMapPath));
  assert.deepEqual(
    out.scenery.map((s) => s.filename),
    ['ctf_arch_a_s1.png', 'ghost.png', 'ctf_arch_a_b1.png'],
    'baked and unused sceneries are gone, the kept one is renamed, a missing file keeps its name'
  );
  assert.deepEqual(fs.readdirSync(path.join(outDir, 'scenery-gfx')).sort(), ['ctf_arch_a_b1.png', 'ctf_arch_a_s1.png']);
  assert.deepEqual(fs.readFileSync(path.join(outDir, 'scenery-gfx', 'ctf_arch_a_s1.png')), rockPng, 'byte-for-byte copy');
  assert.equal(out.texture, 'ctf_arch_a.bmp');
  assert.equal(fs.readFileSync(path.join(outDir, 'textures', 'ctf_arch_a.bmp'), 'utf-8'), 'BM fake texture bytes');
  assert.equal(fs.readFileSync(path.join(outDir, 'textures', 'edges', 'ctf_arch_a.png'), 'utf-8'), 'fake edge bytes');
  assert.deepEqual(result.archive, {
    copiedFiles: 1,
    copiedBytes: rockPng.byteLength,
    texture: 'ctf_arch_a.bmp',
    textureEdge: true,
    missing: ['ghost.png'],
  });
  assert.ok(fs.existsSync(path.join(env.root, 'scenery-gfx', 'rock.png')), 'the shared originals stay untouched');
});

test('package-specific repair and archive reject stale previews and foreign images, and roll back a partial write', async t => {
  const env = makeTempEnv({});
  const pack = path.join(env.base,'archive','first');
  const asset = 'fx_p_cloud1.png';
  const image = async (width: number) => sharp({create:{width,height:6,channels:4,background:'#286090'}}).png().toBuffer();
  const put = (root: string, rel: string, bytes: Uint8Array | string) => {
    const file = path.join(root,rel);
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,bytes);
  };
  put(env.root,'scenery-gfx/'+asset,await image(42));
  put(env.root,'readonly.txt','scenery-gfx/'+asset);
  put(env.root,'textures/default.bmp','stock');
  const art = await image(23);
  put(pack,'scenery-gfx/'+asset,art);
  put(pack,'textures/default.bmp','package');
  const source = buildSyntheticPms({props:2,scenery:[asset,'missing.png','unused.png'],propSizes:[{width:0,height:0}]});
  put(pack,'maps/one.pms',source);
  const scanner = openScanner(env.root,[{id:'pack',label:'Pack',path:pack,enabled:true,recursive:true}],[],env.cache,env.thumbs);
  await scanner.scanAsync(true);
  const id = scanner.getAllEntries()[0].id;
  const workshop = new SoldatMapWorkshop(scanner,path.join(env.base,'exports'),env.cache,path.join(env.base,'backups'), path.join(env.base, 'generator'));
  const analysis = await workshop.analyzeMapFor171Fix(id);
  assert.deepEqual(analysis.issues.map(i => [i.expectedWidth,i.expectedHeight]),[[23,6]]);
  const options: OptimizeMapOptions = {mergeBack:true,mergeMid:true,mergeFront:true,supersample:1,maxTilePx:2048,
    preserveGiantProps:false,giantPropThresholdPx:1600,skipIsolatedSingleProps:false,removeUnusedScenery:true,
    preferClassicBmp:false,archive:true,maxBaseLength:24,fixFirst:true,destination:'exports_optimized'};
  const plan = await workshop.planSceneryOptimization(id, options);
  assert.equal(plan.preservedSample.find(p => p.propIndex === 1)?.reason,'missing_image');
  const expected = {derivedBaseName:plan.derivedBaseName,propFixes:plan.appliedPropFixes,sourceCrc32:plan.sourceCrc32,
    sourceGraphicsKey:plan.sourceGraphicsKey,tileCount:0};
  const start = (config=options) => workshop.startOptimizeSession(id,config);
  // Touch only scenery bytes, keeping its dimensions and the map filename unchanged.
  put(pack,'scenery-gfx/'+asset,Buffer.concat([art,Buffer.from('updated')]));
  await assert.rejects(workshop.commitOptimizeSession(start(),'never',true,expected),isConflict);
  put(pack,'scenery-gfx/'+asset,art);
  const fresh = await workshop.planSceneryOptimization(id, options);
  const uploading = start();
  const upload = workshop.addOptimizeTile(uploading,{tileFileName:'layer.png',level:0,insertOrderKey:fresh.groups[0].insertOrderKey,
    worldX:0,worldY:0,scaleX:1,scaleY:1},art);
  await assert.rejects(workshop.commitOptimizeSession(uploading,'never',true),isConflict);
  await upload;
  workshop.cancelOptimizeSession(uploading);

  const copyOptions = {...options,mergeBack:false};
  const copyPlan = await workshop.planSceneryOptimization(id,copyOptions);
  const target = path.join(env.base,'exports','archived_maps');
  const graphic = path.join(target,'scenery-gfx',copyPlan.derivedBaseName+'_s1.png');
  const mapFile = path.join(target,'maps',copyPlan.derivedBaseName+'.pms');
  const commit = () => workshop.commitOptimizeSession(start(copyOptions),'always',true);
  put(target,path.relative(target,graphic),'belongs to a different map');
  await assert.rejects(commit(),isConflict);
  assert.equal(fs.readFileSync(graphic,'utf8'),'belongs to a different map');
  assert.equal(fs.existsSync(mapFile),false);
  fs.unlinkSync(graphic);

  const rename = fs.renameSync;
  const failLast = t.mock.method(fs,'renameSync',(from:fs.PathLike,to:fs.PathLike) => {
    if (to === mapFile) throw Error('simulated failure saving map');
    return rename(from,to);
  });
  try { await assert.rejects(commit(),/simulated failure saving map/); }
  finally { failLast.mock.restore(); }
  assert.ok(!fs.existsSync(graphic) && !fs.existsSync(mapFile));
  for (const dir of ['scenery-gfx','maps','textures']) assert.deepEqual(fs.readdirSync(path.join(target,dir)),[]);
  await commit();
  assert.deepEqual(fs.readFileSync(graphic),art);
  const saved = parsePmsFull(fs.readFileSync(mapFile));
  assert.equal(fs.readFileSync(path.join(target,'textures',saved.texture),'utf8'),'package');
  assert.ok(saved.scenery.some(s => s.filename === 'missing.png'));
  put(pack,'maps/one.pms',Buffer.concat([source,Buffer.from([1])]));
  await assert.rejects(workshop.commitOptimizeSession(start(copyOptions),'always',true,{...expected,sourceGraphicsKey:copyPlan.sourceGraphicsKey}),isConflict);
});

test('a generated graphic name the PMS cannot store is refused before anything is written, with rename advice', async () => {
  const env = makeTempEnv({ 'ctf_東京': buildSyntheticPms({ props: 3, scenery: ['tree.png', 'rock.png'] }) });
  const image = await sharp({ create: { width: 6, height: 4, channels: 4, background: { r: 90, g: 60, b: 30, alpha: 1 } } }).png().toBuffer();
  fs.mkdirSync(path.join(env.root, 'scenery-gfx'), { recursive: true });
  fs.writeFileSync(path.join(env.root, 'scenery-gfx', 'tree.png'), image);
  fs.writeFileSync(path.join(env.root, 'scenery-gfx', 'rock.png'), image);
  const scanner = openScanner(env.root, [], [], env.cache, env.thumbs);
  await scanner.scanAsync(true);
  const id = scanner.getAllEntries()[0].id;
  const workshop = new SoldatMapWorkshop(scanner, path.join(env.base, 'exports'), env.cache, path.join(env.base, 'backups'), path.join(env.base, 'generator'));
  const options: OptimizeMapOptions = { mergeBack: true, mergeMid: false, mergeFront: false, supersample: 1, maxTilePx: 2048,
    preserveGiantProps: false, giantPropThresholdPx: 1600, skipIsolatedSingleProps: false, removeUnusedScenery: false,
    preferClassicBmp: false, maxBaseLength: 24, destination: 'exports_optimized' };
  const refused = (e: unknown) => e instanceof WorkshopError && e.status === 400 && /ctf_東京.*Rename the map/.test(e.message);

  // A baked layer named after the map
  const plan = await workshop.planSceneryOptimization(id, options);
  const session = workshop.startOptimizeSession(id, options);
  await workshop.addOptimizeTile(session, { tileFileName: plan.derivedBaseName + '_b1.png', level: 0,
    insertOrderKey: plan.groups[0].insertOrderKey, worldX: 0, worldY: 0, scaleX: 1, scaleY: 1 }, image);
  await assert.rejects(workshop.commitOptimizeSession(session, 'never', true), refused);

  // The archive's own copies of a scenery and of the texture
  const archive = { ...options, mergeBack: false, archive: true };
  fs.mkdirSync(path.join(env.root, 'textures'), { recursive: true });
  fs.writeFileSync(path.join(env.root, 'textures', 'default.bmp'), 'texture');
  await assert.rejects(workshop.commitOptimizeSession(workshop.startOptimizeSession(id, archive), 'never', true), refused);
  assert.equal(fs.existsSync(path.join(env.base, 'exports')), false, 'nothing was staged or written');
});

/** A game folder with one map of three sceneries, and the merging of its back layer into it */
async function mergingEnv(maps: Record<string, Uint8Array>) {
  const env = makeTempEnv(maps);
  const picture = (background: string) =>
    sharp({ create: { width: 6, height: 4, channels: 4, background } }).png({ compressionLevel: 9, adaptiveFiltering: true }).toBuffer();
  const art = path.join(env.root, 'scenery-gfx');
  fs.mkdirSync(art);
  for (const name of ['tree.png', 'rock.png']) fs.writeFileSync(path.join(art, name), await picture('#5a3c1e'));
  const scanner = openScanner(env.root, [], [], env.cache, env.thumbs);
  await scanner.scanAsync(true);
  const registry = path.join(env.cache, 'generated-outputs.json');
  const open = () => new SoldatMapWorkshop(scanner, path.join(env.base, 'exports'), env.cache, path.join(env.base, 'backups'), path.join(env.base, 'generator'));
  const options: OptimizeMapOptions = { mergeBack: true, mergeMid: false, mergeFront: false, supersample: 1, maxTilePx: 2048,
    preserveGiantProps: false, giantPropThresholdPx: 1600, skipIsolatedSingleProps: false, removeUnusedScenery: true,
    preferClassicBmp: false, maxBaseLength: 24, destination: 'soldat_maps' };
  /** Merges ctf_b with one tile of the given name and colour */
  const merge = async (workshop: SoldatMapWorkshop, tileFileName: string, color: string, policy: 'never' | 'own' | 'always') => {
    const plan = await workshop.planSceneryOptimization('ctf_b', options);
    const session = workshop.startOptimizeSession('ctf_b', options);
    await workshop.addOptimizeTile(session, { tileFileName, level: 0, insertOrderKey: plan.groups[0].insertOrderKey,
      worldX: 0, worldY: 0, scaleX: 1, scaleY: 1 }, await picture(color));
    return workshop.commitOptimizeSession(session, policy, true);
  };
  const tiles = () => fs.readdirSync(art).filter((name) => name.startsWith('ctf_b_o')).sort();
  return { ...env, art, scanner, registry, open, options, merge, tiles };
}

test('merging again after a yes replaces the layers of a map that was changed in the editor or whose record is gone', async () => {
  const env = await mergingEnv({ ctf_b: buildSyntheticPms({ props: 2, scenery: ['tree.png', 'rock.png'] }) });
  const first = env.open();
  const { outputMapPath } = await env.merge(first, 'ctf_b_o_b1.png', '#102030', 'never');
  first['registry'].flush();
  assert.equal((await first.checkOptimizeTarget('ctf_b', env.options)).existingWasGeneratedByStudio, true);

  // An editor save writes other bytes and its own record
  const edited = Buffer.concat([fs.readFileSync(outputMapPath), Buffer.from([0])]);
  fs.writeFileSync(outputMapPath, edited);
  first['registry'].record(outputMapPath, edited, { kind: 'editor', sourceMapId: 'ctf_b' });
  const check = await first.checkOptimizeTarget('ctf_b', env.options);
  assert.deepEqual([check.existingWasGeneratedByStudio, check.existingPngFiles], [false, ['ctf_b_o_b1.png']]);
  await assert.rejects(env.merge(first, 'ctf_b_o_b1.png', '#405060', 'own'), isConflict);
  const layer = fs.readFileSync(path.join(env.art, 'ctf_b_o_b1.png'));
  const again = await env.merge(first, 'ctf_b_o_b1.png', '#405060', 'always');
  assert.notDeepEqual(fs.readFileSync(path.join(env.art, 'ctf_b_o_b1.png')), layer);
  assert.deepEqual(fs.readFileSync(path.join(again.backupDir!, 'ctf_b_o_b1.png')), layer);
  assert.deepEqual(fs.readFileSync(path.join(again.backupDir!, 'ctf_b_o.pms')), edited);

  // Without any record, and with a layer this run does not make again
  first['registry'].flush();
  fs.rmSync(env.registry);
  const cleared = env.open();
  await env.merge(cleared, 'ctf_b_o_b1_1.png', '#708090', 'always');
  assert.deepEqual(env.tiles(), ['ctf_b_o_b1_1.png'], 'the layer nothing uses any more went to the backup');

  // A copy of the merged map under another name keeps its layer
  fs.copyFileSync(outputMapPath, path.join(env.root, 'maps', 'ctf_b_copy.pms'));
  await env.scanner.scanAsync(true);
  await env.merge(cleared, 'ctf_b_o_b1.png', '#708090', 'always');
  assert.deepEqual(env.tiles(), ['ctf_b_o_b1.png', 'ctf_b_o_b1_1.png']);

  // A picture the replaced map does not use stays foreign
  fs.writeFileSync(path.join(env.art, 'ctf_b_o_b2.png'), 'somebody else');
  await assert.rejects(env.merge(cleared, 'ctf_b_o_b2.png', '#405060', 'always'), isConflict);
  assert.equal(fs.readFileSync(path.join(env.art, 'ctf_b_o_b2.png'), 'utf8'), 'somebody else');
});

test('a map is known as merged by the layers it draws, not by its name', async () => {
  const map = (scenery: string[]) => buildSyntheticPms({ props: 1, scenery });
  const env = await mergingEnv({ ctf_b: map(['tree.png']), ctf_b_o: map(['ctf_b_o_b1.png']), ctf_gone_o: map(['s_ctf_gone_o_m2_1_3dt8zndavgb2o.png']),
    climb_a: map(['tree.png']), ctf_c_a: map(['ctf_c_a_s1.png', 'ctf_b_o_b1.png']) });
  const workshop = env.open();
  const merged = async (id: string) => (await workshop.planSceneryOptimization(id, env.options)).mergedFrom;
  assert.deepEqual([await merged('ctf_b_o'), await merged('ctf_gone_o')], [{ original: 'ctf_b' }, { original: null }]);
  assert.deepEqual([await merged('ctf_b'), await merged('climb_a'), await merged('ctf_c_a')], [undefined, undefined, undefined]);
});

test('the scan for wrong sizes leaves out only real repairs and says how many', async () => {
  const broken = buildSyntheticPms({ props: 1, scenery: ['tree.png'], propSizes: [{ width: 64, height: 64 }] });
  const env = await mergingEnv({ ctf_b: broken, ctf_b_f: broken, db_f: broken, ctf_other: broken });
  const workshop = env.open();
  const names = ['ctf_b', 'ctf_b_f', 'db_f', 'ctf_other'];
  const found = await workshop.scanBatchFor171Issues(names);
  assert.deepEqual(found.items.map((i) => i.baseName), ['ctf_b', 'db_f', 'ctf_other']);
  assert.equal(found.skippedResults, 1);
  // A record alone is enough when the original is not in the library
  workshop['registry'].record(path.join(env.root, 'maps', 'db_f.pms'), broken, { kind: '_f', sourceMapId: 'db' });
  assert.equal((await workshop.scanBatchFor171Issues(names)).skippedResults, 2);
  assert.equal((await workshop.scanBatchFor171Issues(['ctf_b_f'])).items.length, 1, 'a map asked for alone is always looked at');
});

test('the scan counts the maps it could not read', async () => {
  const env = await mergingEnv({ ctf_b: buildSyntheticPms({ props: 0, scenery: ['tree.png'] }), ctf_torn: Buffer.from('no map') });
  const { items, unreadable } = await env.open().scanBatchFor171Issues(['ctf_b', 'ctf_torn', 'ctf_gone']);
  assert.deepEqual([items, unreadable], [[], 2]);
});

test('a batch repair stops after five write errors in a row, and when nobody waits for it any more', async () => {
  const broken = buildSyntheticPms({ props: 1, scenery: ['tree.png'], propSizes: [{ width: 64, height: 64 }] });
  const names = Array.from({ length: 12 }, (_, i) => `ctf_m${i}`);
  const env = await mergingEnv(Object.fromEntries(names.map((name) => [name, broken])));
  const workshop = env.open(), blocked = path.join(env.base, 'blocked'), free = path.join(env.base, 'free');
  // A file stands where the folder should be, so nothing can be written there
  fs.writeFileSync(blocked, '');
  const request = { removeUnusedScenery: false, maxBaseLength: 24, destination: 'custom' as const };
  const refused = await workshop.fixBatch(names, { ...request, customOutputFolder: blocked });
  assert.deepEqual([refused.fixedMapIds, refused.failed.length, refused.stoppedEarly, refused.outputDir], [[], 5, true, null]);
  let asked = 0;
  const stopped = await workshop.fixBatch(names, { ...request, customOutputFolder: free }, () => ++asked > 3);
  assert.deepEqual([stopped.fixedMapIds, stopped.stoppedEarly, stopped.outputDir], [names.slice(0, 3), false, free]);
  const rest = await workshop.fixBatch(names, { ...request, customOutputFolder: free });
  assert.deepEqual([rest.fixedMapIds.length, rest.skippedExistingCount, rest.failed], [9, 3, []]);
});

test('a repair of a map with a long name is known by its shortened name', async () => {
  const broken = buildSyntheticPms({ props: 1, scenery: ['tree.png'], propSizes: [{ width: 64, height: 64 }] });
  const env = await mergingEnv({ ctf_cs_container: broken, ctf_cs_contain_f: broken, ctf_cs_containers2: broken, ctf_cs_co_f: broken });
  const found = await env.open().scanBatchFor171Issues(['ctf_cs_container', 'ctf_cs_contain_f', 'ctf_cs_co_f']);
  assert.deepEqual([found.items.map((i) => i.baseName), found.skippedResults], [['ctf_cs_container', 'ctf_cs_co_f'], 1]);
});

test('archiving again after a yes replaces the texture the replaced archive uses under its own name', async () => {
  const env = await mergingEnv({ ctf_b: buildSyntheticPms({ props: 1, scenery: ['tree.png'] }) });
  const texture = path.join(env.root, 'textures', 'default.bmp');
  const options = { ...env.options, mergeBack: false, archive: true };
  const archive = (policy: 'never' | 'always') => {
    const workshop = env.open();
    return workshop.commitOptimizeSession(workshop.startOptimizeSession('ctf_b', options), policy, true);
  };
  fs.mkdirSync(path.dirname(texture));
  fs.writeFileSync(texture, 'grass');
  await env.scanner.scanAsync(true);
  await archive('never');
  fs.writeFileSync(texture, 'sand');
  const { backupDir } = await archive('always');
  const own = 'ctf_b_a.bmp';
  assert.equal(fs.readFileSync(path.join(env.root, 'textures', own), 'utf8'), 'sand');
  assert.equal(fs.readFileSync(path.join(backupDir!, own), 'utf8'), 'grass');
});

test('merging again never changes the picture of another map that draws the earlier layers', async () => {
  const env = await mergingEnv({ ctf_b: buildSyntheticPms({ props: 2, scenery: ['tree.png', 'rock.png'] }) });
  const workshop = env.open();
  const { outputMapPath } = await env.merge(workshop, 'ctf_b_o_b1.png', '#102030', 'never');
  fs.copyFileSync(outputMapPath, path.join(env.root, 'maps', 'ctf_b_o_e.pms'));
  await env.scanner.scanAsync(true);
  const layer = path.join(env.art, 'ctf_b_o_b1.png'), before = fs.readFileSync(layer);
  assert.deepEqual((await workshop.checkOptimizeTarget('ctf_b', env.options)).existingPngFiles, [], 'the window announces no replaced layer');
  for (const [color, policy] of [['#405060', 'own'], ['#405060', 'own'], ['#708090', 'always']] as const) {
    const again = await env.merge(workshop, 'ctf_b_o_b1.png', color, policy);
    assert.deepEqual(again.generatedPngFiles, ['ctf_b_o_b2.png']);
    assert.deepEqual(parsePmsFull(fs.readFileSync(outputMapPath)).scenery.map((s) => s.filename).filter((f) => f.startsWith('ctf_b_o')), ['ctf_b_o_b2.png']);
    assert.deepEqual(fs.readFileSync(layer), before);
    assert.deepEqual(env.tiles(), ['ctf_b_o_b1.png', 'ctf_b_o_b2.png']);
  }
});

test('archiving again never changes the picture of another map that draws the earlier copies', async () => {
  const env = await mergingEnv({ ctf_b: buildSyntheticPms({ props: 2, scenery: ['tree.png', 'rock.png'] }) });
  const textures = path.join(env.root, 'textures'), options = { ...env.options, mergeBack: false, archive: true };
  fs.mkdirSync(path.join(textures, 'edges'), { recursive: true });
  fs.writeFileSync(path.join(textures, 'default.bmp'), 'grass');
  await env.scanner.scanAsync(true);
  const workshop = env.open();
  const archive = (policy: 'never' | 'own') => workshop.commitOptimizeSession(workshop.startOptimizeSession('ctf_b', options), policy, true);
  const { outputMapPath } = await archive('never');
  fs.copyFileSync(outputMapPath, path.join(env.root, 'maps', 'ctf_b_a_e.pms'));
  const drawn = [path.join(textures, 'ctf_b_a.bmp'), path.join(env.art, 'ctf_b_a_s1.png'), path.join(env.art, 'ctf_b_a_s2.png')], before = drawn.map((f) => fs.readFileSync(f));
  // The texture stays the same but gets an edge, which the other map would show as well
  fs.writeFileSync(path.join(textures, 'edges', 'default.bmp'), 'edge');
  fs.writeFileSync(path.join(env.art, 'tree.png'), await sharp({ create: { width: 6, height: 4, channels: 4, background: '#112233' } }).png().toBuffer());
  await env.scanner.scanAsync(true);
  for (let run = 0; run < 2; run++) {
    const { archive: copies } = await archive('own');
    const map = parsePmsFull(fs.readFileSync(outputMapPath));
    assert.deepEqual([copies!.texture, map.texture, map.scenery.map((s) => s.filename)], ['ctf_b_a_2.bmp', 'ctf_b_a_2.bmp', ['ctf_b_a_s3.png', 'ctf_b_a_s2.png']]);
    assert.deepEqual(drawn.map((f) => fs.readFileSync(f)), before);
    assert.deepEqual(fs.readdirSync(path.join(textures, 'edges')).sort(), ['ctf_b_a_2.bmp', 'default.bmp']);
  }
});

test('merging removes unused sceneries also from a map with objects the game does not draw', async () => {
  const map = parsePmsFull(buildSyntheticPms({ props: 5, scenery: ['tree.png', 'rock.png', 'dead.png'] }));
  map.props[2].active = false;
  map.props[4].style = 9;
  const env = await mergingEnv({ ctf_b: serializePms(map) });
  const { outputMapPath } = await env.merge(env.open(), 'ctf_b_o_b1.png', '#ffffff', 'never');
  const merged = parsePmsFull(fs.readFileSync(outputMapPath));
  assert.deepEqual(merged.scenery.map((s) => s.filename), ['rock.png', 'ctf_b_o_b1.png']);
  assert.deepEqual(merged.props.map((p) => [merged.scenery[p.style - 1].filename, p.level]), [['ctf_b_o_b1.png', 0], ['rock.png', 1]]);
});

test('a map saved without its collision grid gets one with every repair, any other keeps its own', async () => {
  const air = buildSyntheticPms({ props: 2, scenery: ['tree.png', 'rock.png'] }), solid = repairFaults(air, ['walls']);
  assert.ok(isBottomless(parsePmsFull(air)));
  for (const [bytes, madeSolid] of [[air, true], [solid, false]] as const) {
    const env = await mergingEnv({ ctf_b: bytes }), workshop = env.open();
    const fixed = await workshop.fixMap171({ mapId: 'ctf_b', maxBaseLength: 24, destination: 'soldat_maps', removeUnusedScenery: false, selectedIssueKeys: [] });
    const merged = await env.merge(workshop, 'ctf_b_o_b1.png', '#102030', 'never');
    assert.deepEqual([fixed.madeSolid, merged.madeSolid], [madeSolid, madeSolid]);
    assert.ok(Buffer.from(solid).equals(fs.readFileSync(fixed.outputPath)), 'nothing but the grid is new');
    assert.deepEqual(parsePmsFull(fs.readFileSync(merged.outputMapPath)).sectorsPolys, parsePmsFull(solid).sectorsPolys);
    assert.ok(Buffer.from(bytes).equals(fs.readFileSync(path.join(env.root, 'maps', 'ctf_b.pms'))));
  }
});
