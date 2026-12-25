import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { auditKey, groupFamilies, type LibraryFamily } from '../src/server/climbCollections';
import { fitQuality } from '../src/server/mapQuality';
import { barredArtwork } from '../src/server/sceneryLabels';
import { labelledLibrary, openStore } from '../src/server/trainingStore';
import { layoutDonors } from '../src/server/mapAiLayout';
import { modeReader } from '../src/server/trainingModes';
import { RECOGNITION_MODES } from '../src/shared/trainingLabels';
import { scriptDigest } from '../scripts/ai/pipeline';
import { mateFamilies } from '../scripts/ai/visual-mates';
import { createEmptyMap } from '../src/shared/emptyMap';
import { DRAWN_PLANE_COUNT } from '../src/shared/mapgen/datasetPlanes';
import { isSameMapFamily, stripDerivedSuffix } from '../src/shared/mapFamily';
import { createPolygonFromPoints } from '../src/shared/pmsCompiler';
import { makeEditedMapName, parsePmsFull, serializePms } from '../src/shared/pmsParser';
import type { MapIndexEntry } from '../src/shared/apiTypes';
import type { TrainingLabel } from '../src/shared/trainingLabels';
import { judged, modeByName } from './helpers';

/** A training label store as the panel writes it. */
function labelStore(dir:string,records:{id:string;crc32:number;fileSize:number;mode:string;rating?:number}[]) {
  const db=openStore(dir);
  try {
    const add=db.prepare('INSERT INTO training_source VALUES(?,?,?,?,?)');
    const category:Record<string,number>={ctf:1,climb:4,exclude:6};
    for(const r of records)add.run(r.id,r.crc32,r.fileSize,category[r.mode],r.rating??null);
  } finally { db.close(); }
}
/** A small loadable map; `x` moves its ground, so each `x` gives other bytes. */
function pms(x:number,title?:string) {
  const map=createEmptyMap({title});
  const rock={polyType:0,color:{r:120,g:110,b:100,a:255}};
  map.polygons=[createPolygonFromPoints([{x,y:0},{x:x+256,y:0},{x:x+256,y:128}],rock),
    createPolygonFromPoints([{x,y:0},{x:x+256,y:128},{x,y:128}],rock)];
  const bytes=Buffer.from(serializePms(map));
  return {bytes,crc32:parsePmsFull(bytes).crc32,fileSize:bytes.length};
}

/** A loadable Climb map: one red and one blue start, no flags of the other team. */
function entry(id:string,crc32:number,extra:Partial<MapIndexEntry>={}):MapIndexEntry {
  const baseName=id.split('/').pop()!;
  return {id,baseName,fullPath:'C:/library/'+id+'.pms',title:'',crc32,fileSize:4096,tags:[],
    polygonCount:64,polyTypeCounts:{0:64},polyWidth:1200,polyHeight:800,limitViolationCount:0,parseWarningCount:0,
    spawnTeamCounts:[0,1,0,0,0,0,1,0,0],startJetGame:0,prefix:'climb_',modeGroupId:'climb',
    activePropCount:0,propLevelCounts:[0,0,0],activeSpawnCount:2,activeWaypointCount:0,activeColliderCount:0,
    sceneryAssets:[],...extra} as unknown as MapIndexEntry;
}
// The owner excluded climb_bad. climb_bad_copy is the same file in another folder, under another name.
const original=entry('maps/climb_bad',0xbad),copy=entry('downloads/climb_bad_copy',0xbad),fine=entry('maps/climb_fine',0xf1e);

test('the companions of a picture are never counted on a copy of an excluded map',()=>{
  const maps=[original,copy,fine],labels=new Map<string,TrainingLabel>([[original.id,{mode:'exclude'}]]);
  const used=mateFamilies(maps,judged(maps,labels).excluded).flatMap(f=>f.rows.map(e=>e.id));
  assert.deepEqual(used,[fine.id]);
  // Without the exclusion both copies are measured.
  assert.equal(mateFamilies(maps,()=>false).flatMap(f=>f.rows).length,3);
});

