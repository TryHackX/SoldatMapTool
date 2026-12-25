import assert from 'node:assert/strict';
import test from 'node:test';
import { runPmsTunnelTrial } from '../src/client/editor/tunnelTrial';
import { createEmptyMap, makeQuadPolys } from '../src/shared/emptyMap';
import { createPolygonFromPoints } from '../src/shared/pmsCompiler';

test('jet on an edited map reaches a raised, sloped landing that nobody reaches without it', () => {
  const map=createEmptyMap();
  const a={x:120,y:-134}, b={x:260,y:-149}, c={x:260,y:-120}, d={x:120,y:-106};
  map.polygons=[...makeQuadPolys(-100,0,60,48),createPolygonFromPoints([a,b,c]),createPolygonFromPoints([a,c,d])];
  map.spawnpoints=[{x:0,y:-20,index:0,team:1,active:true},{x:235,y:-158,index:1,team:6,active:true}];
  const axis=[{x:0,y:-20},{x:37,y:-54},{x:85,y:-117},{x:129,y:-146},{x:235,y:-158}];
  assert.equal(runPmsTunnelTrial({...map,startJet:120},axis,[b]).reached,true);
  assert.equal(runPmsTunnelTrial({...map,startJet:0},axis,[b]).reached,false);
});
