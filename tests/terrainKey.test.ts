import assert from 'node:assert/strict';
import test from 'node:test';
import { fixtureMap } from './fixtures/maps';
import { terrainKey } from '../src/shared/terrainKey';
import { parsePmsFull, serializePms } from '../src/shared/pmsParser';

test('the terrain key survives changes in artwork and PMS serialization',()=>{
  const map=fixtureMap('ctf');
  const edited={...map,texture:'rock.bmp'};
  assert.equal(terrainKey(edited),terrainKey(map));
  assert.notEqual(terrainKey(fixtureMap('arena')),terrainKey(map));
  const disk=parsePmsFull(serializePms(edited));
  assert.equal(terrainKey(disk),terrainKey(map));
  assert.deepEqual(disk.parseWarnings,[]);
});