test('the stars of a copy of an excluded map never vote in the quality estimate',()=>{
  // groupFamilies keeps identical files in one family.
  const maps=[original,copy,fine],families:LibraryFamily[]=groupFamilies(maps);
  assert.equal(families.find(f=>f.entries.includes(copy))?.entries.includes(original),true);
  const labels=new Map<string,TrainingLabel>([[original.id,{mode:'exclude',category:'Exclude'}],
    [copy.id,{mode:'climb',category:'Climb',rating:5}],[fine.id,{mode:'climb',category:'Climb',rating:4}]]);
  for(const f of families)f.holdout=false;
  const votes=()=>fitQuality(families,labels,new Map(),modeByName,judged(maps,labels).excluded).report.ratings;
  assert.equal(votes(),1);
  labels.delete(original.id);
  assert.equal(votes(),2);
});

test('a scenery review store that cannot be read stops the Map AI instead of barring nothing',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sms-reviews-'));
  try {
    // A new installation has no store: nothing is barred.
    assert.equal(barredArtwork(dir).size,0);
    fs.writeFileSync(path.join(dir,'scenery-labels.sqlite'),'this is not a database, but it is there');
    assert.throws(()=>barredArtwork(dir),(error:Error&{status?:number})=>
      error.status===503&&/scenery reviews .*could not be read/.test(error.message));
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});

test("the editor's copy of a map is in the map's family, also when the name was shortened",()=>{
  assert.equal(makeEditedMapName('ctf_arena20'),'ctf_arena20_e');
  assert.equal(stripDerivedSuffix('ctf_arena20_e'),'ctf_arena20');
  assert.ok(isSameMapFamily('ctf_arena20','ctf_arena20_e'));
  assert.ok(isSameMapFamily('ctf_arena20_e','ctf_arena20_o'));
  const long='ctf_Laos_Remake_Final_v2',short=makeEditedMapName(long,16);
  assert.ok(short.length<=16&&short.endsWith('_e'));
  assert.ok(isSameMapFamily(long,short));
  assert.equal(isSameMapFamily('ctf_arena2','ctf_arena20_e'),false);
  // A title-only copy saved under the editor's name lands on the same side of the split.
  const maps=[entry('maps/ctf_arena20',1),entry('maps/ctf_arena20_e',2),entry('maps/'+long,3),entry('maps/'+short,4),
    ...Array.from({length:12},(_,i)=>entry('maps/ctf_other'+i,10+i))];
  const families=groupFamilies(maps);
  for(const [a,b] of [['ctf_arena20','ctf_arena20_e'],[long,short]]){
    const family=families.find(f=>f.entries.some(e=>e.baseName===a))!;
    assert.ok(family.entries.some(e=>e.baseName===b),a+' and '+b);
  }
});

test('maps with the same ground are one family, similar maps only stay on one side of the split',()=>{
  // Two copies whose name and bytes differ, and a remix that looks like the first.
  const twins=[entry('maps/climb_map',1,{ground:'64/abc'}),entry('maps/adi_690c0',2,{ground:'64/abc'}),entry('maps/remix',3,{ground:'65/def'})];
  const others=Array.from({length:40},(_,i)=>entry('maps/kz_other'+i,100+i,{ground:'64/'+i}));
  // Two maps without polygons have nothing in common.
  const empty=[entry('maps/empty_a',200),entry('maps/empty_b',201)];
  const maps=[...others,...twins,...empty];
  const at=(families:LibraryFamily[],e:MapIndexEntry)=>families.find(f=>f.entries.includes(e))!;
  const plain=groupFamilies(maps);
  assert.equal(at(plain,twins[0]),at(plain,twins[1]));
  assert.equal(plain.length,maps.length-1);
  // Chains of similar maps: each keeps the weight of a family of its own.
  const chain:[number,number][]=[[40,42],[42,0],[0,1],[1,2]],families=groupFamilies(maps,chain);
  assert.equal(families.length,plain.length);
  const joined=[twins[0],twins[2],others[0],others[1],others[2]].map(e=>at(families,e));
  assert.equal(new Set(joined).size,5);
  assert.equal(new Set(joined.map(f=>f.kin)).size,1);
  assert.equal(new Set(joined.map(f=>f.holdout)).size,1);
  assert.equal(new Set(families.map(f=>f.kin)).size,families.length-4);
  assert.ok(families.some(f=>f.holdout)&&families.some(f=>!f.holdout));
});

