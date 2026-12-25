import { all, click, get, render, serve, settle } from './dom';
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { ChildProcess, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { GeneratorSettings } from '../src/client/components/GeneratorSettings';
import { CUT_SHORT, GeneratorService } from '../src/server/generatorService';
import { readUnfinished } from '../src/server/mapAiRun';
import { acquireTrainingLock } from '../src/server/trainingCheckpoint';
import { openStore } from '../src/server/trainingStore';
import { diskShort } from '../scripts/ai/mapgen/preflight';
import { TRAINING_REASONS } from '../src/shared/trainingReasons';
import type { GeneratorStatus } from '../src/shared/courseModel';
import type { MapAiUnfinished } from '../src/shared/mapgen/api';
import { mapAiLibrary, needsPython } from './mapAiDriver';
import { POLISH } from './helpers';
import { tempDir } from './scratch';
import { Translator, ENGLISH } from '../src/shared/i18n';

const rows=(run:string)=>fs.readFileSync(path.join(run,'dataset','maps.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line) as {key:string;stars:number;weight:number;holdout:boolean});
const journal=(run:string)=>JSON.parse(fs.readFileSync(path.join(run,'run.json'),'utf8')) as {stages:Record<string,{digest:string}>};
const after=(args:string[],name:string)=>args[args.indexOf(name)+1];

test('a training that was cut short goes on with its own library, whatever changed since, but without maps excluded since', needsPython,async()=>{
  const library=mapAiLibrary(8),{models,run,judge,keyOf}=library;
  judge(0,4,1);
  library.mark('hang');
  const first=await library.cutShort(['cpu','--clean','--stop-after','flow'],()=>readUnfinished(models)?.step?.done===18000);
  assert.deepEqual(first.map(args=>args[0]),['check.py','train_autoencoder.py','latents.py','train_flow.py']);
  const fingerprint=after(first[3],'--fingerprint'),before=rows(run),known=readUnfinished(models)!;
  assert.deepEqual([known.run,known.step,known.args],['clean',{name:'flow',done:18000,total:21600},['cpu','--clean']]);
  library.mark('hang',false);

  // No other start touches the five hours.
  const other=library.train('cpu');
  assert.deepEqual([other.status,other.started],[1,[]]);
  assert.match(other.stderr,/An unfinished training of the Map AI from \d{4}-\d\d-\d\d waits\. --resume goes on with it, --fresh throws it away/);
  assert.equal(fs.readFileSync(path.join(run,'flow.ckpt'),'utf8'),'five hours');

  // Other stars, a new map, a map that is gone, an excluded one, new pictures, another word for the device.
  const training=before.filter(row=>!row.holdout).map(row=>row.key),bad=[1,2,3,4,5,6,7].find(i=>training.includes(keyOf(i)))!;
  judge(0,5,1);
  judge(bad,null,6);
  library.addMap(20);
  fs.rmSync(library.file(bad===7?6:7));
  fs.writeFileSync(path.join(library.generator,'visual-cache','images.bin'),'new pictures');
  const further=library.train('auto','--resume','--stop-after','flow');
  assert.equal(further.status,0,further.stderr);
  assert.deepEqual(further.started,['check.py','train_flow.py']);
  assert.equal(after(further.runs[1],'--fingerprint'),fingerprint);
  assert.equal(further.runs[1][4],'auto');
  assert.match(further.stdout,/category or exclusion changed since: 2\. New ratings and maps count from the next training/);
  assert.match(further.stdout,/1 maps you excluded since this training began are left out/);
  assert.deepEqual(rows(run),before.map(row=>row.key===keyOf(bad)?{...row,weight:0}:row));
  assert.deepEqual(readUnfinished(models)!.step,{name:'objects',done:0,total:0});

  // Thrown away on request only, and then everything is made from the library of today.
  const fresh=library.train('cpu','--fresh','--stop-after','autoencoder');
  assert.deepEqual([fresh.status,fresh.started],[0,['check.py','train_autoencoder.py']]);
  assert.equal(fs.existsSync(path.join(run,'flow.pt')),false);
  assert.ok(rows(run).some(row=>row.key===keyOf(20)));
  assert.equal(rows(run).some(row=>row.key===keyOf(bad)),false);
  assert.equal(readUnfinished(models)!.run,'full');
});

test('an unfinished training is installed when it goes on, with the ratings it has seen and the maps it remembers', needsPython,()=>{
  const library=mapAiLibrary(8),{generator,models,run,judge,keyOf}=library;
  judge(0,4,1);
  assert.equal(library.train('cpu','--stop-after','flow').status,0);
  // The objects network asks for more maps than a test wants to export.
  const meta=path.join(run,'dataset','meta.json'),told=JSON.parse(fs.readFileSync(meta,'utf8'));
  fs.writeFileSync(meta,JSON.stringify({...told,heldOut:20,train:{...told.train,maps:300}}));
  const learned=rows(run).filter(row=>!row.holdout).map(row=>row.key),bad=[1,2,3,4,5,6,7].find(i=>learned.includes(keyOf(i)))!;
  judge(bad,null,6);
  const done=library.train('--resume');
  assert.equal(done.status,0,done.stderr);
  assert.deepEqual(done.started,['check.py','train_objects.py']);
  assert.equal(fs.existsSync(run),false);
  const model=JSON.parse(fs.readFileSync(path.join(models,'model.json'),'utf8')),lineage=JSON.parse(fs.readFileSync(path.join(models,'lineage.json'),'utf8'));
  // The networks had learned from it before: the panel has to say so.
  assert.equal(model.excludedLearned,1);
  assert.ok(lineage.networks.includes(keyOf(bad)));
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(generator,'trained-mapai.json'),'utf8')).keys),['arena0']);

  const none=library.train('--resume');
  assert.equal(none.status,1);
  assert.match(none.stderr,/No unfinished training of the Map AI waits/);
});

