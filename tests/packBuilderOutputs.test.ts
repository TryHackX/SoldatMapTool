import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { buildPackPreview, executePackBuild, PackExistsError } from '../src/server/packBuilder';
import { SoldatMapWorkshop } from '../src/server/mapFixerOptimizer';
import { WorkshopError } from '../src/server/safeFileWriter';
import type { PackBuildOptions } from '../src/shared/apiTypes';
import { parsePmsFull, serializePms, soldatCrc32 } from '../src/shared/pmsParser';
import { sample } from './fixtures/maps';
import { buildSyntheticPms } from './helpers';
import { openScanner, soldatFolder } from './scratch';

/** A Soldat folder in a temporary directory with the given maps and scenery images, scanned once */
async function library(maps: Record<string, string[]>, images: string[]) {
  const { base, root, cache, thumbs } = soldatFolder('sms-pack-outputs-',
    Object.fromEntries(Object.entries(maps).map(([name, scenery]) => [name, buildSyntheticPms({ props: scenery.length, scenery })])));
  fs.mkdirSync(path.join(root, 'scenery-gfx'));
  for (const image of images) fs.writeFileSync(path.join(root, 'scenery-gfx', image), Buffer.from('image ' + image));
  const scanner = openScanner(root, [], [], cache, thumbs);
  await scanner.scanAsync(true);
  return { base, root, scanner, out: path.join(base, 'exports') };
}

const options = (mapIds: string[], extra: Partial<PackBuildOptions> = {}): PackBuildOptions => ({
  packName: 'Pack', mapIds, outputFormat: 'zip', splitBy: 'none', excludeVanillaAssets: false, excludeUnusedScenery: false,
  includePngOverrides: true, includeEdgeTextures: true, fixLinuxCase: false, generateMapsListTxt: true,
  generateReadmeManifest: true, generateCrcManifest: true, ...extra,
});

/** Every file in the ZIPs a build wrote, named "<zip>/<entry>", and their uncompressed bytes */
function builtEntries(outputPath: string) {
  const zips = fs.statSync(outputPath).isDirectory()
    ? fs.readdirSync(outputPath).map((name) => path.join(outputPath, name))
    : [outputPath];
  const entries = zips.flatMap((zip) => new AdmZip(zip).getEntries().map((e) => ({ name: path.basename(zip) + '/' + e.entryName, size: e.header.size })));
  return { names: entries.map((e) => e.name).sort(), bytes: entries.reduce((n, e) => n + e.size, 0) };
}

test('packs: a map changed on disk after the scan is refused, also when it has no unused scenery', async () => {
  const env = await library({ ctf_edit: ['tree.png'] }, ['tree.png', 'rock.png']);
  // Same length, other scenery: only the checksum tells the files apart
  fs.writeFileSync(path.join(env.root, 'maps', 'ctf_edit.pms'), buildSyntheticPms({ props: 1, scenery: ['rock.png'] }));
  for (const excludeUnusedScenery of [false, true]) {
    await assert.rejects(executePackBuild(options(['ctf_edit'], { excludeUnusedScenery }), env.scanner, env.out),
      /ctf_edit\.pms changed while the pack was being built/);
  }
  await assert.rejects(executePackBuild(options(['ctf_edit'], { outputFormat: 'folder' }), env.scanner, env.out), /changed while the pack was being built/);
  assert.equal(fs.existsSync(path.join(env.out, 'Pack.zip')), false, 'nothing was written');
});

test('packs: maps that left the library or the disk are reported, not dropped silently, and bring no artwork', async () => {
  const env = await library({ ctf_keep: ['tree.png'], ctf_gone: ['rock.png'] }, ['tree.png', 'rock.png']);
  fs.rmSync(path.join(env.root, 'maps', 'ctf_gone.pms'));
  const built = await executePackBuild(options(['ctf_keep', 'ctf_gone', 'ctf_unknown']), env.scanner, env.out);
  assert.ok(built.warnings.some((w) => /no longer in the library.*ctf_unknown/.test(w)), built.warnings.join('\n'));
  assert.ok(built.warnings.some((w) => /no longer on disk.*ctf_gone\.pms/.test(w)), built.warnings.join('\n'));
  const { names } = builtEntries(built.outputPath);
  assert.ok(names.includes('Pack.zip/maps/ctf_keep.pms'));
  assert.ok(!names.some((n) => n.includes('ctf_gone') || n.endsWith('rock.png')), names.join('\n'));
  // Nothing left to pack is an error, not an empty pack
  fs.rmSync(path.join(env.root, 'maps', 'ctf_keep.pms'));
  await assert.rejects(executePackBuild(options(['ctf_keep']), env.scanner, path.join(env.base, 'second')), /no longer on disk/);
});

