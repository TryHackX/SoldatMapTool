import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AUTOENCODER_VERSION, autoencoderRecipe, encoderFits, exportedKeys, HELD_OUT_PART, keepSplit, readLineage, sameAutoencoder, staysHeldOut, testOnFewer, type Lineage } from '../scripts/ai/mapgen/lineage';
import { LINEAGE_FILE } from '../scripts/ai/mapgen/publish';
import { DATASET_VERSION } from '../scripts/ai/mapgen/export-dataset';
import { datasetPlanes } from '../src/shared/mapgen/datasetPlanes';
import { createEmptyMap } from '../src/shared/emptyMap';
import { createPolygonFromPoints } from '../src/shared/pmsCompiler';
import { excludedKeys, exclusionNote, installedEncoderPlan, learnedFromExcluded, nextLineage } from '../scripts/ai/mapgen/forget';
import { exportInputs, OBJECTS_MIN, tooFewMaps } from '../scripts/ai/mapgen/preflight';

const lineage=(over:Partial<Lineage>={}):Lineage=>({version:1,encoder:['a','b','c','d'],networks:['a','b','c','d','e'],held:['x','y'],
  mean:[0,1],std:[1,2],empty:[0,0],...over});
const job=(key:string,kin:number,holdout:boolean)=>({key,kin,holdout,name:key});

test('an installed autoencoder counts as the same by its version, and the first one by the digest it was stored with',()=>{
  assert.equal(sameAutoencoder(autoencoderRecipe()),true);
  // What model.json of the first installed Map AI says. It holds for these two versions only.
  assert.equal(sameAutoencoder('bfd8a01c76101dbc76ebd9ed1f0335cec63bd8dfd9f4d030e1d14a6cfaae0321'),DATASET_VERSION===4&&AUTOENCODER_VERSION===1);
  for(const other of [undefined,'','dataset 3, autoencoder 1','dataset 4, autoencoder 0','0'.repeat(64)])assert.equal(sameAutoencoder(other),false,String(other));
});

test('the planes of a map are what the installed autoencoder learned to read',()=>{
  const polygon=(points:[number,number][],polyType:number,a:number,turn:number)=>{
    const p=createPolygonFromPoints(points.map(([x,y])=>({x,y})) as [{x:number;y:number},{x:number;y:number},{x:number;y:number}],{polyType});
    p.vertices.forEach((v,i)=>{v.color={r:200-40*i,g:60+50*i,b:90,a};v.u=(v.x+turn*v.y)/128+.3;v.v=(v.y-turn*v.x)/128+.1;});
    return p;
  };
  const prop=(level:number,x:number,rotation:number)=>({index:level,active:true,style:1,width:40,height:60,x,y:20,rotation,scaleX:1,scaleY:1.5,
    alpha:200,color:{r:255,g:255,b:255,a:255},level});
  const map={...createEmptyMap(),polygons:[polygon([[0,80],[300,120],[0,220]],0,255,0),polygon([[300,120],[300,240],[0,220]],5,255,.5),
    polygon([[40,20],[120,30],[60,90]],3,140,0),polygon([[150,10],[260,20],[200,110]],24,90,0),polygon([[270,10],[330,30],[280,90]],25,60,1),
    polygon([[-50,100],[-10,100],[-20,200]],18,0,0)],
    scenery:[{index:1,filename:'tree.png',date:0,usedCount:3}],props:[prop(0,20,0),prop(1,140,.4),prop(2,240,-1)]};
  const made=datasetPlanes(map,{left:-64,top:-32,width:104,height:72},()=>.7,[128,128])!;
  assert.deepEqual([createHash('sha256').update(made.planes).digest('hex'),made.uvOffset],['1f105f5ba9e06f3239704ea9f46c1164a4826d47ba5685e75406f3f1adeb285b',[205/256,218/256]],
    'The planes of a map mean something else. When that is intended, raise DATASET_VERSION (export-dataset.ts) and store the new digest here: '+
    'the installed autoencoder cannot read them, and the next training is a full one.');
});