test('a training that was installed when the program ended is not installed a second time', needsPython,()=>{
  const library=mapAiLibrary(8),{root,generator,models,run,judge}=library,kept=path.join(root,'kept');
  judge(0,4,1);
  assert.equal(library.train('cpu','--stop-after','flow').status,0);
  const meta=path.join(run,'dataset','meta.json'),told=JSON.parse(fs.readFileSync(meta,'utf8'));
  fs.writeFileSync(meta,JSON.stringify({...told,heldOut:20,train:{...told.train,maps:300}}));
  assert.equal(library.train('--resume','--stop-after','objects').status,0);
  fs.cpSync(run,kept,{recursive:true});
  // Everything is learned and only the installation is missing: that waits as well, and nothing may throw it away.
  assert.deepEqual([readUnfinished(models)!.step,library.train('cpu').status],[undefined,1]);
  assert.equal(library.train('--resume').status,0);
  const model=fs.readFileSync(path.join(models,'model.json'),'utf8');
  // The program ended after model.json was written: the run folder is there as before, the note of the ratings is not.
  fs.cpSync(kept,run,{recursive:true});
  fs.rmSync(path.join(generator,'trained-mapai.json'));
  judge(1,2,1);
  const again=library.train('cpu','--resume');
  assert.deepEqual([again.status,again.started],[0,[]],again.stderr);
  assert.equal(fs.readFileSync(path.join(models,'model.json'),'utf8'),model);
  assert.deepEqual(fs.readdirSync(models).filter(name=>name.startsWith('backup-')),[]);
  assert.equal(fs.existsSync(run),false);
  const seen=JSON.parse(fs.readFileSync(path.join(generator,'trained-mapai.json'),'utf8'));
  assert.equal(seen.trainedAt,Date.parse(JSON.parse(model).created));
  assert.deepEqual(Object.keys(seen.keys),['arena0']);
});

test('a mistyped or contradicting option ends the driver before it touches anything', needsPython,()=>{
  const {run,judge,train}=mapAiLibrary(8);
  judge(0,4,1);
  assert.equal(train('cpu','--clean','--stop-after','autoencoder').status,0);
  const saved=fs.readFileSync(path.join(run,'run.json'),'utf8');
  for(const [args,reason] of [
    [['cuda','--claen'],/^Error: Unknown option --claen\. Known are auto, cpu or cuda, --fresh, --clean, /],
    [['cuda','--fresh','--flow-minutes=10'],/^Error: Unknown option --flow-minutes=10\./],
    [['cuda','clean','--fresh'],/^Error: Unknown option clean\./],
    [['--fresh','--flow-minutes'],/^Error: Missing value for --flow-minutes/],
    [['cpu','--resume','--clean'],/^Error: --clean cannot be combined with --resume: that training keeps the options it was begun with/],
    [['cpu','--resume','--continue'],/--continue cannot be combined/],
    [['cpu','--resume','--fresh'],/--fresh cannot be combined/],
    [['cpu','--resume','--flow-minutes','3'],/--flow-minutes cannot be combined/],
    [['cpu','--accept','--clean'],/--clean cannot be combined with --accept/],
  ] as const){
    const {status,stderr,started}=train(...args);
    assert.deepEqual([status,started],[1,[]],args.join(' '));
    assert.match(stderr,reason);
    assert.doesNotMatch(stderr,/\n\s+at /,'a reason and no stack trace');
  }
  assert.equal(fs.readFileSync(path.join(run,'run.json'),'utf8'),saved);
  assert.equal(train('cpu','--resume','--keep','--stop-after','autoencoder').status,0);
});