test('a map called ctf_ that the recogniser takes for a climb counts as one everywhere',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sms-modes-'));
  try {
    // What the rules call CTF: both teams and both flags.
    const ctf=(name:string,crc32:number,extra:Partial<MapIndexEntry>={})=>entry('maps/'+name,crc32,
      {modeGroupId:'ctf',prefix:'ctf_',spawnTeamCounts:[0,1,1,0,0,1,1,0,0],startJetGame:190,...extra} as Partial<MapIndexEntry>);
    const sure=ctf('ctf_climb_pidar',1),unsure=ctf('ctf_mario_run',2),real=ctf('ctf_ash',3),own=ctf('ctf_race',4);
    const says=(mode:string,p:number)=>[RECOGNITION_MODES.map(m=>m===mode?p:(1-p)/(RECOGNITION_MODES.length-1)),Buffer.alloc(64,1).toString('base64')];
    fs.writeFileSync(path.join(dir,'recognition.json'),JSON.stringify({version:3,modes:RECOGNITION_MODES,items:{
      [auditKey(sure)]:says('climb',.9),[auditKey(unsure)]:says('climb',.4),[auditKey(real)]:says('ctf',.9),
      [auditKey(own)]:says('climb',.9)}}));
    const maps=[sure,unsure,real,own];
    const labels=new Map<string,TrainingLabel>(maps.map(e=>[e.id,{rating:4,...(e===own?{mode:'ctf' as const,category:'CTF'}:{})}]));
    const modeOf=modeReader(dir);
    assert.deepEqual(maps.map(e=>modeOf(e,labels.get(e.id))),['climb','other','ctf','ctf']);
    // The maps that may give a layout, and the maps the stars of a mode are compared with.
    const others=['a','b','c','d','e'].flatMap((name,i)=>[ctf('ctf_'+name,10+i),ctf('climb_'+name,20+i,{modeGroupId:'climb',prefix:'climb_'})]);
    for(const e of others)labels.set(e.id,{rating:4});
    const all=[...maps,...others],donors=(mode:'ctf'|'climb')=>layoutDonors(all,judged(all,labels),modeOf,mode).filter(e=>maps.includes(e)).map(e=>e.id);
    assert.deepEqual([donors('climb'),donors('ctf')],[[sure.id],[real.id,own.id].sort()]);
    // Without a recogniser, or with a damaged file, the name decides.
    assert.equal(modeReader(path.join(dir,'none'))(sure,undefined),'ctf');
    fs.writeFileSync(path.join(dir,'recognition.json'),'{"version":9}');
    assert.equal(modeReader(dir)(sure,undefined),'ctf');
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});

test('a resumed recognition run re-measures after a prefix or rule change',()=>{
  // The driver runs on import, so its digest inputs are read from the source.
  const source=fs.readFileSync(fileURLToPath(new URL('../scripts/ai/train-generator.ts',import.meta.url)),'utf8');
  assert.match(source,/entries\.map\(e=>\[e\.id,e\.crc32,e\.fileSize,e\.tags\?\?null,e\.prefix,e\.modeGroupId\]\)/);
  const list=/const revision=sha256\(String\(DATASET_VERSION\),scriptDigest\(\[([^\]]*)\]\)\)/.exec(source);
  assert.ok(list);
  const files=[...list[1].matchAll(/'([^']+)'/g)].map(m=>m[1]);
  for(const name of ['recognition-review.json','../../src/server/trainingModes.ts','../../src/server/climbCollections.ts'])
    assert.ok(files.includes(name),name);
  // Every listed file exists, or the digest would throw.
  assert.match(scriptDigest(files),/^[0-9a-f]{64}$/);
});