test('a map that a network learned from never becomes a map it is tested on',()=>{
  // Today's library would hold out family 1 (a, learned from) and train on family 7 (x, held out before).
  const {jobs,moved}=keepSplit([job('a',1,true),job('b',2,false),job('x',7,false),job('new',9,true),job('other',10,false)],lineage());
  assert.deepEqual(jobs.map(j=>[j.key,j.holdout]),[['a',false],['b',false],['x',true],['new',true],['other',false]]);
  assert.equal(moved,2);
});

test('a family goes where its most binding member was',()=>{
  // A new map joined a held-out map and a learned map into one family: all of it is training now.
  const joined=keepSplit([job('e',3,true),job('y',3,true),job('fresh',3,true)],lineage());
  assert.deepEqual(joined.jobs.map(j=>j.holdout),[false,false,false]);
  // A new copy in a held-out family stays held out with it, whatever today's split says.
  const copy=keepSplit([job('y',4,false),job('y2',4,false)],lineage());
  assert.deepEqual(copy.jobs.map(j=>j.holdout),[true,true]);
  // Jobs that did not move are the very same objects, the others are copies.
  const input=[job('b',2,false),job('a',1,true)];
  const {jobs}=keepSplit(input,lineage());
  assert.equal(jobs[0],input[0]);
  assert.notEqual(jobs[1],input[1]);
  assert.equal(input[1].holdout,true);
});

test('the autoencoder is kept while it knows enough of the library and most of its maps are still there',()=>{
  const learned=Array.from({length:100},(_,i)=>'m'+i);
  const record=lineage({encoder:learned});
  const training=(keys:string[])=>keys.map((key,i)=>job(key,i,false));
  assert.equal(encoderFits(training(learned),record),true);
  assert.equal(encoderFits(training(learned.slice(0,80)),record),true);
  assert.equal(encoderFits(training(learned.slice(0,79)),record),false);
  // It has to know 0.64 of today's library: 100 of 156 maps pass, 100 of 157 do not.
  const added=(n:number)=>Array.from({length:n},(_,i)=>'new'+i);
  assert.equal(encoderFits(training([...learned,...added(56)]),record),true);
  assert.equal(encoderFits(training([...learned,...added(57)]),record),false);
  // Copies of one map are one map: half the library gone does not pass because the rest is doubled.
  const half=learned.slice(0,50);
  assert.equal(encoderFits(training([...half,...half]),record),false);
  // Which side of the split a map is on makes no difference, and an empty library fits nothing.
  const sides=[...learned.map((key,i)=>job(key,i,i%2===0)),...added(56).map((key,i)=>job(key,200+i,true))];
  assert.equal(encoderFits(sides,record),true);
  assert.equal(encoderFits([],record),false);
});

test('the Map AI is tested on a fixed part of the held-out families and learns from the rest',()=>{
  // 400 held-out families of two maps each, and training maps that must not be touched.
  const held=Array.from({length:400},(_,f)=>[job('h'+f+'a',f,true),job('h'+f+'b',f,true)]).flat();
  const input=[...held,job('t1',900,false),job('t2',901,false)];
  const {jobs,released}=testOnFewer(input);
  const still=jobs.filter(j=>j.holdout);
  // About one family in HELD_OUT_PART stays, whole families only, chosen by their first key.
  assert.ok(Math.abs(still.length/held.length-1/HELD_OUT_PART)<.06,String(still.length));
  assert.equal(released,held.length-still.length);
  for(let f=0;f<400;f++){
    const pair=jobs.filter(j=>j.kin===f);
    assert.equal(pair[0].holdout,pair[1].holdout);
    assert.equal(pair[0].holdout,staysHeldOut('h'+f+'a'));
  }
  assert.deepEqual(jobs.slice(-2).map(j=>j.holdout),[false,false]);
  // The same answer whatever order the library is scanned in, and again on what it returned.
  const again=testOnFewer([...input].reverse());
  assert.deepEqual(new Set(again.jobs.filter(j=>j.holdout).map(j=>j.key)),new Set(still.map(j=>j.key)));
  assert.equal(testOnFewer(jobs).released,0);
  // A map that is let go is a training map from then on: the next run finds it among the maps the
  // networks learned from and keeps it there, and what stayed held out stays held out.
  const record=lineage({networks:jobs.filter(j=>!j.holdout).map(j=>j.key),held:still.map(j=>j.key)});
  const next=testOnFewer(keepSplit(input,record).jobs);
  assert.deepEqual(next.jobs.map(j=>j.holdout),jobs.map(j=>j.holdout));
});