test('packs: the SMAP preview counts what the .smap holds, without the pack lists', async () => {
  const env = await library({ ctf_one: ['tree.png'], ctf_two: ['tree.png'] }, ['tree.png']);
  const single = options(['ctf_one'], { outputFormat: 'smap' });
  const preview = await buildPackPreview(single, env.scanner);
  assert.ok(!preview.files.some((f) => f.category === 'generated' && !f.archivePath.startsWith('missing/')),
    preview.files.map((f) => f.archivePath).join('\n'));
  const built = builtEntries((await executePackBuild(single, env.scanner, env.out)).outputPath);
  assert.equal(preview.totalFilesCount, built.names.length);
  assert.equal(preview.totalUncompressedBytes, built.bytes);

  // Several maps: one .smap each, listed under its own name
  const both = options(['ctf_one', 'ctf_two'], { outputFormat: 'smap' });
  const preview2 = await buildPackPreview(both, env.scanner);
  const built2 = builtEntries((await executePackBuild(both, env.scanner, env.out)).outputPath);
  assert.deepEqual(preview2.files.map((f) => f.archivePath).sort(), built2.names);
  assert.equal(preview2.totalUncompressedBytes, built2.bytes);
});

test('packs: the split ZIP preview counts a shared graphic once per ZIP, as the build writes it', async () => {
  const env = await library({ ctf_one: ['tree.png'], inf_two: ['tree.png'] }, ['tree.png']);
  const split = options(['ctf_one', 'inf_two'], { splitBy: 'prefix' });
  const preview = await buildPackPreview(split, env.scanner);
  const built = builtEntries((await executePackBuild(split, env.scanner, env.out)).outputPath);
  assert.equal(built.names.filter((n) => n.endsWith('/scenery-gfx/tree.png')).length, 2);
  assert.deepEqual(preview.files.map((f) => f.archivePath).sort(), built.names);
  assert.equal(preview.totalFilesCount, built.names.length);
  assert.equal(preview.totalUncompressedBytes, built.bytes);
  assert.deepEqual(preview.splitGroupsPreview?.map((g) => g.mapCount), [1, 1]);
});

test('packs: a pack never replaces an earlier one of the same name', async () => {
  const env = await library({ ctf_a: [], ctf_b: [] }, []);
  for (const [extra, names] of [
    [{}, ['Pack.zip', 'Pack_2.zip']],
    [{ outputFormat: 'folder' }, ['Pack', 'Pack_2']],
    [{ splitBy: 'prefix' }, ['Pack_by_prefix', 'Pack_by_prefix_2']],
  ] as Array<[Partial<PackBuildOptions>, string[]]>) {
    const out = path.join(env.base, names[0]);
    const built = [await executePackBuild(options(['ctf_a'], extra), env.scanner, out), await executePackBuild(options(['ctf_b'], extra), env.scanner, out)];
    assert.deepEqual(fs.readdirSync(out).sort(), names);
    assert.deepEqual(built.map((b) => path.basename(b.outputPath)), names);
  }
  const maps = ['Pack.zip', 'Pack_2.zip'].map((name) => builtEntries(path.join(env.base, 'Pack.zip', name)).names.find((n) => n.endsWith('.pms')));
  assert.deepEqual(maps, ['Pack.zip/maps/ctf_a.pms', 'Pack_2.zip/maps/ctf_b.pms']);
});

