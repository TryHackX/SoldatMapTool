import test from 'node:test';
import assert from 'node:assert/strict';
import { ConvertedPictures } from '../src/server/convertedPictures';

test('converted pictures are made once, kept by last use and never counted twice', async () => {
  const pictures = new ConvertedPictures(100);
  const made: string[] = [];
  const get = (key: string) => pictures.get(key, async () => { made.push(key); await null; return Buffer.alloc(20); });
  // Many windows ask for the same picture at the same time, again and again.
  for (const key of ['a', 'b', 'c', 'd', 'e']) await Promise.all([get(key), get(key), get(key)]);
  assert.deepEqual(made.splice(0), ['a', 'b', 'c', 'd', 'e']);
  for (const key of ['a', 'b', 'c', 'd', 'e']) await get(key);
  assert.deepEqual(made.splice(0), [], 'five pictures of 20 bytes fit into 100');
  await get('a');
  await get('f');
  await get('a');
  assert.deepEqual(made.splice(0), ['f']);
  await get('b');
  assert.deepEqual(made.splice(0), ['b'], 'the one that was asked for longest ago made room');
});

test('a conversion that failed is tried again, and a very large picture is not kept', async () => {
  const pictures = new ConvertedPictures(100);
  await assert.rejects(pictures.get('a', async () => { throw Error('damaged'); }), /damaged/);
  assert.equal((await pictures.get('a', async () => Buffer.alloc(3))).length, 3);
  let runs = 0;
  for (let i = 0; i < 2; i++) await pictures.get('large', async () => { runs++; return Buffer.alloc(60); });
  assert.equal(runs, 2);
});
