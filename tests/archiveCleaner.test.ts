import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { crc32 } from 'node:zlib';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import AdmZip from 'adm-zip';
import { analyzeCleanArchive, exportCleanArchive, nameLatestMapVariants, shortenArchiveMapNames, type ArchiveCleanMap } from '../src/server/archiveCleaner';

import {writeArchiveGameZip} from '../src/server/archiveGameZip';
import {createWriteStream} from 'node:fs';
import {readMissingArtworkText} from '../src/server/missingArtwork';
import { sample } from './fixtures/maps';
import { mapContentKey } from '../src/server/leftOutMaps';
import { compileMapSectors } from '../src/shared/pmsCompiler';
import { isBottomless, parsePmsFull, parsePmsSummary, patchPmsSectorLists, serializePms } from '../src/shared/pmsParser';
import { AssetBindings, inspectArchiveImage, PortableNames } from '../src/server/archiveBindings';
import { skippedInstalledMaps } from '../src/server/archiveInstalledMaps';

async function fixture(t: {
    after: (f: () => Promise<unknown>) => void;
}) {
    const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'soldat-clean-test-'));
    t.after(() => fs.rm(temp, { recursive: true, force: true }));
    const src = path.join(temp, 'src'), work = path.join(temp, 'work'), out = path.join(temp, 'out');
    async function put(name: string, bytes: Uint8Array, stamp = 123456789) {
        const p = path.join(src, name);
        await fs.mkdir(path.dirname(p), { recursive: true });
        await fs.writeFile(p, bytes);
        await fs.utimes(p, stamp, stamp);
    }
    return { src, work, out, put };
}
const image = (r: number) => sharp({ create: { width: 3, height: 2, channels: 4, background: { r, g: 60, b: 80, alpha: 1 } } }).png().toBuffer();
test('legacy export reserves short names and keeps duplicate rows and version filenames consistent',()=>{
    const rows=['ctf_jd_alcoholic','ctf_jd_alcoholi_8d4a614e','ctf_jd_alcoholi_8d4a614e',
        'ctf_jd_alcoholic_v2','ctf_jd_alc_8d4a6'].map(name=>({
        output:name+'.pms',source:name,sha256:'',issues:[],status:'ready' as const,
    }));
    shortenArchiveMapNames(rows);
    const names=rows.map(r=>r.output);
    assert.equal(names[0],'ctf_jd_alcoholic.pms');
    assert.equal(names[1],names[2]);
    assert.equal(names[4],'ctf_jd_alc_8d4a6.pms');
    assert.equal(new Set(names).size,4);
    assert.ok(names.every(n=>n.length<=20));
});
test('same PMS bytes retain distinct package graphics, mixed-case map filenames normalize and aliases deduplicate', async (t) => {
    const { src, work, out, put } = await fixture(t);
    const soil = await image(4), a = await image(7), b = await image(77);
    const bytes = sample(['Unused.BMP', 'Flag.BmP'], [2]);
    for (const [pack, map, sprite, time] of [['older', 'a.PMS', a, 100000], ['newer', 'a.pMs', b, 200000], ['copy', 'alias.PMS', a, 90000]] as const) {
        await put(pack + '/maps/' + map, bytes, time);
        await put(pack + '/scenery-gfx/flag.PNG', sprite, time);
        await put(pack + '/textures/Ground.png', soil, time);
    }
    await put('older/scenery-gfx/alternate.PNG', a);
    await put('extra/scenery-gfx/unused.PNG', await image(33));
    const plan = await analyzeCleanArchive(src, work);
    assert.equal(plan.summary.readyMaps, 2);
    assert.equal(plan.summary.duplicateMaps, 1);
    assert.equal(plan.summary.blockedMaps, 0);
    const newer = plan.maps.find(m => m.source.includes('newer/'))!, older = plan.maps.find(m => m.source.includes('older/'))!, copy = plan.maps.find(m => m.source.includes('copy/'))!;
    assert.equal(newer.output, 'a.pms');
    assert.match(older.output!, /^a_[a-f0-9]{8}\.pms$/);
    assert.equal(copy.output, older.output);
    assert.notEqual(newer.outputSha256, older.outputSha256);
    assert.equal(plan.summary.removedUnusedScenery, 2);
    await exportCleanArchive(plan, out);
    await assert.rejects(exportCleanArchive(plan, out), /already exists/);
    for (const [row, asset] of [[older, a], [newer, b]] as const) {
        const content = await fs.readFile(path.join(out, 'maps', row.output!)), m = parsePmsFull(content);
        assert.equal(content.subarray(-13).toString(), 'PRESERVE-TAIL');
        assert.ok(Buffer.from(m.polygons[0].raw!).equals(Buffer.from(parsePmsFull(bytes).polygons[0].raw!)));
        assert.deepEqual(m.scenery.map(d => d.filename), [m.scenery[0].filename.toLowerCase()]);
        assert.equal(m.props[0].style, 1);
        assert.deepEqual([m.props[0].width, m.props[0].height], [3, 2]);
        assert.deepEqual(await fs.readFile(path.join(out, 'scenery-gfx', m.scenery[0].filename)), asset);
        assert.deepEqual(await fs.readFile(path.join(out, 'textures', m.texture)), soil);
    }
    assert.deepEqual(await fs.readdir(path.join(out, 'review', 'unreferenced', 'scenery-gfx')), ['unused.png']);
});
test('exact case distinguishes sibling entries, foreign ambiguity is never settled by timestamps', () => {
    const b = new AssetBindings();
    for (const [name, hash] of [['Tree.bmp', 'one'], ['TREE.BMP', 'two']]) {
        b.add({ name, sha256: hash, path: 'pack!/' + name, scope: 'pack', kind: 'scenery', size: 32, mtimeMs: 1 });
    }
    assert.equal((b.resolve('scenery', 'Tree.bmp', 'pack') as any).file.sha256, 'one');
    assert.deepEqual(b.resolve('scenery', 'tree.bmp', 'pack'), { error: 'ambiguous' });
    assert.deepEqual(b.resolve('scenery', 'Tree.bmp', 'elsewhere'), { error: 'ambiguous' });
});
test('artwork of the selected folder belongs to its loose subfolders, never to the packs in it', () => {
    const index = new AssetBindings();
    const add = (scope: string, sha256: string) => index.add({ kind: 'scenery', name: 'tree.png', path: scope + '/scenery-gfx/tree.png', scope, sha256, size: 1, mtimeMs: 1 });
    add('', 'root');
    add('backup', 'other');
    const found = (scope: string, localOnly = false) => {
        const match = index.resolve('scenery', 'tree.png', scope, true, localOnly);
        return 'file' in match ? match.file.sha256 : match.error;
    };
    assert.deepEqual(['', 'downloads', 'downloads/new', 'backup'].map(scope => found(scope)), ['root', 'root', 'root', 'other']);
    for (const scope of ['p.zip', 'p.zip!/sub', 'packs/p.part1.rar', 'packs/p.7z!/a/b', '@installed', '@installed/downloads']) {
        assert.equal(found(scope), 'ambiguous', scope);
        assert.equal(found(scope, true), 'missing', scope);
    }
});
test('a game file that cannot be read is left out and named, the analysis goes on', async t => {
    const { src, work, put } = await fixture(t), installed = path.join(path.dirname(src), 'Soldat');
    await put('maps/one.pms', sample([], [], 'none.bmp'));
    await fs.mkdir(path.join(installed, 'maps'), { recursive: true });
    await fs.mkdir(path.join(installed, 'textures'));
    await fs.writeFile(path.join(installed, 'maps', 'good.pms'), sample([], [], 'other.bmp'));
    await fs.writeFile(path.join(installed, 'readonly.txt'), 'textures/huge.bmp');
    for (const huge of ['maps/huge.pms', 'textures/huge.bmp']) {
        await fs.writeFile(path.join(installed, huge), '');
        await fs.truncate(path.join(installed, huge), 128 * 1024 ** 2 + 1);
    }
    const plan = await analyzeCleanArchive(src, work, { includeInstalledMaps: true, includeMissing: true, soldatRoot: installed });
    assert.deepEqual(plan.maps.map(m => m.source).sort(), ['@installed/maps/good.pms', 'maps/one.pms']);
    assert.deepEqual(plan.issues.map(i => i.path).sort(), ['@installed/maps/huge.pms', '@installed/textures/huge.bmp', '@soldat/textures/huge.bmp']);
    assert.deepEqual(skippedInstalledMaps(plan.issues).map(i => i.path), ['@installed/maps/huge.pms']);
});
test('a briefly locked staging folder can publish the same verified export', async t => {
    const { src, work, out, put } = await fixture(t);
    await put('maps/test.pms', sample([], []));
    await put('textures/Ground.png', await image(6));
    const plan = await analyzeCleanArchive(src, work);
    const rename = fs.rename.bind(fs);
    let publishAttempts = 0;
    t.mock.method(fs, 'rename', async (from: string, to: string) => {
        if (to === out && ++publishAttempts === 1) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
        return rename(from, to);
    });
    const result = await exportCleanArchive(plan, out);
    assert.equal(publishAttempts, 2);
    assert.equal(result.maps, 1);
    assert.deepEqual(await fs.readdir(path.join(out, 'maps')), ['test.pms']);
});
test('legacy code pages resolve by byte spelling inside a package and never borrow an unrelated spelling', () => {
    const b = new AssetBindings();
    b.add({ name: 'Me-Stьtze.bmp', sha256: 'one', path: 'de/Me-Stьtze.bmp', scope: 'de', kind: 'scenery', size: 32, mtimeMs: 0 });
    assert.ok('file' in b.resolve('scenery', 'Me-Stütze.bmp', 'de'));
    assert.deepEqual(b.resolve('scenery', 'Me-Stütze.bmp', 'foreign'), { error: 'missing' });
});
test('truncated BMP uses a unique complete matching prefix; different possible suffixes stay blocked', async (t) => {
    const { src, work, put } = await fixture(t);
    const bmp = Buffer.alloc(54 + 3 * 32 * 32);
    bmp.write('BM');
    bmp.writeUInt32LE(bmp.length, 2);
    bmp.writeUInt32LE(54, 10);
    bmp.writeUInt32LE(40, 14);
    bmp.writeUInt32LE(32, 18);
    bmp.writeUInt32LE(32, 22);
    bmp.writeUInt16LE(1, 26);
    bmp.writeUInt16LE(24, 28);
    const different = Buffer.from(bmp);
    different[different.length - 1] = 255;
    await put('main/maps/certain.PMS', sample(['certain.bmp'], [1]));
    await put('main/maps/maybe.PMS', sample(['maybe.bmp'], [1]));
    await put('main/textures/Ground.png', await image(6));
    for (const name of ['certain', 'maybe']) {
        await put('main/scenery-gfx/' + name + '.bmp', bmp.subarray(0, 1500));
        await put('backup/scenery-gfx/' + name + '.bmp', bmp);
    }
    await put('other/scenery-gfx/maybe.bmp', different);
    const plan = await analyzeCleanArchive(src, work);
    const recovered = plan.maps.find(m => m.source.endsWith('certain.PMS'))!, ambiguous = plan.maps.find(m => m.source.endsWith('maybe.PMS'))!;
    assert.equal(recovered.status, 'ready');
    assert.match(recovered.repairs!.join(','), /truncated BMP/);
    assert.equal(ambiguous.status, 'blocked');
});
test('PNG inspection decodes IDAT and archive repair verifies all surviving bytes across renamed copies', async (t) => {
    const { src, work, out, put } = await fixture(t);
    const pixels = Buffer.concat(Array.from({length: 96 * 3}, (_, i) => createHash('sha256').update(String(i)).digest()));
    const png = await sharp(pixels, { raw: { width: 96, height: 32, channels: 3 } }).png().toBuffer();
    const short = png.subarray(0, 5000);
    assert.equal((await sharp(short).metadata()).width, 96);
    assert.equal(await inspectArchiveImage(short, 'a.png'), null);
    assert.equal(await inspectArchiveImage(png.subarray(0, png.length - 12), 'a.png'), null);
    // Corrupt the Deflate bytes but keep chunk structure, length and CRC intact.
    const corrupt = Buffer.from(png), idat = corrupt.indexOf('IDAT');
    corrupt.writeUInt16BE(0xffff, idat + 4);
    const crcOffset = idat + 4 + corrupt.readUInt32BE(idat - 4);
    corrupt.writeUInt32BE(crc32(corrupt.subarray(idat, crcOffset)), crcOffset);
    assert.equal((await sharp(corrupt).metadata()).width, 96);
    assert.equal(await inspectArchiveImage(corrupt, 'a.png'), null);

    await put('level/maps/repair.pMs', sample(['old.png'], [1]));
    await put('level/maps/invalid.pMs', sample(['bad.png'], [1]));
    await put('level/textures/Ground.png', await image(6));
    await put('level/scenery-gfx/old.png', short);
    await put('level/scenery-gfx/bad.png', corrupt);
    await put('other/scenery-gfx/renamed.png', png);
    const plan = await analyzeCleanArchive(src, work);
    const repaired = plan.maps.find(m => m.source.includes('repair.pMs'))!;
    assert.equal(repaired.status, 'ready');
    assert.match(repaired.repairs!.join(','), /truncated PNG.*renamed.png/);
    assert.ok(plan.maps.find(m => m.source.includes('invalid.pMs'))?.issues.includes('scenery/bad.png · invalid-image'));
    await exportCleanArchive(plan, out);
    const map = parsePmsFull(await fs.readFile(path.join(out, 'maps', repaired.output!)));
    assert.deepEqual(await fs.readFile(path.join(out, 'scenery-gfx', map.scenery[0].filename)), png);

    // A second valid variant with the same prefix makes recovery ambiguous.
    const end = png.length - 12, chunk = Buffer.alloc(16);
    chunk.writeUInt32BE(4); chunk.write('tEXt', 4); chunk.set([97,0,98,98], 8);
    chunk.writeUInt32BE(crc32(chunk.subarray(4, 12)), 12);
    await put('other/scenery-gfx/another.png', Buffer.concat([png.subarray(0, end), chunk, png.subarray(end)]));
    assert.equal((await analyzeCleanArchive(src, path.join(work, 'retry'))).summary.blockedMaps, 2);
});
test('JPEG scan data and every GIF frame must decode, even with a misleading filename', async () => {
    const raw = Buffer.alloc(64 * 128 * 3);
    raw.fill(255, 64 * 64 * 3);
    const jpeg = await sharp(raw, {raw:{width:64,height:128,channels:3}}).jpeg().toBuffer();
    assert.deepEqual(await inspectArchiveImage(jpeg, 'old.bmp'), {ext:'.jpg',width:64,height:128});
    assert.equal(await inspectArchiveImage(jpeg.subarray(0, jpeg.length - 5), 'old.bmp'), null);
    const gif = await sharp(raw, {raw:{width:64,height:128,channels:3,pageHeight:64}}).gif().toBuffer();
    assert.equal((await sharp(gif, {animated:true}).metadata()).pages, 2);
    assert.deepEqual(await inspectArchiveImage(gif, 'old.bmp'), {ext:'.gif',width:64,height:64});
    assert.equal(await inspectArchiveImage(gif.subarray(0, gif.length - 5), 'old.bmp'), null);
});
test('maps without their own edge do not acquire unrelated optional edge images', async (t) => {
    const { src, work, put } = await fixture(t);
    await put('map/maps/ctf_edge.PMS', sample([], []));
    await put('map/textures/Ground.png', await image(1));
    await put('foreign/textures/edges/Ground.png', await image(5));
    await put('other/textures/edges/Ground.png', await image(6));
    const plan = await analyzeCleanArchive(src, work);
    assert.equal(plan.summary.readyMaps, 1);
    assert.ok(!plan.assets.some(a => a.referenced && a.folder === 'textures/edges'));
});
test('only proven broken collision grids are rebuilt from the current polygons, preserving every nonsector byte', async (t) => {
    const { src, work, out, put } = await fixture(t);
    const m = parsePmsFull(sample(['flag.png'], [1], 'ground.png'));
    m.props[0].width = 3;
    m.props[0].height = 2;
    const grid = compileMapSectors(m.polygons, { fixedDivision: 141, sectorsNum: 8 });
    Object.assign(m, grid);
    const expected = Buffer.from(serializePms(m));
    // A legal custom grid is retained byte-for-byte even if the default compiler differs.
    m.sectorsPolys = [...grid.sectorsPolys];
    m.sectorsPolys[0] = Uint16Array.from([1, 1]);
    const custom = Buffer.from(serializePms(m));
    m.sectorsPolys[1] = Uint16Array.from([0, m.polygons.length + 1, 65535]);
    const broken = Buffer.from(serializePms(m));
    assert.notDeepEqual(custom, expected);
    await put('p/maps/good.pms', custom);
    await put('p/maps/broken.pms', broken);
    await put('p/scenery-gfx/flag.png', await image(11));
    await put('p/textures/ground.png', await image(23));
    const plan = await analyzeCleanArchive(src, work);
    assert.equal(plan.summary.readyMaps, 2);
    const repaired = plan.maps.find(row => row.source.endsWith('/broken.pms'))!;
    const unchanged = plan.maps.find(row => row.source.endsWith('/good.pms'))!;
    assert.equal(repaired.repairedSectorReferences, 3);
    assert.match(repaired.repairs!.join(','), /grid rebuilt/);
    assert.equal(unchanged.outputSha256, unchanged.sha256);
    assert.equal(unchanged.repairedSectorReferences, undefined);
    await exportCleanArchive(plan, out);
    const bytes = await fs.readFile(path.join(out, 'maps', repaired.output!));
    const result = parsePmsFull(bytes);
    assert.equal(result.sectorsDivision, 141);
    assert.equal(result.sectorsNum, 8);
    assert.deepEqual(result.sectorsPolys, grid.sectorsPolys);
    assert.deepEqual(bytes, expected);
    assert.deepEqual(await fs.readFile(path.join(out, 'maps', unchanged.output!)), custom);
    assert.deepEqual(await fs.readFile(path.join(src, 'p/maps/broken.pms')), broken);
});
test('a map saved without its collision grid gets one in the copy, and the report says so', async (t) => {
    const { src, work, out, put } = await fixture(t);
    const solid = sample([], [], 'ground.png'), map = parsePmsFull(solid);
    const hollow = Buffer.from(patchPmsSectorLists(solid, map, map.sectorsPolys!.map(() => new Uint16Array())));
    assert.deepEqual([isBottomless(map), isBottomless(parsePmsFull(hollow))], [false, true]);
    await put('p/maps/solid.pms', solid);
    await put('p/maps/hollow.pms', hollow);
    await put('p/textures/ground.png', await image(23));
    const plan = await analyzeCleanArchive(src, work), row = (name: string) => plan.maps.find(({ source }) => source.endsWith(name))!;
    assert.deepEqual([row('/solid.pms').madeSolid, row('/solid.pms').repairs, row('/solid.pms').outputSha256], [undefined, undefined, row('/solid.pms').sha256]);
    assert.equal(row('/hollow.pms').madeSolid, true);
    assert.match(row('/hollow.pms').repairs!.join(), /The copy has solid ground/);
    await exportCleanArchive(plan, out);
    const written = parsePmsFull(await fs.readFile(path.join(out, 'maps', row('/hollow.pms').output!)));
    assert.equal(isBottomless(written), false);
    assert.deepEqual(written.polygons.map(({ vertices }) => vertices), map.polygons.map(({ vertices }) => vertices));
    assert.deepEqual(await fs.readFile(path.join(out, 'maps', row('/solid.pms').output!)), solid);

    // One he deleted is known without its grid
    const { crc32: _, ...summary } = parsePmsSummary(hollow, { inspectSectorReferences: true });
    const content = mapContentKey(hollow, { ...summary, crc32: 0 }), left = await analyzeCleanArchive(src, work + '-left',
      { leaveOut: { files: new Map(), contents: new Map([[content, 'removed']]), excluded: new Map() } });
    assert.equal(left.maps.find(({ source }) => source.endsWith('/hollow.pms'))!.leftOut, 'removed');
});

