import assert from 'node:assert/strict';
import test, {type TestContext} from 'node:test';
import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MapIndexEntry } from '../src/shared/apiTypes';
import { LOW_TRAINING_CONFIDENCE, TRAINING_MODES, RECOGNITION_MODES, type TrainingCategory, type TrainingSourceLabel } from '../src/shared/trainingLabels';
import { auditKey } from '../src/server/climbCollections';
import { getTrainingSuggestions } from '../src/server/trainingSuggestions';

const source=(i:number)=>({id:'source:'+i,crc32:0xf0000000+i,fileSize:520+i} as MapIndexEntry);
const vector=(...values:number[])=>{
  const signed=new Int8Array(64);
  signed.set(values);
  return Buffer.from(signed.buffer).toString('base64');
};
const ctf=[0.89,0.04,0.03,0.02,0.02];
const uncertain=[0.36,0.21,0.28,0.08,0.07];
function fixture(t:TestContext) {
  const dir=mkdtempSync(join(tmpdir(),'sms-suggestions-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const labels=new Map<string,TrainingSourceLabel>();
  const categories=new Map<number,TrainingCategory>(TRAINING_MODES.map((mode,i)=>
    [i+1,{id:i+1,name:mode,mode,builtIn:true,count:0}]));
  categories.set(11,{id:11,name:'Mountain runs',mode:'climb',builtIn:false,count:0});
  const entries=[source(1),source(2),source(3),source(4)];
  const items:Record<string,unknown>={
    [auditKey(entries[0])]:[ctf,vector(-127)],
    [auditKey(entries[1])]:[uncertain,vector(-126,5)],
    [auditKey(entries[2])]:[[0.01,0.01,0.91,0.05,0.02],vector(127)],
    [auditKey(entries[3])]:[[0.01,0.01,0.05,0.91,0.02],vector(0,127)],
  };
  const file=join(dir,'recognition.json');
  function publish() {
    writeFileSync(file+'.tmp',JSON.stringify({version:3,modes:RECOGNITION_MODES.slice(0,5),items}));
    renameSync(file+'.tmp',file);
  }
  const predict=()=>getTrainingSuggestions(dir,entries,labels,categories);
  return {labels,categories,entries,items,file,publish,predict};
}

test('network order differs from the built-in IDs, uncertain results remain visible',t=>{
  const {entries,predict,publish}=fixture(t);
  assert.equal(predict().size,0);
  publish();
  const all=predict();
  assert.equal(all.size,4);
  assert.equal(all.get(entries[0].id)?.mode,'ctf');
  assert.ok(all.get(entries[1].id)!.confidence<LOW_TRAINING_CONFIDENCE);
  assert.equal(all.get(entries[1].id)?.alternative?.mode,'climb');
  assert.ok(Math.abs(all.get(entries[1].id)!.alternative!.confidence-.28)<1e-6);
  assert.equal(all.get(entries[2].id)?.mode,'climb');
  assert.equal(all.get(entries[2].id)?.categoryId,4);
  assert.equal(all.get(entries[3].id)?.mode,'trenchwars');
  assert.equal(all.get(entries[3].id)?.categoryId,3);
  assert.equal(all.get(entries[3].id)?.examples,0);
});

test('RSCS recognition learns from corrections before the network knows it, and from a later network',t=>{
  const {entries,items,file,labels,predict,publish}=fixture(t);
  const [teacher,target]=entries;
  publish();
  labels.set(teacher.id,{categoryId:7});
  const taught=predict().get(target.id)!;
  assert.equal(taught.originalMode,'ctf');
  assert.equal(taught.mode,'rscs');
  assert.equal(taught.categoryId,7);
  assert.equal(taught.alternative?.mode,'ctf');
  labels.clear();
  const modes=['ctf','symmetric','climb','trenchwars','other','rscs'];
  items[auditKey(target)]=[[.01,.01,.01,.01,.01,.95],vector(127)];
  writeFileSync(file,JSON.stringify({version:3,modes,items}));
  const learned=predict();
  assert.equal(learned.size,1);
  assert.equal(learned.get(target.id)?.mode,'rscs');
  assert.equal(learned.get(target.id)?.examples,0);
  writeFileSync(file,JSON.stringify({version:3,modes:modes.reverse(),items}));
  assert.throws(()=>predict(),/Unsupported/);
});

test('DB labels immediately transfer through old embeddings and use a distinct class after retraining',t=>{
  const {entries,items,file,labels,categories,predict,publish}=fixture(t);
  const [teacher,target]=entries;
  const db=[...categories.values()].find(c=>c.mode==='db')!;
  publish();
  labels.set(teacher.id,{categoryId:db.id});
  const taught=predict().get(target.id)!;
  assert.equal(taught.categoryId,db.id);
  assert.equal(taught.mode,'db');
  assert.equal(taught.originalMode,'ctf');
  labels.clear();
  const modes=[...RECOGNITION_MODES];
  items[auditKey(target)]=[modes.map(m=>m==='db' ? .95 : m==='ctf' ? .05 : 0),vector(127)];
  writeFileSync(file,JSON.stringify({version:3,modes,items}));
  const direct=predict();
  assert.equal(direct.size,1);
  assert.equal(direct.get(target.id)?.mode,'db');
  assert.equal(direct.get(target.id)?.examples,0);
  // A recognizer trained before the last category was appended still loads; that class scores zero.
  const older=modes.slice(0,-1);
  items[auditKey(target)]=[older.map(m=>m==='db' ? .95 : m==='ctf' ? .05 : 0),vector(127)];
  writeFileSync(file,JSON.stringify({version:3,modes:older,items}));
  const previous=predict();
  assert.equal(previous.get(target.id)?.mode,'db');
  // Any other mode list belongs to a different model.
  writeFileSync(file,JSON.stringify({version:3,modes:[...older].reverse(),items}));
  assert.throws(()=>predict(),/Unsupported/);
});

test('corrections transfer to similar unassigned maps, reverse on undo and never reinforce themselves',t=>{
  const {labels,categories,entries,predict,publish}=fixture(t);
  publish();
  const original=predict(),[teacher,target,opposite]=entries;
  // Hundreds of milliseconds on a whole library: a star must not cost them.
  labels.set(target.id,{rating:5});
  assert.equal(predict(),original);
  labels.set(teacher.id,{categoryId:11});
  const next=predict();
  assert.deepEqual(next.get(teacher.id),original.get(teacher.id));
  assert.deepEqual(next.get(opposite.id),original.get(opposite.id));
  const vote=next.get(target.id)!;
  assert.equal(vote.examples,1);
  assert.equal(vote.mode,'climb');
  assert.equal(vote.categoryId,11);
  assert.equal(vote.alternative,undefined); // a custom category score is not a mode probability
  assert.ok(vote.confidence>=LOW_TRAINING_CONFIDENCE);
  assert.equal(predict(),next);
  categories.get(11)!.mode='symmetric';
  assert.equal(predict().get(target.id)!.mode,'symmetric');
  labels.set(teacher.id,{categoryId:6});
  assert.deepEqual(predict(),original);
  labels.clear();
  assert.deepEqual(predict(),original);
});

test('identical file copies vote only once and conflicting duplicate labels provide no evidence',t=>{
  const {entries,labels,predict,publish}=fixture(t);
  publish();
  const [teacher,target]=entries;
  const copy={...teacher,id:'second:path'};
  entries.push(copy);
  labels.set(teacher.id,{categoryId:4});
  labels.set(copy.id,{categoryId:4});
  const votes=predict();
  assert.equal(votes.get(target.id)!.examples,1);
  assert.equal(votes.get(copy.id)!.examples,0);
  labels.set(copy.id,{categoryId:2});
  assert.equal(predict().get(target.id)!.examples,0);
});

test('conflicting close examples leave the choice to the reviewer',t=>{
  const {entries,items,labels,predict,publish}=fixture(t);
  const [left,target,right]=entries;
  items[auditKey(right)]=[ctf,vector(-127)];
  publish();
  labels.set(left.id,{mode:'climb'});
  labels.set(right.id,{mode:'symmetric'});
  const vote=predict().get(target.id)!;
  assert.equal(vote.examples,2);
  assert.ok(vote.confidence<LOW_TRAINING_CONFIDENCE);
  assert.equal(vote.mode,'climb');
  assert.equal(vote.alternative?.mode,'symmetric');
  assert.ok(vote.alternative!.confidence<vote.confidence);
});

test('equal first and second scores still refer to distinct modes',t=>{
  const {entries,items,predict,publish}=fixture(t);
  items[auditKey(entries[0])]=[[.01,.01,.48,.48,.02],vector(-127)];
  publish();
  const pair=predict().get(entries[0].id)!;
  assert.equal(pair.mode,'climb');
  assert.deepEqual(pair.alternative,{mode:'trenchwars',confidence:.48});
});

test('rescans and atomic file replacement invalidate cached data without a label edit',t=>{
  const {entries,labels,items,file,publish,predict}=fixture(t);
  publish();
  const [teacher,target]=entries;
  labels.set(teacher.id,{categoryId:4});
  assert.equal(predict().get(target.id)!.mode,'climb');
  teacher.crc32++;
  assert.equal(predict().has(teacher.id),false);
  assert.equal(predict().get(target.id)!.examples,0);
  items[auditKey(target)]=[[0.21,0.36,0.28,0.08,0.07],vector(-126,5)];
  publish();
  assert.equal(predict().get(target.id)!.mode,'symmetric');
  entries.splice(1,1);
  assert.equal(predict().has(target.id),false);
  rmSync(file);
  assert.equal(predict().size,0);
});

test('bad records are skipped and an incompatible model never reuses a previous result',t=>{
  const {entries,items,publish,file,predict}=fixture(t);
  items[auditKey(entries[0])]=[ctf,vector()];
  items[auditKey(entries[1])]=[[0.7,0.3,1,1,1],vector(127)];
  items[auditKey(entries[2])]=[ctf,'AA=='];
  publish();
  assert.equal(predict().size,1);
  writeFileSync(file,JSON.stringify({version:2,items}));
  assert.throws(()=>predict(),/Unsupported/);
  publish();
  assert.equal(predict().size,1);
});

test('bulk labels retain a close match and the result does not depend on scan order',t=>{
  const {entries,items,labels,predict,publish}=fixture(t);
  for (let i=10;i<420;i++) {
    const e=source(i);
    entries.push(e);
    items[auditKey(e)]=[ctf,vector(i%100,64,100-i%80,i%12)];
    labels.set(e.id,{categoryId:1});
  }
  labels.set(entries[0].id,{categoryId:2});
  publish();
  const first=predict();
  assert.equal(first.get(entries[1].id)!.mode,'symmetric');
  entries.reverse();
  assert.deepEqual(predict(),first);
});