test('packs: a single .smap replaces a file only after the owner agreed to that file', async () => {
  const env = await library({ ctf_a: [] }, []);
  const file = path.join(env.out, 'ctf_a.smap');
  fs.mkdirSync(env.out);
  fs.writeFileSync(file, 'somebody else');
  const build = (replaceFile?: string) => executePackBuild(options(['ctf_a'], { outputFormat: 'smap', replaceFile }), env.scanner, env.out);
  for (const agreed of [undefined, path.join(env.base, 'other', 'ctf_a.smap')]) {
    await assert.rejects(build(agreed), (err) => err instanceof PackExistsError && err.status === 409 && err.file === file);
  }
  assert.equal(fs.readFileSync(file, 'utf8'), 'somebody else');
  assert.equal((await build(file)).outputPath, file);
  assert.ok(builtEntries(file).names.includes('ctf_a.smap/maps/ctf_a.pms'));
  assert.deepEqual(fs.readdirSync(env.out), ['ctf_a.smap']);
});

test('packs: a build that fails on a full disk leaves nothing behind and is not reported as created', async (t) => {
  const env = await library({ ctf_a: ['tree.png'], inf_b: ['tree.png'] }, ['tree.png']);
  const full = () => Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
  const seen: string[] = [];
  const copy = fs.promises.copyFile, stream = fs.createWriteStream;
  t.mock.method(fs.promises, 'copyFile', async (from: string, to: string) => {
    seen.push(...fs.readdirSync(env.out));
    if (to.endsWith('.png')) throw full();
    return copy(from, to);
  });
  let zips = 0;
  t.mock.method(fs, 'createWriteStream', (file: string, opts: object) => {
    const out = stream(file, opts);
    if (++zips === 2) out.once('open', () => out.destroy(full()));
    return out;
  });
  await assert.rejects(executePackBuild(options(['ctf_a', 'inf_b'], { outputFormat: 'folder' }), env.scanner, env.out), /ENOSPC/);
  assert.ok(seen.length && seen.every((name) => /^Pack\.part-/.test(name)), seen.join());
  await assert.rejects(executePackBuild(options(['ctf_a', 'inf_b'], { splitBy: 'prefix' }), env.scanner, env.out), /ENOSPC/);
  assert.deepEqual(fs.readdirSync(env.out), []);
});

test('packs: the README names the map list only when the pack has one, and the preview counts the same bytes', async () => {
  const env = await library({ ctf_a: ['tree.png'] }, ['tree.png']);
  for (const generateMapsListTxt of [true, false]) {
    const wanted = options(['ctf_a'], { generateMapsListTxt });
    const preview = await buildPackPreview(wanted, env.scanner);
    const { outputPath } = await executePackBuild(wanted, env.scanner, path.join(env.base, String(generateMapsListTxt)));
    const readme = new AdmZip(outputPath).readAsText('README_PACK.txt');
    assert.equal(readme.includes('mapslist'), generateMapsListTxt, readme);
    assert.match(readme, /INSTALLATION:/);
    assert.equal(preview.totalUncompressedBytes, builtEntries(outputPath).bytes);
  }
});

test('packs: a file another program holds open is named, and trying again after it is closed works', async (t) => {
  const env = await library({ ctf_a: [] }, []);
  const file = path.join(env.out, 'ctf_a.smap');
  fs.mkdirSync(env.out);
  fs.writeFileSync(file, 'open in the game');
  const build = () => executePackBuild(options(['ctf_a'], { outputFormat: 'smap', replaceFile: file }), env.scanner, env.out);
  const held = t.mock.method(fs, 'renameSync', (from: string, to: string) => {
    throw Object.assign(new Error(`EPERM: operation not permitted, rename '${from}' -> '${to}'`), { code: 'EPERM' });
  });
  await assert.rejects(build(), (err) => err instanceof WorkshopError && err.status === 423 && /ctf_a\.smap/.test(err.message) && !/EPERM/.test(err.message));
  assert.deepEqual(fs.readdirSync(env.out), ['ctf_a.smap']);
  assert.equal(fs.readFileSync(file, 'utf8'), 'open in the game');
  held.mock.restore();
  assert.equal((await build()).outputPath, file);
});

