import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import AdmZip from 'adm-zip';
import { executePackBuild } from '../src/server/packBuilder';
import { extractZipSafely, ZIP_LIMITS, ZipSafetyError } from '../src/server/zipSafety';
import { buildSyntheticPms } from './helpers';
import { openScanner, tempDir } from './scratch';

function writeZip(build: (zip: AdmZip) => void): string {
  const zip = new AdmZip();
  build(zip);
  const file = path.join(tempDir('sms-zip-'), 'pack.zip');
  zip.writeZip(file);
  return file;
}

test('extracting a pack restores replaced files when a later destination cannot be written', async () => {
  const archive = writeZip(zip => {
    zip.addFile('a.pms', Buffer.from('replacement'));
    zip.addFile('b.pms', Buffer.from('new'));
    zip.addFile('c.pms', Buffer.from('last'));
  });
  const dest = tempDir('sms-restore-');
  fs.writeFileSync(path.join(dest,'a.pms'), 'original');
  fs.mkdirSync(path.join(dest,'c.pms'));
  await assert.rejects(extractZipSafely(archive,dest));
  assert.equal(fs.readFileSync(path.join(dest,'a.pms'),'utf8'),'original');
  assert.deepEqual(fs.readdirSync(dest).sort(), ['a.pms','c.pms']);
});

test('safe extraction writes regular files and skips symbolic links stored in the archive', async () => {
  const archive = writeZip((zip) => {
    zip.addFile('maps/ctf_a.pms', Buffer.from(buildSyntheticPms({ props: 1 })));
    zip.addFile('scenery-gfx/tree.png', Buffer.from('png-bytes'));
    // addFile always stores a regular file; a crafted archive marks the entry as a unix symlink (0o120000)
    const link = zip.addFile('maps/link.pms', Buffer.from('C:/Windows/win.ini'));
    link.attr = (0o120777 << 16) >>> 0;
  });
  const dest = path.join(tempDir('sms-extract-'), 'out');
  const result = await extractZipSafely(archive, dest);
  assert.equal(result.files, 2);
  assert.equal(result.skippedLinks, 1);
  assert.ok(fs.existsSync(path.join(dest, 'maps', 'ctf_a.pms')));
  assert.equal(fs.readFileSync(path.join(dest, 'scenery-gfx', 'tree.png'), 'utf-8'), 'png-bytes');
  assert.equal(fs.existsSync(path.join(dest, 'maps', 'link.pms')), false);
});

test('members with names this system cannot store are left out and reported, the rest is extracted', async () => {
  // No file system here stores a name of 300 letters; the others are only a problem for Windows
  const unusable = ['maps/' + 'x'.repeat(300) + '.pms',
    ...(process.platform === 'win32' ? ['maps/a?b.pms', 'maps/con.pms', 'maps/foo.pms.', 'maps/bar.pms ', 'dir /b.pms'] : [])];
  const archive = writeZip((zip) => {
    for (const name of [...unusable, 'maps/ok.pms', 'maps/ leading.pms']) zip.addFile(name, Buffer.from(name));
  });
  const dest = path.join(tempDir('sms-names-'), 'out');
  const result = await extractZipSafely(archive, dest);
  assert.equal(result.files, 2);
  assert.deepEqual(result.skippedNames.sort(), unusable.sort());
  assert.deepEqual(fs.readdirSync(dest), ['maps']);
  assert.deepEqual(fs.readdirSync(path.join(dest, 'maps')).sort(), [' leading.pms', 'ok.pms']);
});

test('extracting the same archive again keeps the files changed since in the backups', async () => {
  const archive = writeZip((zip) => {
    zip.addFile('maps/a.pms', Buffer.from('from the archive'));
    zip.addFile('maps/b.pms', Buffer.from('unchanged'));
  });
  const root = tempDir('sms-again-'), dest = path.join(root, 'out'), backups = path.join(root, 'backups');
  const first = await extractZipSafely(archive, dest, ZIP_LIMITS, backups);
  assert.deepEqual([first.replaced, first.backupDir], [0, null]);
  assert.deepEqual([(await extractZipSafely(archive, dest, ZIP_LIMITS, backups)).replaced, fs.existsSync(backups)], [0, false]);
  fs.writeFileSync(path.join(dest, 'maps', 'a.pms'), 'corrected by the user');
  const again = await extractZipSafely(archive, dest, ZIP_LIMITS, backups);
  assert.equal(again.replaced, 1);
  assert.equal(fs.readFileSync(path.join(dest, 'maps', 'a.pms'), 'utf8'), 'from the archive');
  assert.equal(fs.readFileSync(path.join(again.backupDir!, 'a.pms'), 'utf8'), 'corrected by the user');
  assert.equal(fs.existsSync(path.join(again.backupDir!, 'b.pms')), false);
  // An extraction that is undone leaves the file in its place and no backup of it.
  fs.rmSync(backups, { recursive: true });
  fs.writeFileSync(path.join(dest, 'maps', 'a.pms'), 'corrected again');
  fs.rmSync(path.join(dest, 'maps', 'b.pms'));
  fs.mkdirSync(path.join(dest, 'maps', 'b.pms'));
  await assert.rejects(extractZipSafely(archive, dest, ZIP_LIMITS, backups));
  assert.equal(fs.readFileSync(path.join(dest, 'maps', 'a.pms'), 'utf8'), 'corrected again');
  assert.deepEqual(fs.readdirSync(backups), []);
});

