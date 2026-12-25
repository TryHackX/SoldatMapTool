import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { FolderWatch } from '../src/server/folderWatch';
import { buildSyntheticPms } from './helpers';
import { openScanner, soldatFolder, tempDir } from './scratch';

/** The library of a small game folder with a second folder of maps, watched as the server does it. The clock is the test's own. */
async function watched(t: TestContext) {
  const { root, cache, thumbs } = soldatFolder('sms-watch-', { ctf_a: buildSyntheticPms({ props: 1, title: 'a' }) }), more = tempDir('sms-watch-more-');
  for (const folder of ['scenery-gfx', 'textures']) fs.mkdirSync(path.join(root, folder));
  fs.mkdirSync(path.join(more, 'deep'));
  const scanner = openScanner(root, [{ id: 'src_more', path: more, label: 'More', recursive: true, enabled: true }], [], cache, thumbs), scans: boolean[] = [], state = { busy: false };
  await scanner.scanAsync(true);
  const folders = new Map<string, { tell: (name: string | null) => void; fail: () => void; closed: boolean }>();
  const watch = new FolderWatch({
    news: (file, stat) => scanner.newsOf(file, stat), busy: () => state.busy,
    scan: async (pictures) => { scans.push(pictures); await scanner.scanAsync(pictures); },
    watch: ((dir: string, _options: unknown, listener: (event: string, name: string | null) => void) => {
      let fail = () => {};
      const one = { tell: (name: string | null) => listener('change', name), fail: () => fail(), closed: false };
      folders.set(path.relative(root, dir).replaceAll('\\', '/'), one);
      return { on: (_event: string, work: () => void) => { fail = work; }, close: () => { one.closed = true; } };
    }) as unknown as typeof fs.watch,
  });
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  t.after(() => watch.close());
  watch.follow(scanner.watchedFolders());
  /** Time passes, and what began by it gets done */
  const pass = async (ms: number) => {
    for (let left = ms; left > 0; left -= 500) {
      t.mock.timers.tick(Math.min(500, left));
      for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
    }
  };
  const names = () => scanner.getAllEntries().map(({ id }) => id);
  return { root, more, scanner, watch, folders, scans, state, pass, names };
}

test('maps and pictures that are added to the folders appear by themselves, many files in one go', async (t) => {
  const { root, folders, scans, pass, names, scanner, watch } = await watched(t), before = scanner.getIndexStamp();
  assert.ok(folders.has('maps') && folders.has('scenery-gfx') && folders.has('textures'));
  assert.equal(scanner.getMapEntry('ctf_a')!.missingAssetsCount, 2);
  for (const name of ['ctf_b', 'ctf_c']) {
    fs.writeFileSync(path.join(root, 'maps', name + '.pms'), buildSyntheticPms({ props: 2, title: name }));
    folders.get('maps')!.tell(name + '.pms');
    folders.get('maps')!.tell(name + '.pms');
  }
  assert.equal(watch.pending, true);
  await pass(1000);
  assert.deepEqual([names(), scans, watch.pending], [['ctf_a', 'ctf_b', 'ctf_c'], [false], false]);
  assert.notEqual(scanner.getIndexStamp(), before, 'an open page learns of it by the stamp of the list');
  const pictures = scanner.getMeta().pictures;
  fs.writeFileSync(path.join(root, 'scenery-gfx', 'a.png'), 'picture');
  folders.get('scenery-gfx')!.tell('a.png');
  await pass(20_000);
  assert.deepEqual([scans, scanner.getMapEntry('ctf_a')!.missingAssetsCount], [[false, true], 1]);
  assert.notEqual(scanner.getMeta().pictures, pictures);
  fs.rmSync(path.join(root, 'maps', 'ctf_b.pms'));
  folders.get('maps')!.tell('ctf_b.pms');
  await pass(20_000);
  assert.deepEqual([names(), scans.length], [['ctf_a', 'ctf_c'], 3]);
});

test('what the library knows already starts no scan: files the program wrote itself, other files, and the same event again', async (t) => {
  const { root, folders, scans, pass, scanner } = await watched(t);
  fs.writeFileSync(path.join(root, 'maps', 'ctf_own.pms'), buildSyntheticPms({ props: 2, title: 'saved here' }));
  await scanner.scanAsync(false);
  fs.writeFileSync(path.join(root, 'maps', 'ctf_own.pms.123.tmp'), 'half');
  fs.writeFileSync(path.join(root, 'textures', 'notes.txt'), 'text');
  for (const name of ['ctf_own.pms', 'ctf_own.pms.123.tmp', 'ctf_a.pms', 'ctf_never_there.pms']) folders.get('maps')!.tell(name);
  folders.get('textures')!.tell('notes.txt');
  await pass(20_000);
  assert.deepEqual(scans, []);
  // A broken map is tried once and not again and again while the game touches it
  fs.writeFileSync(path.join(root, 'maps', 'ctf_broken.pms'), 'no map');
  for (let i = 0; i < 5; i++) {
    folders.get('maps')!.tell('ctf_broken.pms');
    await pass(20_000);
  }
  assert.deepEqual(scans, [false]);
});

test('a file that is written all the time is read again only after a rest', async (t) => {
  const { root, folders, scans, pass } = await watched(t);
  for (let i = 0; i < 40; i++) {
    fs.writeFileSync(path.join(root, 'maps', 'ctf_log.pms'), 'x'.repeat(i + 1));
    folders.get('maps')!.tell('ctf_log.pms');
    await pass(500);
  }
  assert.ok(scans.length >= 2 && scans.length <= 6, `${scans.length} scans in twenty seconds`);
});