test('packs: a build removes unfinished packs older than a day and nothing else', async (t) => {
  const env = await library({ ctf_a: [] }, []);
  let left = '';
  const failing = t.mock.method(fs, 'renameSync', (from: string) => {
    left = path.basename(from);
    throw new Error('stopped');
  });
  await assert.rejects(executePackBuild(options(['ctf_a']), env.scanner, env.out), /stopped/);
  failing.mock.restore();
  const id = left.slice('Pack.zip'.length);
  const yesterday = new Date(Date.now() - 25 * 3600 * 1000);
  const put = (name: string, old: boolean, folder = false) => {
    const file = path.join(env.out, name);
    if (folder) fs.mkdirSync(file);
    else fs.writeFileSync(file, 'x');
    if (old) fs.utimesSync(file, yesterday, yesterday);
  };
  put('Old.zip' + id, true);
  put('Old_by_mode' + id, true, true);
  put('Running.zip' + id, false);
  put('film.part-20241224', true);
  put('Kept.zip', true);
  await executePackBuild(options(['ctf_a']), env.scanner, env.out);
  assert.deepEqual(fs.readdirSync(env.out).sort(), ['Kept.zip', 'Pack.zip', 'Running.zip' + id, 'film.part-20241224']);
});

test('packs: the preview of many maps lets other requests through and ends when nobody waits for it', async () => {
  const names = Array.from({ length: 600 }, (_, i) => 'ctf_' + i);
  const env = await library(Object.fromEntries(names.map((name) => [name, []])), []);
  for (const extra of [{}, { outputFormat: 'smap' }] as Array<Partial<PackBuildOptions>>) {
    let turns = 0, running = true;
    const other = () => { turns++; if (running) setImmediate(other); };
    setImmediate(other);
    assert.equal((await buildPackPreview(options(names, extra), env.scanner)).mapCount, 600);
    running = false;
    assert.ok(turns >= 2, `${turns} turns`);
    const gone = new AbortController();
    setImmediate(() => gone.abort());
    await assert.rejects(buildPackPreview(options(names, extra), env.scanner, gone.signal), { name: 'AbortError' });
  }
});

test('ZIP, split ZIP, SMAP and folder packs prune the actual map; preview and CRC manifest match exported bytes', async () => {
  const bytes = sample(['dead.png', 'used.png'], [2]);
  const { base, root, cache, thumbs } = soldatFolder('sms-pack-outputs-');
  const put = (name: string, data: Uint8Array | string) => {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), data);
  };
  const map = path.join(root, 'maps', 'ctf_foo.PMS'), originalDate = Date.UTC(2010, 6, 1, 12) / 1000;
  fs.writeFileSync(map, bytes);
  fs.utimesSync(map, originalDate, originalDate);
  for (const picture of ['scenery-gfx/used.png', 'scenery-gfx/dead.png', 'textures/edges/Ground.png']) put(picture, picture);
  put('missing/ctf_foo.txt', 'Scenery:\r\nunused-old.png -> dead.png\r\n\r\nTextures:\r\nold-terrain.bmp -> Ground.BMP\r\n\r\nEdges:\r\n');
  const scanner = openScanner(root, [], [], cache, thumbs);
  await scanner.scanAsync(true);
  for (const mode of ['folder', 'smap', 'zip', 'split'] as const) {
    const request = options(['ctf_foo'], { packName: 'Prune', outputFormat: mode === 'split' ? 'zip' : mode,
      splitBy: mode === 'split' ? 'prefix' : 'none', excludeUnusedScenery: true, fixLinuxCase: true, generateReadmeManifest: false });
    const preview = await buildPackPreview(request, scanner);
    // A split build writes separate ZIPs, so its preview lists each file under the ZIP's name
    const inPack = (f: { archivePath: string }, name: string) => f.archivePath === name || f.archivePath.endsWith('.zip/' + name);
    assert.equal(preview.files.find(f => f.category === 'map')?.sizeBytes, bytes.length - 55);
    assert.ok(preview.files.some(f=>inPack(f,'textures/edges/Ground.png')));
    assert.doesNotMatch(preview.files.find(f=>inPack(f,'missing/ctf_foo.txt'))!.generatedText!,/unused-old/);
    const built = await executePackBuild(request, scanner, path.join(base, 'exports', mode));
    let data: Buffer, manifest: string | undefined;
    if (mode === 'folder') {
      assert.equal((fs.statSync(path.join(built.outputPath,'maps','ctf_foo.pms'))).mtimeMs,originalDate*1000);
      assert.match(fs.readFileSync(path.join(built.outputPath,'missing','ctf_foo.txt'),'utf8'),/Textures:\r\nold-terrain.bmp -> Ground.BMP/);
      data = fs.readFileSync(path.join(built.outputPath, 'maps', 'ctf_foo.pms'));
      manifest = fs.readFileSync(path.join(built.outputPath, 'maps_crc32_Prune.txt'), 'utf8');
    }
    else {
      const p = mode === 'split' ? path.join(built.outputPath, fs.readdirSync(built.outputPath)[0]) : built.outputPath;
      const zip = new AdmZip(p);
      assert.equal(zip.getEntry('maps/ctf_foo.pms')!.header.time.getFullYear(),2010);
      assert.match(zip.readAsText('missing/ctf_foo.txt'),/Textures:\r\nold-terrain.bmp -> Ground.BMP/);
      data = zip.readFile('maps/ctf_foo.pms')!;
      const name = zip.getEntries().find(e => e.entryName.startsWith('maps_crc32_'))?.entryName;
      if (name)
        manifest = zip.readAsText(name);
      assert.equal(zip.getEntry('scenery-gfx/dead.png'), null);
    }
    const parsed = parsePmsFull(data);
    assert.deepEqual(parsed.scenery.map(s => s.filename), ['used.png']);
    assert.equal(parsed.props[0].style, 1);
    assert.equal(data.length, bytes.length - 55);
    if (mode !== 'smap')
      assert.ok(manifest?.includes(';' + soldatCrc32(data).toString(16).toUpperCase().padStart(8, '0') + ';' + data.length + ';'));
  }
  assert.deepEqual(fs.readFileSync(map), bytes);
});

