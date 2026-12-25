import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { ChildProcess, spawn, type ForkOptions } from 'node:child_process';
import fs from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { DEFAULT_AUTOMATIC_TRAINING as defaults, validAutomaticTraining } from '../src/shared/courseModel';
import { defaultReview } from '../src/shared/sceneryReview';
import { TRAINING_REASONS } from '../src/shared/trainingReasons';
import type { VisualItem } from '../src/shared/visualModel';
import { GeneratorService, publishModel } from '../src/server/generatorService';
import { labelledLibrary, mapTrainingKeys, openStore } from '../src/server/trainingStore';
import { RECOGNITION_MODES } from '../src/shared/trainingLabels';
import { acquireTrainingLock, changedTrainingKeys, excludedFiles, saveTrainingCheckpoint, saveTrainingFailure, trainingLocked } from '../src/server/trainingCheckpoint';
import { nextTraining, TrainingSchedule } from '../src/server/trainingSchedule';
import { editSceneryLabel, sceneryTrainingKeys } from '../src/server/sceneryLabels';

const minute=60_000, now=Date.UTC(2026,1,1);
const cfg={...defaults,maps:1,scenery:1};
function setup(t:TestContext) {
  const dir=fs.mkdtempSync(join(tmpdir(),'sms-training-'));
  const db=openStore(dir);
  t.after(()=>{db.close();fs.rmSync(dir,{recursive:true,force:true});});
  db.exec("INSERT INTO training_source VALUES('a',12,128,1,4),('b',14,432,1,NULL),('c',17,12,NULL,3)");
  return {dir,db};
}

test('the training lock keeps a second trainer out until the first one lets go',t=>{
  const {dir}=setup(t);
  const first=acquireTrainingLock(dir);
  assert.equal(trainingLocked(dir),true);
  assert.throws(()=>acquireTrainingLock(dir),{errcode:5});
  first.close();
  assert.equal(trainingLocked(dir),false);
  acquireTrainingLock(dir).close();
});

test('the training lock waits for another process that only looked at it',async t=>{
  const {dir}=setup(t);
  const holder=spawn(process.execPath,['-e',`
    const {DatabaseSync}=require('node:sqlite');
    const db=new DatabaseSync(process.argv[1]);
    db.exec('BEGIN EXCLUSIVE');
    console.log('held');
    setTimeout(()=>{db.close();},500);`,join(dir,'training.sqlite')],{stdio:['ignore','pipe','inherit'],windowsHide:true});
  const gone=new Promise(done=>holder.once('close',done));
  await new Promise<void>(done=>holder.stdout.once('data',()=>done()));
  const started=Date.now();
  acquireTrainingLock(dir).close();
  assert.ok(Date.now()-started>=200);
  await gone;
});

test('map training tracks distinct changed sources, not repeated votes, including clears, renames and a change to RSCS',t=>{
  const {dir,db}=setup(t);
  const old=mapTrainingKeys(dir);
  const {labels,keys,stale}=labelledLibrary(dir,[{id:'a',crc32:12,fileSize:128},{id:'b',crc32:10,fileSize:432}]);
  assert.deepEqual([...labels.keys()],['a']);
  assert.deepEqual([...stale],['b','c']);
  assert.deepEqual(keys,old);
  const count=()=>changedTrainingKeys(mapTrainingKeys(dir),old,'maps');
  assert.equal(Object.keys(old).length,3);
  assert.equal(count(),0);
  db.exec("UPDATE training_source SET rating=3 WHERE id='a';UPDATE training_source SET rating=2 WHERE id='a'");
  assert.equal(count(),1);
  db.exec("UPDATE training_source SET rating=4 WHERE id='a'");
  assert.equal(count(),0);
  db.exec("UPDATE training_category SET name='Custom'");
  assert.equal(count(),2);
  db.exec("INSERT INTO training_source SELECT 'duplicate',crc32,fileSize,categoryId,rating FROM training_source WHERE id='a'");
  assert.equal(count(),2);
  db.exec("DELETE FROM training_source WHERE id='duplicate'");
  db.exec("UPDATE training_category SET name='CTF',recognition='rscs'");
  assert.equal(count(),2);
  db.exec("DELETE FROM training_source WHERE id='c'");
  assert.equal(count(),3);
  db.exec("UPDATE training_category SET recognition=NULL; UPDATE training_source SET crc32=18 WHERE id='b'");
  assert.equal(count(),2);
});