test('decoded planes are matched to their dataset row by key, never by a shared name',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sms-roundtrip-'));
  try {
    const size=4,bytes=DRAWN_PLANE_COUNT*size*size;
    const dataset=path.join(dir,'dataset'),decoded=path.join(dir,'decoded');
    fs.mkdirSync(dataset);fs.mkdirSync(decoded);
    // Two different maps called ctf_a, from two source folders.
    const keys=['aa/100','bb/200'];
    const row=(key:string)=>({key,name:'ctf_a',left:0,top:0,width:size,height:size,props:[],colliders:[],shard:0,offset:0,length:0});
    fs.writeFileSync(path.join(dataset,'maps.jsonl'),keys.map(k=>JSON.stringify(row(k))).join('\n')+'\n');
    fs.writeFileSync(path.join(dataset,'meta.json'),JSON.stringify({boxes:{}}));
    const back={texture:null,uvScaleX:128,uvScaleY:128,skyTop:[0,0,0],skyBottom:[0,0,0],weather:0,steps:0,jet:0,grenades:0,medikits:0,
      stretch:0,props:[],colliders:[],spawns:[]};
    const checks=path.join(dir,'checks.jsonl');
    fs.writeFileSync(checks,keys.map(key=>JSON.stringify({key,sources:[],classes:[],palette:[],lengths:[1,2,3,4],back})).join('\n')+'\n');
    // As reconstruct.py names them (plane_file).
    const files=['000000-aa-100.planes','000001-bb-200.planes'];
    const write=(made:object[],sizes=[bytes,bytes])=>{
      files.forEach((f,i)=>fs.writeFileSync(path.join(decoded,f),Buffer.alloc(sizes[i])));
      fs.writeFileSync(path.join(decoded,'reconstruct.json'),JSON.stringify(made));
    };
    const item=(i:number,key=keys[i])=>({name:'ctf_a',index:i,datasetIndex:i,key,planes:path.join('elsewhere',files[i])});
    const cli=fileURLToPath(new URL('../scripts/ai/mapgen/roundtrip-objects.ts',import.meta.url));
    const run=()=>spawnSync(process.execPath,['--import',import.meta.resolve('tsx'),cli,dataset,checks,'200',decoded],
      {cwd:dir,encoding:'utf8',windowsHide:true,timeout:60000});

    write([item(0),item(1)]);
    const both=run();
    assert.equal(both.status,0,both.stderr);
    assert.equal(JSON.parse(both.stdout).sample,2);

    // A file that does not fit its row's frame is an error, not a measurement.
    write([item(0),item(1)],[bytes,bytes-1]);
    const short=run();
    assert.notEqual(short.status,0);
    assert.match(short.stderr,/do not fit its frame/);

    // A decoded file of another map under that row is refused.
    write([item(0,keys[1])]);
    const swapped=run();
    assert.notEqual(swapped.status,0);
    assert.match(swapped.stderr,/belongs to another map/);

    // A reconstruction from before the rows carried their key is refused, not read by name.
    write([{name:'ctf_a',index:0,planes:path.join(decoded,'ctf_a.planes')}]);
    const old=run();
    assert.notEqual(old.status,0);
    assert.match(old.stderr,/Run reconstruct\.py again/);
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});