test('thousands of files at once, an event without a name and a folder that is gone lead to one scan of everything', async (t) => {
  const { root, folders, scans, pass, watch } = await watched(t);
  for (let i = 0; i < 5000; i++) folders.get('maps')!.tell(`ctf_${i}.pms`);
  await pass(1000);
  assert.deepEqual([scans, watch.pending], [[true], false]);
  await pass(20_000);
  folders.get('scenery-gfx')!.tell(null);
  await pass(20_000);
  assert.deepEqual(scans, [true, true]);
  // The drive goes and comes back
  fs.renameSync(path.join(root, 'scenery-gfx'), path.join(root, 'away'));
  folders.get('scenery-gfx')!.fail();
  assert.equal(folders.get('scenery-gfx')!.closed, true);
  await pass(20_000);
  assert.equal(scans.length, 3);
  folders.delete('scenery-gfx');
  await pass(120_000);
  assert.deepEqual([scans.length, folders.has('scenery-gfx')], [3, false]);
  fs.renameSync(path.join(root, 'away'), path.join(root, 'scenery-gfx'));
  await pass(90_000);
  assert.deepEqual([scans.length, folders.has('scenery-gfx')], [4, true]);
  // One that is there and cannot be watched is read once and left alone
  folders.get('textures')!.fail();
  folders.delete('textures');
  await pass(200_000);
  assert.deepEqual([scans.length, folders.has('textures')], [5, false]);
});

test('nothing is read while the program moves files itself, and nothing at all once it is switched off', async (t) => {
  const { root, folders, scans, state, pass, watch, names } = await watched(t);
  state.busy = true;
  fs.writeFileSync(path.join(root, 'maps', 'ctf_b.pms'), buildSyntheticPms({ props: 2 }));
  folders.get('maps')!.tell('ctf_b.pms');
  await pass(10_000);
  assert.deepEqual([scans, watch.pending], [[], true]);
  state.busy = false;
  await pass(1000);
  assert.deepEqual([scans, names()], [[false], ['ctf_a', 'ctf_b']]);
  folders.get('maps')!.tell('ctf_c.pms');
  watch.follow([]);
  assert.ok([...folders.values()].every(({ closed }) => closed));
  await pass(120_000);
  assert.deepEqual([scans.length, watch.pending], [1, false]);
});

test('the watched folders: a map folder with its subfolders is watched once, and a whole folder that is moved in is noticed', async (t) => {
  const { root, more, scanner } = await watched(t), dirs = scanner.watchedFolders();
  const at = (dir: string) => dirs.find((one) => path.resolve(one.dir) === path.resolve(dir));
  assert.deepEqual([at(path.join(root, 'maps'))?.recursive, at(more)?.recursive, at(path.join(more, 'scenery-gfx'))], [false, true, undefined]);
  assert.ok(at(path.join(root, 'downloads', 'maps')));
  const outside = tempDir('sms-watch-in-');
  fs.mkdirSync(path.join(outside, 'pack'));
  fs.writeFileSync(path.join(outside, 'pack', 'ctf_m.pms'), buildSyntheticPms({ props: 3 }));
  fs.utimesSync(path.join(outside, 'pack'), new Date('2020-01-01'), new Date('2020-01-01'));
  fs.renameSync(path.join(outside, 'pack'), path.join(more, 'pack'));
  const pack = path.join(more, 'pack');
  assert.equal(scanner.newsOf(pack, fs.statSync(pack)), 'pictures');
  await scanner.scanAsync(true);
  assert.ok(scanner.getMapEntry('src_more:pack/ctf_m'));
  fs.renameSync(pack, path.join(outside, 'pack'));
  assert.equal(scanner.newsOf(pack), 'pictures');
  assert.equal(scanner.newsOf(path.join(more, 'never')), undefined);
});

test('the system tells of a new file in a watched folder', { timeout: 20_000 }, async (t) => {
  const dir = tempDir('sms-watch-real-'), scans: boolean[] = [];
  let done = () => {};
  const scanned = new Promise<void>((resolve) => { done = resolve; });
  const watch = new FolderWatch({ news: (file) => (file.endsWith('ctf_new.pms') ? 'maps' : undefined), busy: () => false, scan: async (pictures) => { scans.push(pictures); done(); } });
  t.after(() => watch.close());
  watch.follow([{ dir, recursive: true }]);
  // On some systems a folder is watched only a moment after the call
  const timer = setInterval(() => fs.writeFileSync(path.join(dir, 'ctf_new.pms'), String(Date.now())), 200);
  t.after(() => clearInterval(timer));
  await scanned;
  assert.deepEqual(scans, [false]);
});

test('a file that cannot be looked at does not end the program, and one that is removed a second time is noticed again', async (t) => {
  const { root, folders, scans, pass, scanner, watch, names } = await watched(t), file = path.join(root, 'maps', 'ctf_b.pms'), statSync = fs.statSync;
  const mocked = t.mock.method(fs, 'statSync', (...args: Parameters<typeof fs.statSync>) => {
    if (args[0] === file) throw Object.assign(new Error('being deleted'), { code: 'EPERM' });
    return statSync(...args);
  });
  folders.get('maps')!.tell('ctf_b.pms');
  await pass(20_000);
  mocked.mock.restore();
  assert.deepEqual([scans, watch.pending], [[], false]);
  const bytes = buildSyntheticPms({ props: 2, title: 'b' });
  for (let i = 0; i < 2; i++) {
    // The program puts the map there itself and knows it by then
    fs.writeFileSync(file, bytes);
    await scanner.scanAsync(false);
    folders.get('maps')!.tell('ctf_b.pms');
    await pass(20_000);
    fs.rmSync(file);
    folders.get('maps')!.tell('ctf_b.pms');
    await pass(20_000);
    assert.deepEqual([names(), scans.length], [['ctf_a'], i + 1]);
  }
});