test('a new name of a map, or a copy that is judged the same, is nothing new to learn',t=>{
  const {dir,db}=setup(t);
  const old=mapTrainingKeys(dir);
  const count=()=>changedTrainingKeys(mapTrainingKeys(dir),old,'maps');
  db.exec("UPDATE training_source SET id='better name '||id");
  assert.equal(count(),0);
  db.exec("INSERT INTO training_source SELECT 'copy '||id,crc32,fileSize,categoryId,rating FROM training_source");
  assert.equal(count(),0);
  db.exec("UPDATE training_source SET rating=1 WHERE id='copy better name a'");
  assert.equal(count(),1,'a copy that is judged differently is one');
  assert.equal(changedTrainingKeys({'new.bmp':'x'},{'old.bmp':'x'},'scenery'),2,'pictures are known by their names');
});

test('scenery correction fingerprints are independent of maps and reset after a successful visual run',t=>{
  const {dir}=setup(t);
  const schedule=new TrainingSchedule(dir,sceneryTrainingKeys);
  const item={name:'tree.bmp',size:256,mtime:100,roles:[{role:'tree',biome:'forest'}]} as VisualItem;
  const label=defaultReview(item);
  editSceneryLabel(dir,0,item,label);
  const initial=sceneryTrainingKeys(dir);
  let queue=schedule.inspectQueue(cfg,undefined,now);
  assert.equal(queue.maps.pending,3);
  assert.equal(queue.scenery.pending,1);
  saveTrainingCheckpoint(dir,'scenery',initial,now+minute);
  assert.equal(schedule.inspectQueue(cfg,undefined,now+minute).scenery.pending,0);
  editSceneryLabel(dir,1,item,{...label,usage:'manual'});
  queue=schedule.inspectQueue(cfg,undefined,now+2*minute);
  assert.equal(queue.scenery.pending,1);
  assert.equal(queue.scenery.nextAt,now+46*minute);
  assert.equal(queue.maps.nextAt,now+3*minute);
  editSceneryLabel(dir,2,item,label);
  assert.equal(schedule.inspectQueue(cfg).scenery.pending,0);
  editSceneryLabel(dir,3,item,null);
  assert.equal(schedule.inspectQueue(cfg).scenery.pending,1);
  assert.equal(schedule.inspectQueue({...cfg,scenery:0}).scenery.nextAt,undefined);
});

test('quiet time survives restart, late edits survive CLI publication, and a broken input only pauses its own queue',t=>{
  const {dir,db}=setup(t);
  const schedule=()=>new TrainingSchedule(dir,()=>({tree:'label'}));
  const pending=(at:number)=>schedule().inspectQueue(cfg,undefined,at);
  let q=pending(now);
  assert.equal(nextTraining(q,now),undefined);
  assert.equal(q.maps.nextAt,now+3*minute);
  db.exec("UPDATE training_source SET rating=1 WHERE id='c'");
  q=pending(now+minute);
  assert.equal(q.maps.nextAt,now+4*minute);
  assert.equal(nextTraining(pending(now+3*minute),now+3*minute),'scenery');
  assert.equal(nextTraining({...q,external:true},now+4*minute),undefined);
  const snapshot=mapTrainingKeys(dir);
  db.exec("DELETE FROM training_source WHERE id='b'");
  saveTrainingCheckpoint(dir,'maps',snapshot,now+5*minute);
  q=pending(now+6*minute);
  assert.equal(q.maps.pending,1);
  assert.equal(q.maps.nextAt,now+50*minute);
  assert.equal(nextTraining(schedule().inspectQueue({...cfg,enabled:false})),undefined);
  db.exec('PRAGMA foreign_keys=OFF; DROP TABLE training_category');
  q=pending(now+7*minute);
  assert.ok(q.maps.unavailable);
  assert.equal(q.maps.nextAt,undefined);
  assert.equal(nextTraining(q,now+7*minute),'scenery');
});

