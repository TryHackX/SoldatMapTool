import { all, click, get, press, render, serve, settle } from './dom';
import test from 'node:test';
import assert from 'node:assert/strict';
import { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { createElement } from 'react';
import express from 'express';
import sharp from 'sharp';
import { staysHeldOut } from '../scripts/ai/mapgen/lineage';
import { clearlyMost, keepsLesson } from '../scripts/ai/mapgen/compare';
import { completeSet, installFrom, keepWaiting, lessonFile, waitingDir } from '../scripts/ai/mapgen/publish';
import { pairsToDraw } from '../scripts/ai/mapgen/side-by-side';
import { GeneratorSettings } from '../src/client/components/GeneratorSettings';
import { createAdminRouter } from '../src/server/adminRouter';
import { CorrectedDrawings } from '../src/server/correctedDrawings';
import { GeneratorService } from '../src/server/generatorService';
import { KeptDrawings } from '../src/server/keptDrawings';
import { TSX_ARGS } from '../src/server/platform';
import { readOther, readUnfinished, readWaiting, repairInstall } from '../src/server/mapAiRun';
import type { GeneratorStatus } from '../src/shared/courseModel';
import type { MapAiMode, MapAiModelInfo, MapAiWaiting } from '../src/shared/mapgen/api';
import { makeQuadPolys } from '../src/shared/emptyMap';
import { parsePmsSummary } from '../src/shared/pmsParser';
import { mulberry32 } from '../src/shared/random';
import { mapAiLibrary, needsPython, runNode } from './mapAiDriver';
import { tempDir } from './scratch';

const described=(dir:string)=>JSON.parse(fs.readFileSync(path.join(dir,'model.json'),'utf8')) as MapAiModelInfo;
const seen=(generator:string)=>Object.keys(JSON.parse(fs.readFileSync(path.join(generator,'trained-mapai.json'),'utf8')).keys).sort();

test('when the time is short there are fewer drawings of every mode, and no mode is left out',()=>{
  const pairs=pairsToDraw({climb:24,ctf:3000,db:23,rscs:146});
  assert.equal(pairs.length,18);
  assert.deepEqual(pairs.slice(0,4).map(({mode,seed})=>mode+seed),['ctf1','rscs1','climb1','ctf2']);
});

test('a finished Map AI waits with drawings of both models until the owner takes it, and the old one can come back', needsPython,async()=>{
  const library=mapAiLibrary(8),{generator,models,run,judge,drawn}=library;
  for(let i=0;i<6;i++)judge(i,4,1);
  assert.equal(library.trainAll().status,0);
  const old=described(models).created;
  assert.deepEqual(drawn(),[],'the first model has nothing to be compared with');
  judge(6,5,1);

  const second=library.trainAll('--continue');
  assert.equal(second.status,0,second.stderr);
  assert.match(second.stdout,/The new Map AI is finished and waits beside the installed one/);
  assert.equal(described(models).created,old,'nothing is installed by itself');
  assert.equal(fs.existsSync(run),false);
  // Both drew the same: six seeds of each mode with enough maps, those of CTF on his rated maps.
  const waiting=readWaiting(models)!,of=(side:string)=>drawn().filter(row=>row[0]===side).map(row=>row.slice(1));
  assert.ok(waiting.created>old);
  assert.equal(waiting.pairs.length,12);
  assert.deepEqual(of('new'),of('old'));
  assert.deepEqual(of('old').map(([mode,seed])=>mode+' '+seed),waiting.pairs.map(pair=>pair.mode+' '+pair.seed));
  assert.ok(waiting.pairs.every(pair=>pair.mode==='ctf'?/^arena\d$/.test(pair.layoutOf!):pair.layoutOf===undefined));
  const picture=async(side:string)=>(await sharp(path.join(waitingDir(models),'question',`ctf-1-${side}.jpg`)).stats()).channels[0].mean;
  assert.ok(await picture('new')>await picture('old')+20,'each picture is of its own model');

  // Another start asks first, and an answer does not mix with a training.
  const other=library.train('cpu','--clean');
  assert.equal(other.status,1);
  assert.match(other.stderr,/A finished Map AI waits for your decision\. --install takes it, --decline keeps the installed one\. With --beside/);
  assert.match(library.train('--swap').stderr,/A finished Map AI waits for your decision/);
  assert.match(library.train('--install','--clean').stderr,/--clean cannot be combined with --install/);
  assert.ok(completeSet(waitingDir(models),true));

  const taken=library.train('--install');
  assert.equal(taken.status,0,taken.stderr);
  assert.deepEqual(taken.started,[]);
  assert.equal(described(models).created,waiting.created);
  assert.equal(seen(generator).length,7);
  assert.equal(readWaiting(models),undefined);
  assert.deepEqual([readOther(models)!.created,readOther(models)!.newer],[old,false]);
  assert.match(library.train('--install').stderr,/No finished Map AI waits/);

  assert.equal(library.train('--swap').status,0);
  assert.equal(described(models).created,old);
  assert.equal(seen(generator).length,6,'with the ratings that model has seen');
  assert.deepEqual([readOther(models)!.created,readOther(models)!.newer],[waiting.created,true]);
  assert.ok(completeSet(models,true));
});

test('the drawings go on where they were cut short', needsPython,async()=>{
  const library=mapAiLibrary(8),{models,run,judge,drawn}=library;
  judge(0,4,1);
  assert.equal(library.trainAll().status,0);
  library.mark('slow');
  assert.equal(library.train('cpu','--stop-after','flow').status,0);
  const meta=path.join(run,'dataset','meta.json'),told=JSON.parse(fs.readFileSync(meta,'utf8'));
  fs.writeFileSync(meta,JSON.stringify({...told,heldOut:20,train:{...told.train,maps:300,byMode:{ctf:200}}}));
  const pictures=()=>fs.existsSync(path.join(run,'question'))?fs.readdirSync(path.join(run,'question')).filter(name=>name.endsWith('.jpg')):[];
  await library.cutShort(['--resume'],()=>pictures().length>=3);
  assert.equal(readWaiting(models),undefined);
  assert.equal(readUnfinished(models)!.step,undefined,'everything is trained');
  const before=drawn().length;
  assert.equal(library.train('--resume').status,0);
  assert.equal(readWaiting(models)!.pairs.length,6);
  assert.ok(drawn().length-before<=12-3,'what was drawn is not drawn again');
});

test('a Map AI that could not draw waits all the same, takes the place of an earlier one, and is no question where he wants none', needsPython,()=>{
  const library=mapAiLibrary(8),{models,judge}=library;
  judge(0,4,1);
  library.mark('no-drawing');
  for(let i=0;i<2;i++)assert.equal(library.trainAll().status,0);
  const first=readWaiting(models)!.created;
  assert.equal(library.trainAll('--beside').status,0);
  assert.ok(readWaiting(models)!.created>first);
  assert.deepEqual(readWaiting(models)!.pairs,[]);
  assert.ok(completeSet(waitingDir(models),true));
  assert.equal(library.train('--decline').status,0);
  assert.equal(readWaiting(models),undefined);
  assert.equal(readOther(models)!.newer,true);

  // The owner wants no question any more.
  fs.writeFileSync(path.join(library.generator,'settings.json'),JSON.stringify({device:'cpu',installMapAi:true}));
  const installed=described(models).created;
  assert.equal(library.trainAll().status,0);
  assert.ok(described(models).created>installed);
  assert.deepEqual([readWaiting(models),readOther(models)],[undefined,{created:installed,hours:readOther(models)!.hours,newer:false}]);
});

test('extra lessons are given only where they can be judged, and stay only when they help', needsPython,async()=>{
  const library=mapAiLibrary(32),{models,judge,keyOf}=library,lineage=path.join(models,'lineage.json');
  // Ledges of their own height and depth: maps that look alike would all be on one side of the split.
  const random=mulberry32(1);
  for(let i=0;i<32;i++){
    library.addMap(i,Array.from({length:9},(_,k)=>k*90).flatMap(x=>{const top=Math.round(random()*600);return makeQuadPolys(x,top,x+90,top+30+Math.round(random()*250));}));
    judge(i,null,1);
  }
  assert.equal(library.trainAll().status,0);
  // Of so few maps none is held out by itself: those that stay it once they are are told to be.
  const keys=Array.from({length:32},(_,i)=>keyOf(i)),held=keys.filter(staysHeldOut).slice(0,4),known=keys.filter(key=>!held.includes(key));
  assert.ok(held.length>=3,'the made-up maps leave '+held.length);
  fs.writeFileSync(lineage,JSON.stringify({...JSON.parse(fs.readFileSync(lineage,'utf8')),encoder:known,networks:known.slice(1),held}));
  const {files:_,...about}=described(models) as MapAiModelInfo&{files:object};
  fs.writeFileSync(path.join(models,'model.json'),JSON.stringify(about));

  const few=library.train('cpu','--focus','ctf');
  assert.equal(few.status,1);
  assert.match(few.stderr,/the Map AI is tested on [34] of its maps, and it takes 25\./);
  assert.equal(readUnfinished(models),undefined,'nothing is left of it');
  assert.match(library.train('cpu','--focus','sheep').stderr,/--focus takes one of the modes ctf, /);
  assert.match(library.train('cpu','--focus','ctf','--clean').stderr,/--clean cannot be combined with --focus/);

  // As in a rehearsal, a handful of test maps is enough here.
  library.env.SMS_REHEARSAL='1';
  const nothing=library.train('cpu','--focus','ctf');
  assert.equal(nothing.status,0,nothing.stderr);
  assert.deepEqual(nothing.started,['check.py','check.py','latents.py','train_flow.py']);
  const told=nothing.runs[3],after=(name:string)=>told[told.indexOf(name)+1];
  assert.deepEqual([after('--focus'),after('--minutes'),after('--init'),told.includes('--lesson')],['ctf','20',path.join(models,'flow.pt'),false]);
  assert.deepEqual([described(models).lessons,described(models).tried!.ctf!.now],[undefined,.399]);
  assert.equal(fs.existsSync(path.join(models,lessonFile('ctf'))),false);

  library.mark('good-lesson');
  assert.equal(library.train('cpu','--focus','ctf').status,0);
  assert.deepEqual([described(models).lessons!.ctf!.now,described(models).tried],[.36,{}]);
  assert.ok(completeSet(models,true));
  assert.equal(fs.existsSync(library.run),false);
  assert.deepEqual(JSON.parse(fs.readFileSync(lineage,'utf8')).lessons,{ctf:[known[0]]},'the one map the shared networks do not know');
  // Lessons in the same mode again have to beat these.
  const again=library.train('cpu','--focus','ctf').runs.at(-1)!;
  assert.equal(again[again.indexOf('--lesson')+1],path.join(models,lessonFile('ctf')));

  // From what he corrected in drawings of the Map AI. Such a map is in no other training.
  library.mark('good-lesson',false);
  const none=library.train('cpu','--focus','corrections');
  assert.equal(none.status,1);
  assert.match(none.stderr,/A lesson from your corrections takes 4 drawings of the Map AI .* There are 0\./);
  const kept=new KeptDrawings(path.join(library.root,'last')),corrected=new CorrectedDrawings(library.generator);
  for(let i=32;i<36;i++){
    const ground=makeQuadPolys(0,1000+i,2000,1200);
    library.addMap(i,[...ground,...makeQuadPolys(10*i,500,10*i+200,600)]);
    corrected.grounds.note(fs.readFileSync(library.file(i)));
    const file={fullPath:library.file(i),ground:parsePmsSummary(fs.readFileSync(library.file(i))).ground},keep=corrected.saving({file});
    library.addMap(i,[...ground,...makeQuadPolys(10*i,500,10*i+240,600)]);
    keep('arena'+i,fs.readFileSync(library.file(i)),kept);
  }
  // Cut short, and one of the maps is excluded before it goes on.
  library.mark('hang');
  await library.cutShort(['cpu','--focus','corrections'],()=>fs.existsSync(path.join(library.run,'lesson.ckpt')));
  library.mark('hang',false);
  assert.equal(readUnfinished(models)!.lesson,'corrections');
  const table=path.join(library.run,'pairs','maps.jsonl'),pairRows=()=>fs.readFileSync(table,'utf8').trim().split('\n').map(line=>JSON.parse(line) as {map:string;holdout:boolean;weight:number});
  const before=pairRows(),out=before.find(row=>!row.holdout)!.map,at=[32,33,34,35].find(i=>library.keyOf(i)===out)!;
  library.judge(at,null,6);
  const further=library.train('--resume','--keep');
  assert.equal(further.status,0,further.stderr);
  assert.match(further.stdout,/1 corrected drawings whose maps you excluded since are left out/);
  assert.deepEqual(pairRows(),before.map(row=>row.map===out?{...row,weight:0}:row));
  library.judge(at,null,1);
  const chance=library.train('cpu','--focus','corrections','--fresh');
  assert.equal(chance.status,0,chance.stderr);
  assert.deepEqual(chance.started,['check.py','check.py','latents.py','latents.py','train_flow.py']);
  const lesson=chance.runs[4],pairs=path.join(library.run,'pairs');
  assert.deepEqual(chance.runs[3].slice(1,4),[pairs,path.join(library.run,'autoencoder.pt'),path.join(pairs,'latents')]);
  assert.deepEqual(lesson.slice(lesson.indexOf('--pairs')+1,lesson.indexOf('--pairs')+3),[pairs,path.join(pairs,'latents')]);
  assert.match(chance.stdout,/8 of them better, 9 needed; .* They brought too little/);
  assert.deepEqual([Object.keys(described(models).lessons!),Object.keys(described(models).tried!)],[['ctf'],['corrections']]);
  library.mark('good-lesson');
  assert.equal(library.train('cpu','--focus','corrections').status,0);
  assert.deepEqual([described(models).lessons!.corrections!.now,fs.existsSync(path.join(models,'flow-corrections.pt'))],[.45,true]);
  assert.ok(JSON.parse(fs.readFileSync(lineage,'utf8')).lessons.corrections.includes(keyOf(33)),'he can see that it remembers the map when he excludes it');
});

test('a lesson is kept only when it helps on more pairs than chance would',()=>{
  assert.deepEqual([4,10,12,20,40].map(clearlyMost),[5,9,10,15,26]);
  const report={mode:'corrections' as const,maps:10,shared:.5,now:.49,better:9,others:{shared:.4,now:.4}};
  assert.ok(keepsLesson(report));
  for(const worse of [{better:8},{now:.5},{others:{shared:.4,now:.41}},{earlier:.48}])assert.ok(!keepsLesson({...report,...worse}),JSON.stringify(worse));
});

const NAMES=['autoencoder.pt','flow.pt','objects.pt'],lineageOf=(tag:string)=>JSON.stringify({version:1,encoder:[tag],networks:[tag],held:[],mean:[0],std:[1],empty:[0]});
/** A generator folder with an installed model and a finished one that waits, made without a training. */
function ready() {
  const generator=path.join(tempDir('sms-waiting-'),'data','generator'),models=path.join(generator,'mapgen'),run=path.join(models,'run');
  fs.mkdirSync(path.join(run,'question'),{recursive:true});
  for(const name of NAMES){fs.writeFileSync(path.join(models,name),'old '+name);fs.writeFileSync(path.join(run,name),'new '+name);}
  fs.writeFileSync(path.join(models,'lineage.json'),lineageOf('old'));
  fs.writeFileSync(path.join(models,'model.json'),JSON.stringify({version:1,created:'2026-12-21T11:17:39.958Z',modes:{ctf:{maps:900,liked:1}},maps:900,rated:1}));
  fs.writeFileSync(path.join(run,'question','decision.json'),JSON.stringify({worse:['terrain'],pairs:[{mode:'ctf',seed:1}]}));
  fs.writeFileSync(path.join(run,'question','ctf-1-old.jpg'),'the old one');
  keepWaiting(models,{sources:Object.fromEntries(NAMES.map(name=>[name,path.join(run,name)])),lineage:Buffer.from(lineageOf('new')),
    info:{version:1,created:'2026-12-27T06:00:00.000Z',modes:{ctf:{maps:1000,liked:2}},maps:1000,rated:2,hours:21},
    snapshot:Buffer.from('{"trainedAt":1,"keys":{}}'),question:path.join(run,'question')});
  fs.rmSync(run,{recursive:true});
  const jobs:{args:unknown;child:ChildProcess}[]=[];
  const service=new GeneratorService(generator,()=>({}),((_url:unknown,args:unknown)=>{
    // It was never started: a real signal would go to every program of the group (Node 22 on Linux)
    const child=Object.assign(new ChildProcess(),{kill:()=>true});
    jobs.push({args,child});
    return child;
  }) as never);
  return {generator,models,run,jobs,service};
}

test('the server starts another training beside a waiting model only when asked to, and keeps the one that is not taken',()=>{
  const {models,run,jobs,service}=ready();
  assert.deepEqual(service.status(true).mapAiWaiting,{created:'2026-12-27T06:00:00.000Z',hours:21,curves:undefined,compared:{},worse:['terrain'],pairs:[{mode:'ctf',seed:1}]});
  assert.equal(service.status().mapAiWaiting,undefined,'only for the signed-in owner');
  for(const job of ['full','continue','clean','resume','accept','swap'] as const)assert.equal(service.start(false,false,true,job),false,job);
  assert.equal(service.start(false,false,true,'lesson',{mode:'ctf'}),false);
  assert.ok(service.start(false,false,true,'clean',{beside:true}));
  assert.deepEqual(jobs[0].args,['auto','--clean','--beside']);
  assert.equal(service.declineMapAi(),false,'not while something runs');
  jobs[0].child.emit('close',1);
  assert.ok(readWaiting(models),'it survives a training that failed');

  // One that was stopped has to be finished or thrown away before the installed model changes.
  fs.mkdirSync(path.join(run,'dataset'),{recursive:true});
  fs.writeFileSync(path.join(run,'dataset','meta.json'),'{}');
  fs.writeFileSync(path.join(run,'library.json'),JSON.stringify({version:1,at:'2026-12-28T20:00:00.000Z',args:['auto','--focus','ctf'],labelKeys:{}}));
  fs.writeFileSync(path.join(run,'run.json'),JSON.stringify({version:1,stages:{export:{},autoencoder:{},encode:{}},open:{name:'lesson'}}));
  assert.deepEqual([service.status(true).mapAiUnfinished!.lesson,service.status(true).mapAiUnfinished!.step],['ctf',{name:'lesson',done:0,total:0}]);
  assert.equal(service.start(false,false,true,'install'),false);
  assert.ok(service.discardMapAi());
  assert.ok(service.start(false,false,true,'install'));
  assert.deepEqual([jobs[1].args,service.status(true).step?.name,service.cancel()],[['auto','--install'],'install',false]);
  jobs[1].child.emit('close',0);

  assert.ok(service.declineMapAi());
  assert.deepEqual([service.status(true).mapAiWaiting,service.status(true).mapAiOther],[undefined,{created:'2026-12-27T06:00:00.000Z',hours:21,newer:true}]);
  assert.equal(fs.readFileSync(path.join(models,'flow.pt'),'utf8'),'old flow.pt');
  assert.equal(service.declineMapAi(),false);
  assert.ok(service.start(false,false,true,'swap'));
  jobs[2].child.emit('close',0);
  assert.ok(service.start(false,false,true,'lesson',{mode:'climb'}));
  assert.deepEqual([jobs[2].args,jobs[3].args],[['auto','--swap'],['auto','--focus','climb']]);
});

test('an installation that ended before its last step is finished at the next start, and the question does not come again',()=>{
  const {generator,models}=ready(),kept=path.join(generator,'kept');
  fs.writeFileSync(path.join(generator,'trained-mapai.json'),'{"trainedAt":0,"keys":{"old":""}}');
  fs.cpSync(waitingDir(models),kept,{recursive:true});
  installFrom(models,waitingDir(models),()=>undefined);
  // As it was right after the networks had been put in place.
  const backup=path.join(models,fs.readdirSync(models).find(name=>name.startsWith('backup-'))!);
  fs.renameSync(path.join(backup,'trained-mapai.json'),path.join(generator,'trained-mapai.json'));
  fs.renameSync(kept,waitingDir(models));
  repairInstall(generator);
  assert.equal(readWaiting(models),undefined);
  assert.equal(readOther(models)!.created,'2026-12-21T11:17:39.958Z');
  assert.deepEqual(seen(generator),[]);
  assert.match(fs.readFileSync(path.join(backup,'trained-mapai.json'),'utf8'),/old/);
});

test('from the command line no model is installed over one with a replaced file',()=>{
  const {generator,models}=ready(),root=path.resolve(generator,'..','..'),file=path.join(models,'model.json');
  // Somebody has put another map network there: it exists only once and must not be lost.
  fs.writeFileSync(file,JSON.stringify({...described(models),files:{'flow.pt':{bytes:3,sha256:'x'}}}));
  const over=runNode([...TSX_ARGS,path.resolve('scripts/ai/train-mapgen.ts'),'--install'],
    {cwd:root,env:{...process.env,NODE_NO_WARNINGS:'1',TSX_TSCONFIG_PATH:path.resolve('tsconfig.json')}});
  assert.equal(over.status,1);
  assert.match(over.stderr,/flow\.pt in data\/generator\/mapgen is not the file that model\.json describes/);
  assert.equal(fs.readFileSync(path.join(models,'flow.pt'),'utf8'),'old flow.pt');
  assert.ok(readWaiting(models));
});

test('the pictures and the answers are for the signed-in owner, and no other file is handed out',async t=>{
  const {generator}=ready();
  const app=express();
  app.use('/api/admin',createAdminRouter(path.join(generator,'..','admin')));
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(done=>{server.close(done);}));
  const base='http://127.0.0.1:'+(server.address() as AddressInfo).port+'/api/admin/',login=JSON.stringify({login:'test',password:randomUUID()});
  const post=(route:string,cookie='',body?:string)=>fetch(base+route,{method:'POST',headers:{cookie,'Content-Type':'application/json'},body});
  assert.equal((await fetch(base+'generator/pair/ctf-1-old.jpg')).status,401);
  assert.equal((await post('generator/decline-map-ai')).status,401);
  const cookie=(await post('setup','',login)).headers.getSetCookie()[0].split(';')[0];
  const picture=await fetch(base+'generator/pair/ctf-1-old.jpg?of=x',{headers:{cookie}});
  assert.deepEqual([picture.headers.get('content-type'),await picture.text()],['image/jpeg','the old one']);
  for(const name of ['ctf-1-new.jpg','decision.json','..%2f..%2fmodel.json'])assert.equal((await fetch(base+'generator/pair/'+name,{headers:{cookie}})).status,404,name);
  assert.deepEqual([(await post('generator/train-map-ai?run=lesson',cookie)).status,(await post('generator/train-map-ai?run=clean',cookie)).status,
    (await post('generator/drop-lesson?mode=ctf',cookie)).status,(await post('generator/drop-lesson',cookie)).status],[400,409,409,400]);
  const answer=await post('generator/decline-map-ai',cookie);
  assert.deepEqual([answer.status,(await answer.json()).mapAiOther.newer],[200,true]);
});