test('a record that is missing or damaged reads as no record',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sms-lineage-'));
  try {
    assert.equal(readLineage(dir),undefined);
    const write=(data:unknown)=>fs.writeFileSync(path.join(dir,LINEAGE_FILE),JSON.stringify(data));
    write(lineage());
    assert.deepEqual(readLineage(dir),lineage());
    write({...lineage(),version:2});
    assert.equal(readLineage(dir),undefined);
    write({...lineage(),std:[1]});
    assert.equal(readLineage(dir),undefined);
    write({...lineage(),encoder:[]});
    assert.equal(readLineage(dir),undefined);
    write({...lineage(),held:[1,2]});
    assert.equal(readLineage(dir),undefined);
    fs.writeFileSync(path.join(dir,LINEAGE_FILE),'{"version":1,');
    assert.equal(readLineage(dir),undefined);
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});

test('the keys of an export are read per side, each once',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sms-lineage-'));
  try {
    const rows=[{key:'a',holdout:false,name:'one'},{key:'a',holdout:false,name:'copy of one'},{key:'x',holdout:true},{key:'b',holdout:false}];
    fs.writeFileSync(path.join(dir,'maps.jsonl'),rows.map(row=>JSON.stringify(row)).join('\n')+'\n');
    assert.deepEqual(await exportedKeys(dir),{training:['a','b'],held:['x']});
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});