test('inactive-by-engine styles can be disabled; ambiguous assets, malformed maps and unknown versions stay in review', async (t) => {
    const { src, work, out, put } = await fixture(t), soil = await image(5);
    await put('one/scenery-gfx/Palm.png', await image(9));
    await put('two/scenery-gfx/palm.png', await image(10));
    await put('other/textures/ground.png', soil);
    await put('other/maps/question.PMS', sample(['PALM.png'], [1]));
    await put('other/maps/invalid.pMs', sample([], [222]));
    const old = sample([], []);
    old.writeInt32LE(7);
    await put('other/maps/old.PMS', old);
    await put('other/maps/broken.PMS', Buffer.from('broken'));
    const plan = await analyzeCleanArchive(src, work);
    assert.equal(plan.summary.blockedMaps, 3);
    assert.equal(plan.summary.readyMaps, 1);
    assert.ok(plan.maps.some(m => m.issues.some(i => i.includes('ambiguous'))));
    const fixed = plan.maps.find(m => m.status === 'ready')!;
    assert.match(fixed.repairs!.join(' '), /already unrenderable/);
    await exportCleanArchive(plan, out);
    assert.equal((await fs.readdir(path.join(out, 'review', 'maps'))).length, 3);
    assert.equal(parsePmsFull(await fs.readFile(path.join(out, 'maps',fixed.output!))).props[0].active,false);
});