test('the line below the ratings counts its own kind like the whole status and does not read the other one',t=>{
  const {dir,db}=setup(t);
  const service=new GeneratorService(dir);
  assert.ok(service.configure({device:'cpu',automatic:{...cfg,maps:7,enabled:true}}));
  const tree={name:'tree.bmp',size:256,mtime:100,roles:[{role:'tree',biome:'forest'}]} as VisualItem;
  editSceneryLabel(dir,0,tree,defaultReview(tree));
  const whole=()=>service.status(true).queue!;
  const maps=service.activity('maps');
  assert.deepEqual([maps.pending,maps.goal,maps.running,maps.missing],[3,7,false,false]);
  assert.equal(maps.pending,whole().maps.pending);
  assert.deepEqual([service.activity('scenery').pending,whole().scenery.pending],[1,1]);
  saveTrainingCheckpoint(dir,'maps',mapTrainingKeys(dir),Date.now());
  assert.equal(service.activity('maps').pending,0);
  db.exec("UPDATE training_source SET rating=1 WHERE id='c'");
  assert.equal(service.activity('maps').pending,1);
  assert.ok(service.configure({device:'cpu',automatic:{...cfg,enabled:false}}));
  assert.equal(service.activity('maps').goal,0);
  db.exec('ALTER TABLE training_category RENAME COLUMN mode TO kind');
  const log=t.mock.method(console,'error',()=>{});
  for(let i=0;i<3;i++)assert.ok(service.activity('maps').unavailable);
  assert.equal(service.activity('scenery').unavailable,undefined);
  fs.writeFileSync(join(dir,'schedule-scenery.json'),'{"changedAt":-1}');
  for(let i=0;i<3;i++)assert.ok(service.activity('scenery').unavailable);
  const reasons=log.mock.calls.map(call=>call.arguments.map(String).join(' '));
  assert.equal(reasons.filter(text=>/no such column: \S*mode/.test(text)).length,1,'the reason stands in the log once');
  assert.equal(reasons.filter(text=>/Invalid training schedule/.test(text)).length,1);
});

test('training mutex blocks local and automatic runs while a CLI process owns the database',t=>{
  const {dir}=setup(t);
  const service=new GeneratorService(dir);
  const lock=new DatabaseSync(join(dir,'training.sqlite'));
  try{
    lock.exec('BEGIN EXCLUSIVE');
    assert.equal(trainingLocked(dir),true);
    assert.ok(service.status(true).queue?.external);
    assert.equal(service.start(),false);
    assert.equal(service.start(true),false);
  } finally {lock.close();}
  assert.equal(trainingLocked(dir),false);
});

