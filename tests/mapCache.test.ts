import test from 'node:test';
import assert from 'node:assert/strict';
import { clearClientMapCaches, fetchAndParseMap } from '../src/client/utils/mapCache';
import { createEmptyMap } from '../src/shared/emptyMap';
import { serializePms } from '../src/shared/pmsParser';
import { fixtureMap } from './fixtures/maps';

test('a raw map request completing after rescan cannot replace the current cached version', async t => {
  clearClientMapCaches();
  const a=serializePms(fixtureMap('arena',{title:'before'}));
  const b=serializePms(createEmptyMap({title:'after'}));
  let finish!: (value: Response) => void;
  const pending=new Promise<Response>(resolve => {finish=resolve;});
  let requests=0;
  t.mock.method(globalThis,'fetch', () => ++requests === 1 ? pending : Promise.resolve(new Response(new Uint8Array(b))));
  const old=fetchAndParseMap('one');
  clearClientMapCaches();
  assert.equal((await fetchAndParseMap('one')).mapName,'after');
  finish(new Response(new Uint8Array(a)));
  await old;
  assert.equal((await fetchAndParseMap('one')).mapName,'after');
  assert.equal(requests,2);
  clearClientMapCaches();
});