test('exact source PMS with a unique direct package recovers missing artwork, including paired texture edges', async t => {
    const {src,work,out,put}=await fixture(t);
    const map=sample(['box.bmp'],[1]), asset=await image(41), soil=await image(67), edge=await image(71);
    await put('incomplete/maps/relabeled.pms',map);
    await put('release/maps/original.PMS',map);
    await put('release/scenery-gfx/box.png',asset);
    await put('release/textures/Ground.png',soil);
    await put('release/textures/edges/Ground.png',edge);
    await put('other/scenery-gfx/box.png',await image(84));
    await put('other/textures/Ground.png',await image(92));
    // The Steam copy of the same PMS uses the player's replacement texture.
    const installed=path.join(path.dirname(src),'Soldat');
    for (const dir of ['maps','scenery-gfx','textures']) await fs.mkdir(path.join(installed,dir),{recursive:true});
    await fs.writeFile(path.join(installed,'maps','local.pms'),map);
    await fs.writeFile(path.join(installed,'textures','Ground.png'),await image(130));
    await fs.writeFile(path.join(installed,'scenery-gfx','box.png'),asset);
    const plan=await analyzeCleanArchive(src,work,{includeInstalledMaps:true,includeMissing:true,soldatRoot:installed});
    const restored=plan.maps.find(m=>m.source.includes('incomplete/'))!;
    const original=plan.maps.find(m=>m.source.includes('release/'))!;
    assert.equal(plan.summary.blockedMaps,0);
    assert.equal(plan.summary.incompleteMaps,0);
    assert.notEqual(plan.maps.find(m=>m.source.startsWith('@installed/'))!.output,original.output);
    assert.equal(restored.output,original.output);
    assert.match(restored.repairs!.join(' '),/matched original PMS SHA-256.*release\/maps\/original.PMS/);
    await exportCleanArchive(plan,out);
    const written=parsePmsFull(await fs.readFile(path.join(out,'maps',restored.output!)));
    assert.deepEqual(await fs.readFile(path.join(out,'scenery-gfx',written.scenery[0].filename)),asset);
    assert.deepEqual(await fs.readFile(path.join(out,'textures','edges',written.texture)),edge);
});