test('a second training says that the card is taken',()=>{
  const {generator,train}=mapAiLibrary(1),lock=acquireTrainingLock(generator);
  try { assert.equal(train('cpu').stderr.trim(),'Error: '+TRAINING_REASONS.cardTaken); }
  finally { lock.close(); }
});

test('the room on the disk is compared with the size of the library before anything is written',t=>{
  let free=9e9;
  t.mock.method(fs,'statfsSync',(()=>({bavail:free/4096,bsize:4096})) as never);
  assert.match(diskShort('x',13_500)!,/^The disk of the program has 9\.0 GB free, and a training of the Map AI needs 11\.8 GB\. /);
  assert.equal(diskShort('x',13_500,5e9),undefined,'what a training that goes on has written is not needed again');
  assert.equal(diskShort('x',500),undefined);
  free=2e9;
  assert.ok(diskShort('x',500));
});

test('the networks a training goes on from are tried before the hours that end with them', needsPython,()=>{
  const library=mapAiLibrary(8),{models,run,judge}=library;
  judge(0,4,1);
  assert.equal(library.train('cpu','--stop-after','flow').status,0);
  const meta=path.join(run,'dataset','meta.json'),told=JSON.parse(fs.readFileSync(meta,'utf8'));
  fs.writeFileSync(meta,JSON.stringify({...told,heldOut:20,train:{...told.train,maps:300}}));
  assert.equal(library.train('--resume').status,0);
  const further=library.train('cpu','--continue','--stop-after','flow');
  assert.equal(further.status,0,further.stderr);
  assert.deepEqual(further.started,['check.py','check.py','latents.py','train_flow.py']);
  assert.deepEqual(further.runs[1],['check.py','cpu',path.join(models,'flow.pt'),path.join(models,'objects.pt')]);
});

test('the device a training runs on is no part of what it is', needsPython,()=>{
  const {run,train}=mapAiLibrary(8);
  const digests=(device:string)=>{
    assert.equal(train(device,'--fresh','--stop-after','flow').status,0);
    return Object.values(journal(run).stages).map(stage=>stage.digest);
  };
  const cuda=digests('cuda');
  assert.equal(cuda.length,4);
  assert.deepEqual(digests('auto'),cuda);
});

const HOUR=3_600_000;
/** A generator folder with a training that got as far as the map network, and a service whose trainers are stand-ins. */
function halfway() {
  const generator=path.join(tempDir('sms-unfinished-'),'data','generator'),models=path.join(generator,'mapgen'),run=path.join(models,'run');
  fs.mkdirSync(path.join(run,'dataset'),{recursive:true});
  const db=openStore(generator);
  db.exec("INSERT INTO training_source(id,crc32,fileSize,rating,categoryId) VALUES('a',1,10,4,1),('b',2,20,NULL,6)");
  db.close();
  fs.writeFileSync(path.join(run,'dataset','meta.json'),'{}');
  fs.writeFileSync(path.join(run,'flow.ckpt'),Buffer.alloc(3000));
  fs.writeFileSync(path.join(run,'library.json'),JSON.stringify({version:1,at:'2026-12-23T20:00:00.000Z',args:['auto','--continue'],
    labelKeys:{a:'[1,10,3,1,"ctf"]',b:'[2,20,null,1,"ctf"]'}}));
  fs.writeFileSync(path.join(run,'run.json'),JSON.stringify({version:1,stages:{export:{digest:'e'},autoencoder:{digest:'a'},encode:{digest:'l'}},
    open:{name:'flow',digest:'f',done:4500,total:9000}}));
  const jobs:{args:unknown;child:ChildProcess}[]=[];
  const service=new GeneratorService(generator,()=>({}),((_url:unknown,args:unknown)=>{
    // It was never started: a real signal would go to every program of the group (Node 22 on Linux)
    const child=Object.assign(new ChildProcess(),{kill:()=>true});
    jobs.push({args,child});
    return child;
  }) as never);
  return {generator,models,run,jobs,service};
}