test('a panel Map AI job owns the lock until cancellation or publication without entering the schedule',t=>{
  const {dir}=setup(t);
  const child=new ChildProcess();
  child.send=()=>true;
  const service=new GeneratorService(dir,()=>({}),()=>child);
  assert.ok(service.start(false,false,true));
  const lock=new DatabaseSync(join(dir,'training.sqlite'));
  try{
    lock.exec('BEGIN EXCLUSIVE');
    child.emit('message',{stage:'measure',done:2,total:10});
    const active=service.status(true);
    assert.equal(active.trainingMapAi,true);
    assert.equal(active.stage,'measure');
    assert.equal(active.cancellable,true);
    assert.equal(active.queue?.external,false);
    assert.equal(active.queue?.automatic,false);
    assert.ok(service.cancel());
    assert.equal(service.status(true).cancellable,false);
  }finally{lock.close();}
  child.emit('close',1);
  const stopped=service.status(true);
  assert.equal(stopped.trainingMapAi,false);
  assert.equal(stopped.cancelled,true);
  assert.equal(stopped.stage,'idle');

  const next=new ChildProcess();
  const retry=new GeneratorService(dir,()=>({}),()=>next);
  assert.ok(retry.start(false,false,true));
  fs.mkdirSync(join(dir,'mapgen'));
  fs.writeFileSync(join(dir,'mapgen','model.json'),JSON.stringify({version:1,created:new Date().toISOString(),modes:{}}));
  next.emit('close',0);
  assert.equal(retry.status().trainingMapAi,false);
  assert.equal(retry.status().stage,'ready');
});

test('automatic scheduler dispatches the right script once and backs off on failure across restarts',t=>{
  const {dir}=setup(t);
  for(const kind of ['maps','scenery'] as const)saveTrainingCheckpoint(dir,kind,{},now-24*60*minute);
  let clock=now;
  t.mock.method(Date,'now',()=>clock);
  const started:string[]=[], children:ChildProcess[]=[];
  const launch=(url:string|URL,args?:readonly string[]|ForkOptions)=>{
    started.push(String(url));
    assert.deepEqual(args,['cuda']);
    const child=new ChildProcess();
    children.push(child);
    return child;
  };
  const make=()=>new GeneratorService(dir,()=>({tree:'ok'}),launch);
  const service=make();
  const automatic={...cfg,intervalMinutes:5};
  assert.ok(service.configure({device:'cuda',automatic}));
  assert.equal(service.checkSchedule(),false);
  clock+=4*minute;
  assert.ok(service.checkSchedule());
  assert.equal(service.checkSchedule(),false);
  assert.equal(service.start(true),false);
  assert.ok(service.status(true).queue?.automatic);
  assert.equal(service.status(true).queue?.maps.failedAt,undefined);
  children[0].emit('close',1);
  assert.equal(service.status().stage,'failed');
  assert.equal(make().status(true).queue?.maps.nextAt,clock+30*minute);
  assert.ok(service.checkSchedule());
  children[1].emit('close',1);
  assert.match(started[0],/train-generator\.ts$/);
  assert.match(started[1],/train-visual\.ts$/);
  assert.equal(make().checkSchedule(),false);
  clock+=31*minute;
  assert.ok(make().checkSchedule());
  // Simulate the parent disappearing after fork. Its attempt stays recorded.
  assert.equal(make().status(true).queue?.maps.failedAt,clock);
  assert.equal(started.length,3);
  saveTrainingCheckpoint(dir,'maps',mapTrainingKeys(dir),clock+minute);
  const restarted=make().status(true).queue!;
  assert.equal(restarted.maps.pending,0);
  assert.equal(restarted.maps.failedAt,undefined);
  assert.equal(restarted.scenery.pending,1);
});

test('where no training has ever succeeded, one that fails is not tried again by itself; a cancelled or cut short one is',t=>{
  const {dir}=setup(t);
  let clock=now;
  t.mock.method(Date,'now',()=>clock);
  const jobs:ChildProcess[]=[];
  const make=()=>new GeneratorService(dir,()=>({}),(()=>{const child=new ChildProcess();child.send=(()=>true) as ChildProcess['send'];jobs.push(child);return child;}) as never);
  const service=make(),maps=()=>make().status(true).queue!.maps;
  assert.ok(service.configure({device:'auto',automatic:cfg}));
  const due=()=>{clock+=46*minute;return service.checkSchedule();};
  service.checkSchedule();
  assert.ok(due());
  // The program ends here: the next one tries again.
  assert.equal(maps().nextAt,clock+45*minute);
  assert.ok(service.cancel());
  jobs[0].emit('close',2);
  assert.equal(maps().nextAt,clock+45*minute);
  assert.ok(due());
  saveTrainingFailure(dir,'maps',Error(TRAINING_REASONS.noPython),clock);
  jobs[1].emit('close',1);
  assert.deepEqual([maps().nextAt,maps().failure,maps().pending],[undefined,TRAINING_REASONS.noPython,3]);
  for(let i=0;i<5;i++)assert.equal(due(),false);
  assert.equal(jobs.length,2);
  // The owner starts one by hand. When it succeeds, trainings start by themselves again, also after a later failure.
  assert.ok(service.start());
  clock+=minute;
  saveTrainingCheckpoint(dir,'maps',{},clock);
  jobs[2].emit('close',0);
  assert.ok(due());
  saveTrainingFailure(dir,'maps',Error('GPU fault'),clock);
  jobs[3].emit('close',1);
  assert.equal(maps().nextAt,clock+45*minute);
});