test('two releases carrying byte-identical PMS and disagreeing artwork cannot certify a third copy', async t => {
    const {src,work,put}=await fixture(t);
    const map=sample(['box.bmp'],[1]),soil=await image(1);
    for(const pack of ['a','b','c']){
        await put(pack+'/maps/map.pms',map);
        await put(pack+'/textures/ground.png',soil);
    }
    await put('a/scenery-gfx/box.png',await image(2));
    await put('b/scenery-gfx/box.png',await image(3));
    const plan=await analyzeCleanArchive(src,work);
    assert.equal(plan.summary.readyMaps,2);
    assert.deepEqual(plan.maps.find(m=>m.source.startsWith('c/'))!.issues,['scenery/box.bmp · ambiguous']);
});

test('identical original map or matching scenery metadata cannot overwrite an unreadable local variant',async t=>{
    const {src,work,put}=await fixture(t), map=sample(['box.png'],[1]);
    const parsed=parsePmsFull(map);
    parsed.scenery[0].date=0x30b5a1da;
    parsed.props[0]={...parsed.props[0],raw:undefined,width:3,height:2};
    const bytes=serializePms(parsed);
    for(const pack of ['release','damaged']){
        await put(pack+'/maps/map.pms',bytes);
        await put(pack+'/textures/Ground.png',await image(6));
    }
    await put('release/scenery-gfx/box.png',await image(18));
    await put('damaged/scenery-gfx/box.png',Buffer.from('unrecognised local pixels'));
    const plan=await analyzeCleanArchive(src,work);
    assert.deepEqual(plan.maps.find(m=>m.source.startsWith('damaged/'))!.issues,['scenery/box.png · invalid-image']);
});