test('an excluded map that left the library keeps its copies out of the trainers, and nothing else',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sms-departed-'));
  try {
    // climb_bad was excluded and then deleted; climb_swapped was excluded and its file later replaced
    // by other bytes at the same path; climb_kept is excluded and still there; climb_rated just left.
    const swapped=entry('maps/climb_swapped',0x222),kept=entry('maps/climb_kept',0x333);
    labelStore(dir,[{id:original.id,crc32:0xbad,fileSize:4096,mode:'exclude'},
      {id:swapped.id,crc32:0x111,fileSize:4096,mode:'exclude'},
      {id:kept.id,crc32:0x333,fileSize:4096,mode:'exclude'},
      {id:'maps/climb_rated',crc32:0x444,fileSize:4096,mode:'climb',rating:5}]);
    const other=entry('downloads/climb_bad_remix',0xbae);
    const library=[copy,fine,swapped,kept,other];
    const known=labelledLibrary(dir,library);
    assert.deepEqual([...known.labels],[[kept.id,{mode:'exclude',category:'Exclude'}]]);
    assert.deepEqual([...known.stale].sort(),[original.id,swapped.id,'maps/climb_rated'].sort());
    assert.ok(known.excluded(original)&&known.excluded({crc32:0x111,fileSize:4096}));
    // No store: nothing is excluded.
    assert.equal(library.some(labelledLibrary(path.join(dir,'none'),library).excluded),false);
    // The replacement and the remix with other bytes stay eligible; the copy does not.
    const eligible=[fine.id,swapped.id,other.id];
    assert.deepEqual(mateFamilies(library,known.excluded).flatMap(f=>f.rows.map(e=>e.id)).sort(),eligible.sort());
    // Without the record of the deleted map the copy would count again.
    assert.ok(mateFamilies(library,judged(library,known.labels).excluded).some(f=>f.rows.includes(copy)));
    for(let n=0;;n++){
      const a=entry('downloads/climb_again'+n,0xbad),b=entry('maps/climb_remix'+n,0xbae);
      const all=[a,b,...Array.from({length:9},(_,i)=>entry('maps/climb_other'+i,i+1))];
      const families=groupFamilies(all);
      if(families.find(f=>f.entries.includes(a))!.holdout||families.find(f=>f.entries.includes(b))!.holdout)continue;
      const rated=new Map<string,TrainingLabel>([[a.id,{mode:'climb',category:'Climb',rating:5}],[b.id,{mode:'climb',category:'Climb',rating:5}]]);
      for(const f of families)f.holdout=false;
      assert.equal(fitQuality(families,rated,new Map(),modeByName,judged(all,rated).excluded).report.ratings,2);
      assert.equal(fitQuality(families,rated,new Map(),modeByName,known.excluded).report.ratings,1);
      break;
    }
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});

