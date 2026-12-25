import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { recognitionFeatures, recognitionReview } from '../scripts/ai/recognitionFeatures';
import { HEIGHT, WIDTH } from '../src/shared/spatialSamples';
import type { PmsMapData } from '../src/shared/pmsParser';

test('visual reviews are content-keyed, subordinate to user decisions and never switch folds', () => {
  const rows=JSON.parse(readFileSync(new URL('../scripts/ai/recognition-review.json',import.meta.url),'utf8'));
  assert.ok(rows.some((r:{sample:string})=>r.sample==='test'));
  assert.ok(rows.some((r:{sample:string})=>r.sample==='train'));
  const seen=new Set<string>();
  for(const {mode,sample,key} of rows) {
    assert.match(key,/^[0-9a-f]{1,8}\/\d+$/);
    assert.ok(!seen.has(key));
    seen.add(key);
    const holdout=sample==='test';
    assert.equal(recognitionReview(key,holdout,true),undefined);
    assert.equal(recognitionReview(key,!holdout,false),undefined);
    assert.equal(recognitionReview(key+'1',holdout,false),undefined);
    assert.deepEqual(recognitionReview(key,holdout,false),holdout?{evaluation:mode}:{reviewedMode:mode});
  }
});

test('starts and flags retain their relationships under reflections and missing points stay distinct', () => {
  const field=Buffer.alloc(3*WIDTH*HEIGHT);
  const mirror=Buffer.alloc(field.length);
  field[2]=mirror[WIDTH-3]=255;
  const map=(flip:boolean,goals=true)=>({
    polyBounds:{width:1000,height:500},
    spawnpoints:[[1,10],[2,990],[5,10],[6,975]].slice(0,goals?4:2).map(([team,x])=>({
      active:true,team,x:flip?1000-x:x,y:150,
    })),
  } as PmsMapData);
  const measured=recognitionFeatures(map(false),field.toString('base64'));
  assert.deepEqual(recognitionFeatures(map(true),mirror.toString('base64')),measured);
  assert.equal(measured.context[6],0);
  assert.ok(measured.context[9]>.9);
  assert.equal(recognitionFeatures(map(false,false),field.toString('base64')).context[6],-1);
  assert.throws(()=>recognitionFeatures(map(false),''),/raster/);
});

test('recognition sees the neutral flag and player-only central barriers separately from decorative faces',()=>{
  const field=Buffer.alloc(3*WIDTH*HEIGHT).toString('base64');
  const measure=(team:number,type:number,x:number)=>recognitionFeatures({
    polyBounds:{width:1000,height:500},
    spawnpoints:[[1,120],[2,880],[team,500]].map(([t,x])=>({team:t,x,y:260,active:true})),
    polygons:[{polyType:type,vertices:[{x,y:50},{x:x+10,y:30},{x,y:430}]}],
  } as PmsMapData,field).context.slice(-6,-4);
  assert.deepEqual(measure(14,2,495),[1,.8]);
  assert.deepEqual(measure(5,2,495),[0,.8]);
  assert.deepEqual(measure(14,3,495),[1,0]);
  assert.deepEqual(measure(14,2,30),[1,0]);
});