test('the server shows an unfinished training, starts no other one of the Map AI, and goes on or throws it away',()=>{
  const {generator,models,run,jobs,service}=halfway();
  const {bytes,...shown}=service.status(true).mapAiUnfinished!;
  assert.deepEqual(shown,{at:'2026-12-23T20:00:00.000Z',run:'continue',step:{name:'flow',done:4500,total:9000},changed:2});
  assert.ok(bytes>3000&&bytes<5000);
  assert.equal(service.status().mapAiUnfinished,undefined,'only for the signed-in owner');
  // Without a checkpoint nothing of the stage is saved, whatever it had reported.
  fs.renameSync(path.join(run,'flow.ckpt'),path.join(run,'x'));
  assert.deepEqual(service.status(true).mapAiUnfinished!.step,{name:'flow',done:0,total:0});
  fs.renameSync(path.join(run,'x'),path.join(run,'flow.ckpt'));

  for(const other of ['full','continue','clean','accept'] as const)assert.equal(service.start(false,false,true,other),false,other);
  // A training from a terminal is working on these very files.
  const elsewhere=acquireTrainingLock(generator);
  assert.equal(service.status(true).mapAiUnfinished,undefined);
  assert.equal(service.discardMapAi(),false);
  elsewhere.close();

  assert.ok(service.start(false,false,true,'resume'));
  assert.deepEqual(jobs[0].args,['auto','--resume']);
  assert.equal(service.status(true).mapAiUnfinished,undefined,'it is running');
  assert.equal(service.discardMapAi(),false);
  service.cancel();
  jobs[0].child.emit('close',2);
  assert.equal(service.status(true).mapAiFailure,undefined,'a cancel is no failure');
  assert.equal(service.status(true).mapAiUnfinished?.run,'continue');
  assert.ok(service.discardMapAi());
  assert.equal(fs.existsSync(run),false);
  assert.ok(fs.existsSync(models));
  assert.equal(service.start(false,false,true,'resume'),false);
  assert.ok(service.start(false,false,true,'clean'));
  assert.deepEqual(jobs[1].args,['auto','--clean']);
});

test('a training that ended with the program leaves a trace, one that ended by itself says its own reason',()=>{
  const {generator,service,jobs}=halfway();
  assert.equal(service.atWork(),undefined);
  assert.ok(service.start(false,false,true,'resume'));
  jobs[0].child.emit('message',{stage:'train',done:1,total:4,step:{name:'flow',done:4500,total:9000}});
  assert.match(service.atWork()!,/^the training of the Map AI, 50% through its present stage\. It can go on afterwards/);
  assert.equal(service.status(true).mapAiFailure,undefined);
  // The program ends here: nothing more is written. This is the one started next.
  const next=new GeneratorService(generator,()=>({})).status(true);
  assert.equal(next.mapAiFailure,CUT_SHORT);
  assert.notEqual(new Translator({ ...ENGLISH, id: 'pl', texts: POLISH }).finished(CUT_SHORT), CUT_SHORT);
  assert.equal(next.mapAiUnfinished?.step?.name,'flow');

  jobs[0].child.emit('close',1);
  assert.match(service.status(true).mapAiFailure!,/exit code 1/);
});

test('a training that only had to tidy up has succeeded, although its model is older than this start',()=>{
  const {models,run,service,jobs}=halfway();
  fs.writeFileSync(path.join(models,'model.json'),JSON.stringify({version:1,created:'2026-12-24T06:00:00.000Z',modes:{}}));
  assert.ok(service.start(false,false,true,'resume'));
  fs.rmSync(run,{recursive:true});
  jobs[0].child.emit('close',0);
  assert.equal(service.status(true).stage,'ready');
  assert.equal(service.status(true).mapAiFailure,undefined);
});