const compared={terrain:{maps:692,installed:.44,now:.427,modes:{ctf:{maps:131,installed:.44,now:.46},rscs:{maps:5,installed:.4,now:.36}}},scenery:{maps:600,installed:1.33,now:1.33}};
const waiting:MapAiWaiting={created:'2026-12-27T06:00:00.000Z',hours:21,worse:[],compared,
  pairs:[{mode:'ctf',seed:1,layoutOf:'ctf_Ash'},{mode:'rscs',seed:1},{mode:'ctf',seed:2}]};
const model={created:'2026-12-21T11:17:39.958Z',modes:{ctf:{maps:900,liked:1},climb:{maps:1200,liked:3},htf:{maps:170,liked:1}},maps:900,rated:1,
  scores:{kind:.99,edge:.98,overlap:.99,colour:.03,flow:.41,objects:1.3}};
async function panel(patch:Partial<GeneratorStatus>) {
  const now={device:'auto',automatic:{enabled:false,maps:20,scenery:8,quietMinutes:3,intervalMinutes:45},installMapAi:false,
    stage:'idle',done:0,total:0,model:null,mapAi:model,...patch};
  const answer=()=>now,routes=['','/train-map-ai','/decline-map-ai','/drop-lesson'].map(name=>['/api/admin/generator'+name,answer] as const);
  const {calls,restore}=serve(Object.fromEntries(routes));
  const request=(async(endpoint:string,options?:RequestInit)=>(await fetch('/api/admin/'+endpoint,options)).json()) as Parameters<typeof GeneratorSettings>[0]['request'];
  const page=await render(createElement(GeneratorSettings,{request}));
  await settle();
  return {text:()=>page.box.textContent!,close:async()=>{await page.close();restore();},
    sent:()=>calls.filter(call=>call.method==='POST'&&call.path!=='/api/admin/generator').map(call=>call.path.split('/').at(-1)+'?'+call.query)};
}