test('a clean training keeps nothing of the installed model, an ordinary one keeps its autoencoder and says so',()=>{
  // The installed model learned from m0…m99; m0…m4 are excluded today and so missing from the jobs.
  const learned=Array.from({length:100},(_,i)=>'m'+i),record=lineage({encoder:learned,networks:learned,held:['h0']});
  const jobs=[...learned.slice(5).map((key,i)=>job(key,i,i%9===0)),job('h0',500,false)];
  const labelKeys:Record<string,string>={};
  for(let i=0;i<5;i++)labelKeys['maps/m'+i]=JSON.stringify([0x1000+i,4000+i,null,'Excluded','exclude']);
  labelKeys['maps/kept']=JSON.stringify([0xfeed,123,4,'CTF','ctf']);
  labelKeys['maps/bad']='{not json';
  const excluded=excludedKeys(labelKeys);
  assert.deepEqual([...excluded].sort(),Array.from({length:5},(_,i)=>(0x1000+i).toString(16)+'/'+(4000+i)));
  // Keys of the lineage are such content keys: give the excluded ones those names.
  const keyed=(key:string)=>/^m[0-4]$/.test(key)?(0x1000+Number(key.slice(1))).toString(16)+'/'+(4000+Number(key.slice(1))):key;
  const installed=lineage({encoder:learned.map(keyed),networks:learned.map(keyed),held:['h0']});
  const taught=learnedFromExcluded(installed,excluded);
  assert.deepEqual(taught,{encoder:5,networks:5,maps:5});
  assert.deepEqual(learnedFromExcluded(undefined,excluded),{encoder:0,networks:0,maps:0});

  // Ordinary full training: the autoencoder fits and is kept with its split; the log says what stays.
  const ordinary=installedEncoderPlan(jobs,record,{clean:false,usable:true});
  assert.equal(ordinary.keepEncoder,true);
  assert.equal(ordinary.sticky!.jobs.find(j=>j.key==='h0')!.holdout,true);
  assert.match(exclusionNote(taught,{clean:false,keepEncoder:true,continued:false})!,
    /^5 maps the installed autoencoder learned from are excluded now\. This training keeps that autoencoder.*--clean/);
  assert.match(exclusionNote(taught,{clean:false,keepEncoder:true,continued:true})!,
    /^5 maps these networks learned from are excluded now; only a clean training \(--clean\) forgets them\.$/);
  assert.match(exclusionNote(taught,{clean:false,keepEncoder:false,continued:true})!,/keeps nothing they taught/);
  assert.equal(exclusionNote({encoder:0,networks:0,maps:0},{clean:false,keepEncoder:true,continued:true}),undefined);
  // Networks trained from scratch on top of a kept autoencoder that never saw an excluded map: nothing to say.
  assert.equal(exclusionNote({encoder:0,networks:3,maps:3},{clean:false,keepEncoder:true,continued:false}),undefined);

  // Clean: no kept autoencoder, no kept split, and the next record holds only this export's keys.
  const plan=installedEncoderPlan(jobs,record,{clean:true,usable:true});
  assert.deepEqual(plan,{sticky:undefined,keepEncoder:false});
  assert.match(exclusionNote(taught,{clean:true,keepEncoder:false,continued:false})!,/keeps nothing they taught/);
  const rows={training:jobs.filter(j=>!j.holdout).map(j=>j.key),held:jobs.filter(j=>j.holdout).map(j=>j.key)};
  const scale={mean:[5,6],std:[7,8],empty:[9,9]};
  const fresh=nextLineage(installed,rows,scale,{clean:true,sameEncoder:true,continued:true});
  assert.deepEqual(fresh,{version:1,encoder:rows.training,networks:rows.training,held:rows.held,...scale});
  assert.deepEqual(learnedFromExcluded(fresh,excluded),{encoder:0,networks:0,maps:0});
  // An ordinary run carries the keys of what it kept, excluded ones included.
  const kept=nextLineage(installed,rows,scale,{clean:false,sameEncoder:true,continued:true});
  assert.equal(kept.encoder,installed.encoder);
  assert.equal(learnedFromExcluded(kept,excluded).maps,5);
  assert.deepEqual(nextLineage(installed,rows,scale,{clean:false,sameEncoder:false,continued:false}).encoder,rows.training);
});

test('the export can be checked against what the objects network needs before the long stages',()=>{
  assert.equal(tooFewMaps({train:{maps:256},heldOut:16}),undefined);
  assert.equal(tooFewMaps({train:{maps:258},heldOut:14}),
    'Too few maps for the Map AI: the export has 258 training maps and 14 held-out maps, and the objects network needs at least 256 and 16. Add maps of more families or exclude fewer.');
  assert.match(tooFewMaps({train:{maps:255},heldOut:40})!,/255 training maps and 40 held-out maps/);
  assert.deepEqual(OBJECTS_MIN,{train:256,held:16});
});

test('a new visual scan makes another export',()=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'sms-export-inputs-'));
  try {
    const before=exportInputs(home);
    assert.equal(exportInputs(home),before);
    fs.mkdirSync(path.join(home,'visual-cache'));
    fs.writeFileSync(path.join(home,'visual-cache','assets.json'),'[]');
    const assets=exportInputs(home);
    assert.notEqual(assets,before);
    fs.writeFileSync(path.join(home,'visual-cache','images.bin'),Buffer.alloc(16,1));
    const images=exportInputs(home);
    assert.notEqual(images,assets);
    fs.writeFileSync(path.join(home,'visual-cache','images.bin'),Buffer.alloc(16,2));
    assert.notEqual(exportInputs(home),images);
  } finally { fs.rmSync(home,{recursive:true,force:true}); }
});