test('maps that miss the same picture ask for it under one name, a picture of another date or size gets its own',async t=>{
    const {src,work,put}=await fixture(t);
    function lost(title:string,date:number,width=3) {
        const m=parsePmsFull(sample(['Lost.png'],[1]));
        m.mapName=title;
        m.scenery[0].date=date;
        m.props[0]={...m.props[0],raw:undefined,width,height:2};
        return serializePms(m);
    }
    await put('textures/ground.png',await image(5));
    for (const [name,bytes] of Object.entries({one:lost('One',7),two:lost('Two',7),dated:lost('Dated',8),wide:lost('Wide',7,9),
        unknown:lost('Unknown',0),unknown2:lost('Unknown 2',0)})) await put('maps/'+name+'.pms',bytes);
    const plan=await analyzeCleanArchive(src,work,{includeMissing:true,portableAssetNames:true});
    const asked=(name:string)=>plan.maps.find(m=>m.source==='maps/'+name+'.pms')!.missing![0].expected;
    assert.equal(asked('one'),asked('two'));
    assert.equal(new Set(['one','dated','wide','unknown','unknown2'].map(asked)).size,5);
});

test('a cancellation is heard while the maps are matched',async t=>{
    const {src,work,put}=await fixture(t),controller=new AbortController(),seen:string[]=[];
    await put('textures/ground.png',await image(5));
    for (let i=0;i<800;i++) await put('maps/m'+i+'.pms',Buffer.concat([sample([],[]),Buffer.from([i&255,i>>8])]));
    await assert.rejects(analyzeCleanArchive(src,work,{signal:controller.signal,onProgress:({phase,maps})=>{
        if (phase!=='scan') seen.push(phase+' '+maps);
        if (seen.length===1) setImmediate(()=>controller.abort());
    }}),{name:'AbortError'});
    assert.ok(!seen.includes('resolve 512'),seen.join(', '));
});