test('safe extraction refuses zip-slip paths before writing anything', async () => {
  const archive = writeZip((zip) => {
    zip.addFile('maps/ok.pms', Buffer.from('ok'));
    const evil = zip.addFile('maps/evil.txt', Buffer.from('evil'));
    evil.entryName = '../../evil.txt';
  });
  const base = tempDir('sms-slip-');
  const dest = path.join(base, 'a', 'b');
  await assert.rejects(extractZipSafely(archive, dest), ZipSafetyError);
  assert.equal(fs.existsSync(path.join(dest, 'maps', 'ok.pms')), false, 'validation happens before any write');
  assert.equal(fs.existsSync(path.join(base, 'evil.txt')), false);
});

test('safe extraction enforces size limits from the archive headers', async () => {
  const archive = writeZip((zip) => {
    zip.addFile('maps/big.pms', Buffer.alloc(2048, 1));
  });
  const dest = tempDir('sms-size-');
  await assert.rejects(extractZipSafely(archive, dest, { ...ZIP_LIMITS, maxEntryBytes: 1024 }), ZipSafetyError);
  await assert.rejects(extractZipSafely(archive, dest, { ...ZIP_LIMITS, maxTotalBytes: 1024 }), ZipSafetyError);
  assert.equal((await extractZipSafely(archive, dest)).files, 1);
});

test('safe extraction never writes through a link that already exists in the destination', async (t) => {
  const base = tempDir('sms-junction-');
  const outside = path.join(base, 'outside');
  const dest = path.join(base, 'dest');
  fs.mkdirSync(outside);
  fs.mkdirSync(dest);
  try {
    // A junction needs no admin rights on Windows; on other systems it is a plain directory symlink
    fs.symlinkSync(outside, path.join(dest, 'maps'), 'junction');
  } catch {
    t.skip('cannot create a directory link in this environment');
    return;
  }
  const archive = writeZip((zip) => zip.addFile('maps/evil.pms', Buffer.from('evil')));
  await assert.rejects(extractZipSafely(archive, dest), ZipSafetyError);
  assert.equal(fs.existsSync(path.join(outside, 'evil.pms')), false);
});

test('ZIP pack build (archiver 8) contains the maps and every generated file', async () => {
  const base = tempDir('sms-pack-');
  const root = path.join(base, 'Soldat');
  fs.mkdirSync(path.join(root, 'maps'), { recursive: true });
  fs.writeFileSync(path.join(root, 'maps', 'ctf_alpha.pms'), buildSyntheticPms({ props: 2, title: 'Alpha' }));
  fs.writeFileSync(path.join(root, 'maps', 'ctf_beta.pms'), buildSyntheticPms({ props: 1, title: 'Beta' }));
  const cache = path.join(base, 'cache');
  fs.mkdirSync(path.join(cache, 'thumbnails'), { recursive: true });
  const scanner = openScanner(root, [], [], cache, path.join(cache, 'thumbnails'));
  await scanner.scanAsync(true);

  const result = await executePackBuild(
    {
      packName: 'Test Pack',
      mapIds: ['ctf_alpha', 'ctf_beta'],
      outputFormat: 'zip',
      splitBy: 'none',
      excludeVanillaAssets: true,
      excludeUnusedScenery: true,
      includePngOverrides: true,
      includeEdgeTextures: true,
      fixLinuxCase: true,
      generateMapsListTxt: true,
      generateReadmeManifest: true,
      generateCrcManifest: true,
    },
    scanner,
    path.join(base, 'exports')
  );
  assert.ok(fs.existsSync(result.outputPath));
  const names = new AdmZip(result.outputPath).getEntries().map((e) => e.entryName).sort();
  assert.deepEqual(names, [
    'README_PACK.txt',
    'maps/ctf_alpha.pms',
    'maps/ctf_beta.pms',
    'maps_crc32_Test_Pack.txt',
    'mapslist_Test_Pack.txt',
    'missing/ctf_alpha.txt',
    'missing/ctf_beta.txt',
  ]);
  const crc = new AdmZip(result.outputPath).readAsText('maps_crc32_Test_Pack.txt');
  assert.ok(crc.includes('ctf_alpha;') && crc.includes('ctf_beta;'));
});