test('a pause is shown for as long as the paused training is there, and nothing cancels it meanwhile',t=>{
  const {generator,service,jobs}=halfway(),marker=path.join(generator,'training-paused.json');
  const pause=(at:number,...pids:number[])=>fs.writeFileSync(marker,JSON.stringify({pausedAt:(at+11_644_473_600_000)*10_000,pausedAtText:'',jobs:pids.map(pid=>({pid,started:1,name:'x'}))}));
  const ended=spawnSync(process.execPath,['-e','']).pid,since=Date.now()-1000;
  pause(since,process.pid);
  assert.equal(service.status(true).paused,undefined,'no training is there');
  assert.ok(service.start(false,false,true,'resume'));
  Object.defineProperty(jobs[0].child,'pid',{value:4711});
  // A note from before a power cut: its numbers belong to other programs.
  assert.equal(service.status(true).paused,undefined);
  assert.equal(service.status(true).cancellable,true);
  pause(since,4711);
  assert.ok(Math.abs(Date.parse(service.status(true).paused!)-since)<2);
  assert.equal(service.status(true).cancellable,false);
  assert.equal(service.cancel(),false);
  fs.rmSync(marker);
  assert.ok(service.cancel());
  jobs[0].child.emit('close',2);

  // One started in a terminal: it holds the lock, and the note names a process that lives since before the pause.
  const elsewhere=acquireTrainingLock(generator);
  t.after(()=>elsewhere.close());
  pause(since,ended,process.pid);
  assert.ok(service.status(true).paused);
  pause(since,ended);
  assert.equal(service.status(true).paused,undefined);
  pause(Date.parse('2026-01-01'),process.pid);
  assert.equal(service.status(true).paused,undefined);
});

async function panel(t:TestContext,first:Partial<GeneratorStatus>) {
  const status=(patch:Partial<GeneratorStatus>)=>({device:'auto',automatic:{enabled:false,maps:20,scenery:8,quietMinutes:3,intervalMinutes:45},
    stage:'idle',done:0,total:0,model:null,mapAi:{created:'2026-12-21T11:17:39.958Z',modes:{},maps:9,rated:1},remembered:{maps:0,scenery:0,mapAi:527},...patch});
  let now=status(first);
  const {calls,restore}=serve({'/api/admin/generator':()=>now,'/api/admin/generator/caps':{},'/api/admin/generator/train-map-ai':()=>now,
    '/api/admin/generator/discard-map-ai':()=>(now=status({}))});
  t.after(restore);
  const request=(async(endpoint:string,options?:RequestInit)=>(await fetch('/api/admin/'+endpoint,options)).json()) as Parameters<typeof GeneratorSettings>[0]['request'];
  const page=await render(createElement(GeneratorSettings,{request}));
  await settle();
  return {page,text:()=>page.box.textContent!,runs:()=>calls.filter(call=>call.path.endsWith('train-map-ai')).map(call=>call.query.get('run'))};
}
const locked=(name:string)=>(get('button',name) as HTMLButtonElement).disabled;

test('the panel offers to finish or discard an unfinished training and nothing else',async t=>{
  const unfinished:MapAiUnfinished={at:'2026-12-23T20:00:00.000Z',run:'clean',step:{name:'flow',done:5*HOUR/1000,total:6*HOUR/1000},changed:12,bytes:8.24e9};
  const {page,text,runs}=await panel(t,{mapAiUnfinished:unfinished,mapAiFailure:CUT_SHORT});
  assert.match(text(),/Unfinished training of December 23, 2026.* · Completely from scratch · map network: 300 of 360 min/);
  assert.match(text(),/changed the rating or category of 12 maps since\. That counts from the next training\. From maps you excluded since it learns nothing more/);
  assert.match(text(),/still remembers · 527/);
  for(const name of ['Train further','Completely from scratch','From scratch, the first network stays'])assert.ok(locked(name),name);
  await click(get('button','Finish it'));
  await settle();
  assert.deepEqual(runs(),['resume']);
  let answer=false;
  Object.assign(window,{confirm:()=>answer});
  await click(get('button','Discard (frees 8.2 GB)'));
  assert.equal(all('button','Finish it').length,1);
  answer=true;
  await click(get('button','Discard (frees 8.2 GB)'));
  await settle();
  assert.equal(all('button','Finish it').length,0);
  // Then every way to train is open again.
  for(const name of ['Train further','Completely from scratch','From scratch, the first network stays']){
    assert.equal(locked(name),false);
    await click(get('button',name));
    await settle();
  }
  assert.deepEqual(runs(),['resume','continue','clean','full']);
  await page.close();
});

test('the panel says since when a training is paused instead of a percentage, and offers no cancel',async t=>{
  const {page,text}=await panel(t,{trainingMapAi:true,stage:'train',step:{name:'flow',done:30,total:180},cancellable:false,paused:'2026-12-23T22:10:00.000Z'});
  assert.match(text(),/The training is paused since 12\/23\/26, .*pause-training\.ps1 with -Resume/);
  assert.doesNotMatch(text(),/17%/);
  assert.equal(all('button','Cancel training').length,0);
  await page.close();
});