test('an export that does not fit on the disk says so before it writes anything',async t=>{
    const {src,work,out,put}=await fixture(t);
    await put('maps/A.pms',sample([],[]));
    await put('textures/ground.png',await image(5));
    const plan=await analyzeCleanArchive(src,work);
    const files=(await fs.readdir(work+'/blobs',{recursive:true,withFileTypes:true})).filter(e=>e.isFile());
    assert.equal(files.length,3); // the map, its texture and the map with the new name of the texture
    t.mock.method(fs,'statfs',async()=>({bavail:1,bsize:100}));
    await assert.rejects(exportCleanArchive(plan,out),/Not enough space on the disk/);
    await assert.rejects(analyzeCleanArchive(src,work+'-2'),/almost full/);
    t.mock.restoreAll();
    t.mock.method(fs,'statfs',async()=>({bavail:1,bsize:plan.summary.exportBytes}));
    await exportCleanArchive(plan,out);
    const written=await Promise.all(['maps/a.pms','textures/'+plan.maps[0].texture!.toLowerCase().replace('bmp','png')].map(async f=>(await fs.stat(path.join(out,f))).size));
    assert.equal(written.reduce((a,b)=>a+b),plan.summary.exportBytes);
    t.mock.restoreAll();
    assert.deepEqual(await fs.readdir(path.dirname(out)).then(names=>names.filter(n=>n.startsWith('.soldat-clean-'))),[]);
});