test('the panel shows old and new side by side and asks which one stays',async()=>{
  const {text,sent,close}=await panel({mapAiWaiting:waiting});
  assert.match(text(),/You decide which one draws from now on/);
  assert.match(text(),/Terrain 3% better, scenery the same · measured on 692 maps neither learned from/);
  assert.match(text(),/Terrain 5% worse · measured on 131 maps/);
  assert.doesNotMatch(text(),/came out clearly worse/);
  const pictures=()=>[...document.querySelectorAll('img')].map(img=>img.getAttribute('src')!.replace(/^.*pair\/|\?.*$/g,''));
  assert.deepEqual(pictures(),['ctf-1-old.jpg','ctf-1-new.jpg','ctf-2-old.jpg','ctf-2-new.jpg']);
  await click(get('button','RSCS · Counter-Strike'));
  assert.deepEqual(pictures(),['rscs-1-old.jpg','rscs-1-new.jpg']);
  // Few test maps: the row and the line are grey.
  assert.ok([...document.querySelectorAll('tr')].find(row=>row.textContent!.startsWith('RSCS'))!.className.includes('text-zinc-500'));

  await click(get('button','CTF · Capture the Flag'));
  await click(get('button',/seed 1 · layout of ctf_Ash/));
  const shown=()=>[...document.querySelectorAll('[role=dialog] img')].map(img=>/pair\/(.*)\?/.exec(img.getAttribute('src')!)![1]);
  assert.deepEqual(shown(),['ctf-1-old.jpg','ctf-1-new.jpg']);
  await press('ArrowLeft');
  assert.deepEqual(shown(),['ctf-2-old.jpg','ctf-2-new.jpg']);
  await press('Escape');
  assert.deepEqual(shown(),[]);

  let answer=false;
  const asked:string[]=[];
  Object.assign(window,{confirm:(question:string)=>{asked.push(question);return answer;}});
  await click(get('button','Train further'));
  assert.deepEqual([asked.length,sent()],[1,[]]);
  assert.match(asked[0],/still waits for your decision/);
  answer=true;
  await click(get('button','Train further'));
  await settle();
  await click(get('button','Install the new one'));
  await settle();
  await click(get('button','Keep the old one'));
  await settle();
  assert.deepEqual(sent(),['train-map-ai?run=continue&beside=1','train-map-ai?run=install','decline-map-ai?']);
  await close();
});