test('packs and the size repair leave out an object that points at no picture, and say so', async () => {
  const { base, root, cache, thumbs } = soldatFolder('sms-pack-lost-');
  const map = parsePmsFull(buildSyntheticPms({ props: 3, scenery: ['tree.png'] }));
  // The second object names the ninth entry of a list of two, the second entry has no object
  map.scenery.push({ index: 2, filename: 'unused.png', date: 0, usedCount: 0 });
  Object.assign(map.props[1], { style: 9, raw: undefined });
  fs.writeFileSync(path.join(root, 'maps', 'ctf_lost.pms'), serializePms(map));
  const scanner = openScanner(root, [], [], cache, thumbs);
  await scanner.scanAsync(true);
  const built = await executePackBuild(options(['ctf_lost'], { excludeUnusedScenery: true }), scanner, path.join(base, 'exports'));
  assert.ok(built.warnings.includes('ctf_lost: 1 object without a picture was left out, the game never drew it'), built.warnings.join('\n'));
  const zip = new AdmZip(built.outputPath), packed = zip.readFile('maps/ctf_lost.pms')!;
  assert.deepEqual(parsePmsFull(packed).props.map(prop => [prop.index, prop.style, prop.x]), [[0, 1, 0], [1, 1, 80]]);
  const crc = soldatCrc32(packed).toString(16).toUpperCase().padStart(8, '0');
  assert.match(zip.readAsText('maps_crc32_Pack.txt'), new RegExp(`ctf_lost;${crc};${packed.length};`), 'the checksum list describes the packed file');

  const workshop = new SoldatMapWorkshop(scanner, path.join(base, 'exports'), cache, path.join(base, 'backups'), path.join(base, 'generator'));
  const fixed = await workshop.fixMap171({ mapId: 'ctf_lost', removeUnusedScenery: true, maxBaseLength: 24, destination: 'exports_fixed' });
  assert.deepEqual([fixed.removedLostPropCount, fixed.removedUnusedSceneryCount], [1, 1]);
  assert.equal(parsePmsFull(fs.readFileSync(fixed.outputPath)).props.length, 2);
});