test('the Map AI export and recognition training keep out a copy of an excluded map deleted since',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sms-departed-run-'));
  try {
    const bad=pms(0),remix=pms(64),fine2=pms(128),twin=pms(128,'twin');
    const maps=path.join(dir,'soldat','maps');
    fs.mkdirSync(maps,{recursive:true});
    // The excluded original is gone; its identical copy sits in the library under another name.
    fs.writeFileSync(path.join(maps,'ctf_copy.pms'),bad.bytes);
    fs.writeFileSync(path.join(maps,'ctf_remix.pms'),remix.bytes);
    fs.writeFileSync(path.join(maps,'ctf_fine.pms'),fine2.bytes);
    // The same ground under another name, with another sky.
    fs.writeFileSync(path.join(maps,'twin.pms'),twin.bytes);
    fs.mkdirSync(path.join(dir,'data'));
    fs.writeFileSync(path.join(dir,'data','config.json'),JSON.stringify({soldatPath:path.join(dir,'soldat')}));
    labelStore(path.join(dir,'data','generator'),[{id:'deleted/ctf_bad',crc32:bad.crc32,fileSize:bad.fileSize,mode:'exclude'}]);
    // Something in the backups that cannot be read costs a line of the log, not the training.
    fs.mkdirSync(path.join(dir,'data','backups','deleted-maps-1','odd.pms'),{recursive:true});
    const key=(m:{crc32:number;fileSize:number})=>auditKey(m);
    const tsx=import.meta.resolve('tsx');
    const node=(args:string[])=>spawnSync(process.execPath,['--import',tsx,...args],{cwd:dir,encoding:'utf8',windowsHide:true,timeout:120000});

    // The Map AI exporter's list of maps.
    const exporter=pathToFileURL(fileURLToPath(new URL('../scripts/ai/mapgen/export-dataset.ts',import.meta.url))).href;
    fs.writeFileSync(path.join(dir,'jobs.mts'),`import {libraryJobs} from ${JSON.stringify(exporter)};
const {jobs,skipped}=await libraryJobs();
console.log(JSON.stringify({keys:jobs.map(j=>j.key).sort(),skipped,weights:Object.fromEntries(jobs.map(j=>[j.name,[j.weight,j.family]]))}));
process.exit(0);`);
    const listed=node([path.join(dir,'jobs.mts')]);
    assert.equal(listed.status,0,listed.stderr);
    const out=JSON.parse(listed.stdout.trim().split(/\r?\n/).pop()!);
    assert.deepEqual(out.keys,[key(remix),key(fine2),key(twin)].sort());
    // Two copies of one ground weigh as much as one map.
    assert.deepEqual(out.weights.twin,out.weights.ctf_fine);
    assert.equal(out.weights.twin[0]*2,out.weights.ctf_remix[0]);
    assert.equal(out.skipped['excluded by the owner'],1);

    // Recognition training, measuring only (no network is trained), in a workspace of its own.
    const trainer=fileURLToPath(new URL('../scripts/ai/train-generator.ts',import.meta.url));
    const measured=node([trainer,'cpu','--stop-after','measure','--workspace',path.join(dir,'workspace')]);
    assert.equal(measured.status,0,measured.stderr+measured.stdout);
    const run=path.join(dir,'workspace','training-run');
    const rows=fs.readFileSync(path.join(run,'samples.jsonl'),'utf8').trim().split(/\r?\n/).map(line=>JSON.parse(line).key).sort();
    assert.deepEqual(rows,[key(remix),key(fine2),key(twin)].sort());
    assert.equal(JSON.parse(fs.readFileSync(path.join(run,'measure.json'),'utf8')).stats.excluded,1);
  } finally { fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200}); }
});

test('two drawn maps with one name are written to two files',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sms-generate-'));
  try {
    fs.mkdirSync(path.join(dir,'soldat','maps'),{recursive:true});
    fs.mkdirSync(path.join(dir,'data'));
    fs.writeFileSync(path.join(dir,'data','config.json'),JSON.stringify({soldatPath:path.join(dir,'soldat')}));
    const size=4,planes=Buffer.alloc(DRAWN_PLANE_COUNT*size*size);
    const drawn=['ctf_a','ctf_a','ctf_b'].map((name,index)=>{
      const file=path.join(dir,index+'.planes');
      fs.writeFileSync(file,planes);
      return {name,index,planes:file,left:0,top:0,width:size,height:size,spawns:[],props:[],colliders:[],globals:null};
    });
    fs.writeFileSync(path.join(dir,'reconstruct.json'),JSON.stringify(drawn));
    const cli=fileURLToPath(new URL('../scripts/ai/mapgen/generate.ts',import.meta.url));
    const result=spawnSync(process.execPath,['--import',import.meta.resolve('tsx'),cli,'--drawn','reconstruct.json','--out','maps-out'],
      {cwd:dir,encoding:'utf8',windowsHide:true,timeout:60000});
    assert.equal(result.status,0,result.stderr);
    assert.deepEqual(fs.readdirSync(path.join(dir,'maps-out')).sort(),['ctf_a-0.pms','ctf_a-1.pms','ctf_b.pms']);
    // Planes given with --drawn are someone's input and stay.
    assert.ok(fs.existsSync(path.join(dir,'0.planes')));
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});