test('the panel offers extra lessons where they can be judged, says what they brought, and puts the other model back',async()=>{
  const at='2026-12-27T06:00:00.000Z',tested={ctf:{maps:131,terrain:.41,scenery:1.3},climb:{maps:240,terrain:.4},rscs:{maps:5,terrain:.4}} satisfies Partial<Record<MapAiMode,object>>;
  const {text,sent,close}=await panel({mapAiOther:{created:at,newer:true},mapAi:{...model,tested,
    lessons:{ctf:{at,maps:131,shared:.4,now:.388}},tried:{climb:{at,maps:240,shared:.4,now:.399}}}});
  assert.match(text(),/taught on December 27, 2026[^:]*:\d\d.*: 3% better/);
  assert.match(text(),/The lessons of December 27, 2026.* brought too little: the same\./);
  assert.equal(all('button',/^Teach/).length,2,'five test maps of RSCS are too few');
  assert.match(text(),/RSCS · Counter-Strike50\.400–|RSCS · Counter-Strike5\D*0\.400–/);
  await click(get('button','Teach Climb'));
  await settle();
  await click(get('button','Draw without the lessons'));
  await settle();
  await click(get('button','Install the newer one after all'));
  await settle();
  assert.deepEqual(sent(),['train-map-ai?run=lesson&mode=climb','drop-lesson?mode=ctf','train-map-ai?run=swap']);
  await close();

  // His corrections: a number until there are enough of them, then a lesson of their own.
  const few=await panel({mapAiCorrections:7});
  assert.match(few.text(),/Corrections: 7 maps\. From 40 on a lesson of its own can be made of them\./);
  assert.equal(all('button','Teach your corrections').length,0);
  await few.close();
  const enough=await panel({mapAiCorrections:41,mapAi:{...model,tested,lessons:{corrections:{at,maps:11,shared:.5,now:.45}}}});
  assert.match(enough.text(),/Corrections: 41 maps\. A lesson of its own can be made of them\..*Your correctionstaught on December 27, 2026[^:]*:\d\d.*: 10% better/);
  await click(get('button','Teach your corrections'));
  await settle();
  await click(get('button','Draw without the lessons'));
  await settle();
  assert.deepEqual(enough.sent(),['train-map-ai?run=lesson&mode=corrections','drop-lesson?mode=corrections']);
  await enough.close();

  // A model from before its test maps were counted: one map in twenty.
  const early=await panel({});
  assert.equal(all('button',/^Teach/).length,2);
  await early.close();
});
