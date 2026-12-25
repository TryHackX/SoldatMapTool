import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { MapSqliteCache } from '../src/server/mapDatabase';
import { NearCopyStore } from '../src/server/nearCopies';
import { SoldatMapScanner } from '../src/server/soldatScanner';
import { buildSyntheticPms } from './helpers';

/** Forty maps that differ in their scenery, so that each cache has more than one page of rows */
function maps(t: TestContext) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sms-cache-')), root = path.join(base, 'Soldat'), cache = path.join(base, 'cache');
  t.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  for (const dir of ['maps', 'scenery-gfx', 'textures']) fs.mkdirSync(path.join(root, dir), { recursive: true });
  fs.mkdirSync(path.join(cache, 'thumbnails'), { recursive: true });
  const names = Array.from({ length: 40 }, (_, i) => 'ctf_' + i);
  names.forEach((name, i) => fs.writeFileSync(path.join(root, 'maps', name + '.pms'), buildSyntheticPms({ props: i + 1, title: name })));
  const candidates = names.map((name) => {
    const file = path.join(root, 'maps', name + '.pms'), { size, mtimeMs } = fs.statSync(file);
    return { id: name, name, file, size, mtimeMs };
  });
  const warned = t.mock.method(console, 'warn', () => {}).mock;
  return { root, cache, candidates, warned, aside: () => fs.readdirSync(cache).filter((name) => /\.sqlite\.damaged-\d+$/.test(name)) };
}

/** Rubbish over the pages that hold the rows; the header and the schema stay readable */
function damage(file: string, table: string) {
  const db = new DatabaseSync(file);
  const size = Number(db.prepare('PRAGMA page_size').get()!.page_size), page = Number(db.prepare('SELECT rootpage FROM sqlite_schema WHERE name=?').get(table)!.rootpage);
  db.close();
  const bytes = fs.readFileSync(file);
  bytes.fill(0xaa, (page - 1) * size, page * size);
  fs.writeFileSync(file, bytes);
}

test('a cache file that is no database is put aside, and the program starts with an empty one', (t) => {
  const { cache, aside, warned } = maps(t), rubbish = Buffer.alloc(8192, 'rubbish ');
  for (const name of ['map-signatures', 'soldat-index-v2']) fs.writeFileSync(path.join(cache, name + '.sqlite'), rubbish);
  new NearCopyStore(cache).close();
  const index = new MapSqliteCache(cache);
  assert.equal(index.loadAllCachedSummaries().size, 0);
  index.close();
  assert.deepEqual([aside().length, warned.callCount()], [2, 2]);
  for (const name of aside()) assert.deepEqual(fs.readFileSync(path.join(cache, name)), rubbish);
  new NearCopyStore(cache).close();
  assert.equal(aside().length, 2, 'the new file is a good one');
});

test('signatures of near copies are worked out again when their file is damaged inside', async (t) => {
  const { cache, candidates, aside } = maps(t);
  let store = new NearCopyStore(cache);
  const good = await store.signatures(candidates);
  store.close();
  damage(path.join(cache, 'map-signatures.sqlite'), 'signature');
  store = new NearCopyStore(cache);
  assert.deepEqual(await store.signatures(candidates), good);
  assert.equal(aside().length, 1);
  assert.deepEqual(await store.signatures(candidates), good, 'and are kept again');
  store.close();
  assert.equal(aside().length, 1);
});

test('the library is read again when the index cache is damaged inside', async (t) => {
  const { root, cache, aside } = maps(t);
  const scan = async () => {
    const scanner = new SoldatMapScanner(root, [], [], cache, path.join(cache, 'thumbnails'));
    await scanner.scanAsync(false);
    scanner.close();
    return scanner.getAllEntries().length;
  };
  assert.equal(await scan(), 40);
  damage(path.join(cache, 'soldat-index-v2.sqlite'), 'pms_cache');
  assert.equal(await scan(), 40);
  assert.equal(aside().length, 1);
  assert.equal(await scan(), 40);
  assert.equal(aside().length, 1);
});

test('any other error of a cache file is thrown, and nothing is put aside', (t) => {
  const { cache, aside } = maps(t), file = path.join(cache, 'map-signatures.sqlite');
  new NearCopyStore(cache).close();
  fs.rmSync(file);
  fs.mkdirSync(file);
  assert.throws(() => new NearCopyStore(cache));
  assert.deepEqual([aside(), fs.statSync(file).isDirectory()], [[], true]);
});