test('legacy settings gain bounded defaults and legacy saves preserve a persisted opt-out',t=>{
  const {dir}=setup(t);
  const service=new GeneratorService(dir);
  const settings={device:'auto'};
  assert.ok(service.configure(settings));
  assert.deepEqual(service.status().automatic,defaults);
  for(const bad of [{maps:1.5},{maps:'20'},{scenery:-1},{enabled:1},{quietMinutes:0},{intervalMinutes:10081}]){
    assert.equal(validAutomaticTraining({...cfg,...bad}),false);
    assert.equal(service.configure({...settings,automatic:{...cfg,...bad}}),false);
  }
  assert.ok(service.configure({...settings,automatic:{...defaults,enabled:false}}));
  assert.ok(service.configure({...settings,device:'cpu'}));
  assert.equal(new GeneratorService(dir).status().automatic?.enabled,false);
  fs.writeFileSync(join(dir,'settings.json'),'broken');
  assert.equal(service.status().automatic?.enabled,false);
  assert.equal(service.checkSchedule(),false);
});

test('settings from the time of the extra weight and the choice of a generator stay valid',t=>{
  const {dir}=setup(t);
  fs.writeFileSync(join(dir,'settings.json'),JSON.stringify({engine:'neural',device:'cpu',automatic:{...cfg,enabled:false,qualityWeights:true}}));
  const {device,automatic}=new GeneratorService(dir).status();
  assert.deepEqual([device,automatic?.enabled,automatic?.maps],['cpu',false,cfg.maps]);
});

test('a successful manual run commits only labels read by that trainer and starts the map cooldown',t=>{
  const {dir,db}=setup(t);
  let time=now;
  t.mock.method(Date,'now',()=>time);
  const child=new ChildProcess();
  const service=new GeneratorService(dir,()=>({}),()=>child);
  assert.ok(service.configure({device:'cpu',automatic:cfg}));
  assert.ok(service.start());
  assert.equal(service.status(true).queue?.automatic,false);
  const snapshot=mapTrainingKeys(dir);
  db.exec("UPDATE training_source SET rating=2 WHERE id='a'");
  time+=minute;
  publishModel(dir,{version:1,device:'cpu',created:new Date(time).toISOString(),spatial:{version:1,hardware:'CPU',params:1,peakMiB:0,seconds:1,
    train:100,validation:8,scanned:108,used:108,excluded:0,unreadable:0,rated:0,classified:0,error:.01,baseline:.2}});
  saveTrainingCheckpoint(dir,'maps',snapshot,time);
  child.emit('close',0);
  const status=service.status(true);
  assert.equal(status.stage,'ready');
  assert.equal(status.queue?.maps.pending,1);
  assert.equal(status.queue?.maps.trainedAt,time);
  assert.equal(status.queue?.maps.failedAt,undefined);
  assert.equal(status.queue?.maps.nextAt,time+cfg.intervalMinutes*minute);
  assert.equal(service.checkSchedule(),false);
  time+=minute;
  const second=new ChildProcess();
  const retry=new GeneratorService(dir,()=>({}),()=>second);
  assert.ok(retry.start());
  second.emit('close',0); // Missing checkpoint despite the previous model on disk.
  assert.equal(retry.status().stage,'failed');
  assert.equal(retry.status(true).queue?.maps.pending,1);
});

