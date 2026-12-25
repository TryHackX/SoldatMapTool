import test from 'node:test';
import assert from 'node:assert/strict';
import { propSupport, supportFinder } from '../scripts/ai/scenery-observe';
import { createPolygonFromPoints } from '../src/shared/pmsCompiler';
import type { PmsProp } from '../src/shared/pmsParser';
test('a picture stands on a floor, hangs under a ceiling or touches nothing, also upside down',()=>{
  const slab=(y:number,polyType=0)=>createPolygonFromPoints([{x:0,y},{x:400,y},{x:200,y:y+40}],{polyType,color:{r:0,g:0,b:0,a:255}});
  const find=supportFinder([slab(0),slab(200),slab(100,3)]);
  // The corner a map stores is the upper left one of the picture before it is scaled and turned.
  const prop=(y:number,more:Partial<PmsProp>={})=>({x:180,y,width:40,height:40,scaleX:1,scaleY:1,rotation:0,alpha:255,...more}) as PmsProp;
  assert.equal(propSupport(prop(160),find),0);
  assert.equal(propSupport(prop(40),find),1);
  assert.equal(propSupport(prop(100),find),2,'polygons nobody collides with hold nothing');
  assert.equal(propSupport(prop(200,{scaleY:-1}),find),0);
  assert.equal(propSupport(prop(160,{alpha:0}),find),2);
});