test('equal texture bytes with different edge graphics keep distinct names so each map gets its own edge', async (t) => {
    const { src, work, out, put } = await fixture(t), soil = await image(0);
    for (const [dir, color] of [['a', 1], ['b', 2]] as const) {
        await put(dir + '/maps/Rock.PMS', sample([], []));
        await put(dir + '/textures/Ground.png', soil);
        await put(dir + '/textures/edges/Ground.png', await image(color));
    }
    const plan = await analyzeCleanArchive(src, work);
    assert.equal(plan.summary.readyMaps, 2);
    await exportCleanArchive(plan, out);
    for (const m of plan.maps) {
        const { texture } = parsePmsFull(await fs.readFile(path.join(out, 'maps', m.output!)));
        assert.deepEqual(await fs.readFile(path.join(out, 'textures', 'edges', texture)), await image(m.source.startsWith('a/') ? 1 : 2));
    }
});
test('portable game assets use fingerprinted names within PMS limits and a different edge changes the texture identity', async t=>{
    const {src,work,out,put}=await fixture(t);
    const tex=await image(2),sc=await image(3);
    for(const [pack,e] of [['green',11],['brown',22]] as const){
        await put(pack+'/maps/a.PmS',sample(['barrel.png'],[1]));
        await put(pack+'/scenery-gfx/barrel.png',sc);
        await put(pack+'/textures/Ground.png',tex);
        await put(pack+'/textures/edges/Ground.png',await image(e));
    }
    const plan=await analyzeCleanArchive(src,work,{portableAssetNames:true});
    assert.equal(plan.portableAssetNames,true);
    assert.equal(plan.summary.readyMaps,2);
    assert.ok(plan.maps.every(m=>m.output!.endsWith('.pms')));
    const texNames=plan.assets.filter(a=>a.referenced&&a.folder==='textures').map(a=>a.name).sort();
    assert.equal(texNames.length,2);assert.equal(new Set(texNames).size,2);
    assert.ok(texNames.every(n=>n.length<=24&&/^s_[a-z0-9_]+_[a-z0-9]{13}\.png$/.test(n)));
    assert.deepEqual(plan.assets.filter(a=>a.referenced&&a.folder==='textures/edges').map(a=>a.name).sort(),texNames);
    assert.equal(plan.assets.filter(a=>a.referenced&&a.folder==='scenery-gfx').length,1);
    await exportCleanArchive(plan,out);
    for(const m of plan.maps){
        const bytes=parsePmsFull(await fs.readFile(path.join(out,'maps',m.output!)));
        assert.ok(texNames.includes(bytes.texture));assert.match(bytes.scenery[0].filename,/^s_barrel_/);
    }
    const allocator=new PortableNames(),h='0123456789abcdef'.repeat(4);
    const a=allocator.allocate('tree.bmp','.bmp',h,24,true);
    const b=allocator.allocate('tree.bmp','.bmp',h.slice(0,16)+'f'.repeat(48),24,true);
    assert.notEqual(a,b);assert.ok(b.length<=24);
});
test('cleaning a clean library again keeps the bytes and the name of every map', async t=>{
    const {src,work,out,put}=await fixture(t);
    // A PNG texture with a BMP edge: the edge is converted, so its bytes no longer give the suffix of the texture.
    const edge=Buffer.alloc(54+3*4*4,90);edge.write('BM');edge.writeUInt32LE(edge.length,2);edge.writeUInt32LE(0,6);edge.writeUInt32LE(54,10);
    edge.fill(0,14,54);edge.writeUInt32LE(40,14);edge.writeUInt32LE(4,18);edge.writeUInt32LE(4,22);edge.writeUInt16LE(1,26);edge.writeUInt16LE(24,28);
    await put('maps/Edged.pms',sample(['Tree.bmp'],[1],'Ground.bmp'));
    await put('maps/Lost.pms',sample(['Tree.bmp','Gone.png'],[1,2],'Ground.bmp'));
    await put('maps/a_very_long_name_of_a_map.pms',sample([],[],'Plain.png'));
    await put('scenery-gfx/Tree.png',await image(5));
    await put('textures/Ground.png',await image(6));
    await put('textures/edges/Ground.bmp',edge);
    await put('textures/Plain.png',await image(6));
    const options={includeMissing:true,portableAssetNames:true};
    await exportCleanArchive(await analyzeCleanArchive(src,work,options),out);
    let installed=out;
    for (const pass of ['second','third']) {
        const before=(await fs.readdir(path.join(installed,'maps'))).sort();
        assert.equal(before.length,3);
        const plan=await analyzeCleanArchive(src,work+pass,{...options,includeInstalledMaps:true,soldatRoot:installed});
        for (const map of plan.maps.filter(m=>m.source.startsWith('@installed/'))) {
            assert.equal(map.outputSha256,map.sha256,pass+' pass changed '+map.source);
            assert.equal(map.output,path.posix.basename(map.source));
        }
        assert.equal(plan.summary.readyMaps,3,'the maps of the archive are the installed ones');
        await exportCleanArchive(plan,out+pass);
        for (const folder of ['maps','scenery-gfx','textures','textures/edges']) {
            const names=async (root:string)=>(await fs.readdir(path.join(root,folder),{withFileTypes:true})).filter(e=>e.isFile()).map(e=>e.name).sort();
            assert.deepEqual(await names(out+pass),await names(installed));
            for (const name of await names(installed))
                assert.deepEqual(await fs.readFile(path.join(out+pass,folder,name)),await fs.readFile(path.join(installed,folder,name)));
        }
        installed=out+pass;
    }
});
test('a clean copy used as a source keeps the names that match the content',async t=>{
    const {src,work,out,put}=await fixture(t);
    await put('maps/Tree.pms',sample(['Tree.bmp'],[1],'Plain.png'));
    await put('scenery-gfx/Tree.png',await image(5));
    await put('textures/Plain.png',await image(6));
    await exportCleanArchive(await analyzeCleanArchive(src,work,{portableAssetNames:true}),out);
    const copy=await analyzeCleanArchive(out,work+'-copy',{portableAssetNames:true});
    assert.equal(copy.maps[0].outputSha256,copy.maps[0].sha256);
    // The same form of name on other content is not trusted: it could belong to another picture.
    const [name]=await fs.readdir(path.join(out,'scenery-gfx'));
    await fs.writeFile(path.join(out,'scenery-gfx',name),await image(99));
    const changed=await analyzeCleanArchive(out,work+'-changed',{portableAssetNames:true});
    assert.notEqual(changed.assets.find(a=>a.folder==='scenery-gfx')!.name,name);
});
test('combined archive keeps valid incomplete maps, available graphics and per-map repair names in the game ZIP',async t=>{
    const {src,work,out,put}=await fixture(t);
    const installed=path.join(path.dirname(src),'Soldat');
    await fs.mkdir(path.join(installed,'maps'),{recursive:true});
    await fs.mkdir(path.join(installed,'textures'),{recursive:true});
    await fs.writeFile(path.join(installed,'maps','Local.PMS'),sample([],[],'live.png'));
    await fs.writeFile(path.join(installed,'textures','LIVE.PNG'),await image(42));
    const source=sample(['orphan.bmp','Lost.PNG','Present.png'],[2,3],'Old.BMP');
    await put('maps/BrokenArt.PMS',source);await put('maps/Twin.pms',source);
    await put('maps/Unreadable.pms',Buffer.alloc(16));
    await put('scenery-gfx/PRESENT.PNG',await image(27));
    await put('textures/edges/Old.png',await image(99));
    const plan=await analyzeCleanArchive(src,work,{includeMissing:true,includeInstalledMaps:true,soldatRoot:installed,portableAssetNames:true});
    assert.equal(plan.summary.readyMaps,2);
    assert.equal(plan.summary.incompleteMaps,1);
    assert.equal(plan.summary.duplicateMaps,1);
    assert.equal(plan.summary.blockedMaps,1);
    await exportCleanArchive(plan,out);
    const result=plan.maps.find(r=>r.status==='ready' && r.missing?.length)!;
    assert.equal(result.sourceMtimeMs,0);
    assert.equal((await fs.stat(path.join(out,'maps',result.output!))).mtimeMs,Date.UTC(1980,0,1));
    const map=parsePmsFull(await fs.readFile(path.join(out,'maps',result.output!)));
    const report='missing/'+result.output!.slice(0,-4)+'.txt';
    const checklist=await fs.readFile(path.join(out,report),'utf8');
    assert.match(checklist,/Scenery:/);assert.match(checklist,/Textures:/);assert.match(checklist,/Edges:/);
    assert.deepEqual(readMissingArtworkText(checklist).map(r=>[r.original,r.expected]),[['Lost.PNG',map.scenery[0].filename],['Old.BMP',map.texture]]);
    assert.equal(map.scenery.length,2);
    assert.equal(map.props[0].style,1);
    assert.deepEqual(await fs.readFile(path.join(out,'scenery-gfx',map.scenery[1].filename)),await image(27));
    assert.deepEqual(await fs.readFile(path.join(out,'textures','edges',path.parse(map.texture).name+'.png')),await image(99));
    const zipfile=path.join(path.dirname(src),'game.zip');
    await writeArchiveGameZip(out,createWriteStream(zipfile));
    const zip=new AdmZip(zipfile);
    assert.equal(zip.readAsText(report),checklist);
    assert.ok(zip.getEntry('maps/'+result.output));
    assert.ok(zip.getEntries().every(e=>!e.entryName.startsWith('review/')&&!e.entryName.startsWith('report/')));
});
test('merged names follow the newest map even when a previous export gave that name to another revision',async t=>{
    const {src,work,put}=await fixture(t);
    const installed=path.join(path.dirname(src),'Soldat'),mapsDir=path.join(installed,'maps');
    await fs.mkdir(mapsDir,{recursive:true});
    const before=sample([],[],'old.png'),after=sample([],[],'new.png');
    await put('RSCS/maps/Race.PMS',before,1_000_000_000);
    await put('textures/old.png',await image(1));await put('textures/new.png',await image(2));
    const previous=await analyzeCleanArchive(src,work+'-prior');
    const active=path.join(mapsDir,'Race.PMS');
    await fs.writeFile(active,after);await fs.utimes(active,1_100_000_000,1_100_000_000);
    const merged=await analyzeCleanArchive(src,work,{soldatRoot:installed,includeInstalledMaps:true,previousMaps:previous.maps});
    assert.equal(merged.maps.find(m=>m.source.startsWith('@installed/'))!.output,'race.pms');
    assert.match(merged.maps.find(m=>m.source.startsWith('RSCS/'))!.output!,/^race_[a-f0-9]+\.pms$/);
});
test('a newer alias cannot give the original map name to an obsolete revision',()=>{
    const records:ArchiveCleanMap[]=[
      ['Local/Other.pms','a',30],['RSCS/Race.pms','a',20],['Old/Race.pms','b',10]
    ].map(([name,hash,time])=>({source:String(name),sha256:String(hash).repeat(64),outputSha256:String(hash).repeat(64),
        status:'ready',issues:[],sourceMtimeMs:Number(time)}));
    nameLatestMapVariants(records);
    assert.equal(records[0].output,'race.pms');
    assert.equal(records[1].output,'race.pms');
    assert.match(records[2].output!,/^race_b+/);
});
test('a clean installed map keeps its name, whatever aliases and newer versions there are',()=>{
    const records:ArchiveCleanMap[]=[
      ['Pack/Alias.pms','a',30],['Pack/Alias.pms','c',5],['@installed/maps/race.pms','a',30],
      ['@installed/maps/Ctf.Two.pms','d',40],['@installed/maps/ctf_two.pms','e',20],['Pack/Race.pms','f',50],
    ].map(([name,hash,time])=>({source:String(name),sha256:String(hash).repeat(64),outputSha256:String(hash).repeat(64),
        status:'ready',issues:[],sourceMtimeMs:Number(time)}));
    nameLatestMapVariants(records);
    assert.equal(records[2].output,'race.pms');
    assert.equal(records[0].output,'race.pms');
    assert.equal(records[4].output,'ctf_two.pms');
    assert.match(records[3].output!,/^ctf_two_d+\.pms$/);
    assert.match(records[5].output!,/^race_f+\.pms$/);
    const long:ArchiveCleanMap[]=['@installed/maps/ctf_a_long_name_here.pms','Pack/ctf_another_long_name.pms'].map((source,i)=>({source,
        sha256:String(i),outputSha256:String(i),output:path.posix.basename(source),status:'ready',issues:[]}));
    shortenArchiveMapNames(long);
    assert.deepEqual(long.map(m=>m.output),['ctf_a_long_name_here.pms','ctf_another_long.pms']);
});