test('a label store that is gone while its checkpoint remembers labels pauses the queue; an emptied one does not',t=>{
  const {dir,db}=setup(t);
  const schedule=new TrainingSchedule(dir,()=>({}));
  saveTrainingCheckpoint(dir,'maps',mapTrainingKeys(dir),now);
  saveTrainingCheckpoint(dir,'scenery',{tree:'label'},now);
  assert.equal(schedule.inspectQueue(cfg,undefined,now+minute).maps.pending,0);
  // The owner clears every label himself: three edits, and the queue may train on them.
  db.exec('DELETE FROM training_source; UPDATE training_state SET revision=1');
  let queue=schedule.inspectQueue(cfg,undefined,now+2*minute);
  assert.equal(queue.maps.pending,3);
  assert.ok(queue.maps.nextAt);
  // The file itself is missing (a restore that forgot it): no map is known to be excluded any
  // more, so nothing may start by itself. The scenery store was never there either.
  const lost=fs.mkdtempSync(join(tmpdir(),'sms-training-lost-'));
  t.after(()=>fs.rmSync(lost,{recursive:true,force:true}));
  for(const file of ['trained-maps.json','trained-scenery.json'])fs.copyFileSync(join(dir,file),join(lost,file));
  const restored=new TrainingSchedule(lost,()=>({}));
  queue=restored.inspectQueue(cfg,undefined,now+3*minute);
  assert.ok(queue.maps.unavailable);
  assert.equal(queue.maps.pending,0);
  assert.equal(queue.maps.nextAt,undefined);
  assert.ok(queue.scenery.unavailable);
  assert.equal(nextTraining(queue,now+500*minute),undefined);
  // Without a checkpoint there is nothing to lose: a new installation starts empty.
  fs.rmSync(join(lost,'trained-maps.json'));
  assert.equal(restored.inspectQueue(cfg,undefined,now+4*minute).maps.unavailable,undefined);
});

test('the panel says how many excluded maps each installed model still remembers, and nothing trains because of them',t=>{
  const {dir,db}=setup(t);
  // The same file under two names counts once.
  db.exec("INSERT INTO training_source VALUES('bad',26,100,6,NULL),('copy',26,100,6,NULL),('worse',43,200,6,NULL)");
  saveTrainingCheckpoint(dir,'scenery',{tree:'ok'},now);
  fs.writeFileSync(join(dir,'recognition.json'),JSON.stringify({version:3,modes:RECOGNITION_MODES.slice(0,5),items:{'1a/100':[[1,0,0,0,0],Buffer.alloc(64,1).toString('base64')]}}));
  fs.mkdirSync(join(dir,'mapgen'));
  const lineage=(...encoder:string[])=>fs.writeFileSync(join(dir,'mapgen','lineage.json'),JSON.stringify({encoder,networks:['c/128']}));
  lineage('1a/100','2b/200');
  const service=new GeneratorService(dir,()=>({tree:'ok'}));
  const status=()=>service.status(true);
  // A scenery training from before the list was kept left nothing out.
  assert.deepEqual(status().remembered,{maps:1,scenery:2,mapAi:2});
  assert.equal(status().queue?.scenery.pending,0);
  assert.equal(service.status().remembered,undefined,'only for the signed-in page');
  saveTrainingCheckpoint(dir,'scenery',{tree:'ok'},now+minute,undefined,excludedFiles(mapTrainingKeys(dir)));
  lineage();
  fs.utimesSync(join(dir,'mapgen','lineage.json'),1,1);
  assert.deepEqual(status().remembered,{maps:1,scenery:0,mapAi:0});
  assert.equal(status().queue?.scenery.pending,0);
});
