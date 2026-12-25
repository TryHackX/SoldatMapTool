import { all, click, get, render, serve, settle } from './dom';
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { ChildProcess, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createElement } from 'react';
import express from 'express';
import { comparisonLines, judgeAutoencoder, judgeNetworks, type NetworkReport } from '../scripts/ai/mapgen/compare';
import { GeneratorSettings } from '../src/client/components/GeneratorSettings';
import { createAdminRouter } from '../src/server/adminRouter';
import { GeneratorService } from '../src/server/generatorService';
import { readRefused, readUnfinished } from '../src/server/mapAiRun';
import { TSX_ARGS } from '../src/server/platform';
import { readTrainingFailure } from '../src/server/trainingCheckpoint';
import { TRAINING_REASONS } from '../src/shared/trainingReasons';
import type { MapAiRefused } from '../src/shared/mapgen/api';
import { mapAiLibrary } from './mapAiDriver';

const report=(installed:number,now:number,continued=false):NetworkReport=>({continued,compared:{maps:692,
  installed:{loss:installed,perMode:{ctf:{loss:installed,maps:131},htf:{loss:.4,maps:14}}},now:{loss:now,perMode:{ctf:{loss:now,maps:131}}}}});

test('a new network is judged by what the installed one scores on the same maps, not by the number stored with it',()=>{
  // The installed network has 0.4111 stored with it, measured on other maps. On those of today it has 0.4383.
  assert.deepEqual(judgeNetworks(report(.4383,.44),report(1.50,1.52)).worse,[]);
  assert.deepEqual(judgeNetworks(report(.4383,.47),report(1.50,1.52)).worse,['terrain']);
  assert.deepEqual(judgeNetworks(report(.4383,.44),report(1.33,1.39)).worse,['scenery']);
  // A network that trained on keeps what it started from: it is never refused.
  assert.deepEqual(judgeNetworks(report(.4383,.47,true),report(1.33,1.39,true)).worse,[]);
  // Networks of another autoencoder read other latents and have nothing to be compared with.
  assert.deepEqual(judgeNetworks({compared:null},{compared:null}),{compared:{},worse:[]});
  const {compared}=judgeNetworks(report(.4383,.44),report(1.5,1.4));
  assert.deepEqual(compared.terrain,{maps:692,installed:.4383,now:.44,modes:{ctf:{maps:131,installed:.4383,now:.44}}});
  assert.deepEqual(comparisonLines({terrain:compared.terrain}),['Installed → new, terrain: 0.4383 → 0.4400 (692), ctf 0.4383 → 0.4400 (131)']);
});

test('a new autoencoder is refused only on enough maps that the installed one never saw',()=>{
  const both=(maps:number,edge:number,colour:number)=>judgeAutoencoder({compared:{maps,installed:{edge:.98,colour:.033},now:{edge,colour}}});
  assert.deepEqual(both(150,.975,.037).worse,[]);
  assert.deepEqual(both(150,.96,.033).worse,['outlines']);
  assert.deepEqual(both(150,.98,.039).worse,['colours']);
  assert.deepEqual(both(60,.9,.08).worse,[]);
  assert.equal(both(60,.9,.08).compared.colours?.maps,60);
  assert.deepEqual(judgeAutoencoder({}),{compared:{},worse:[]});
});

const SET=['autoencoder.pt','flow.pt','objects.pt'],AT=Date.parse('2026-12-22T06:00:00Z');
const lineage=(tag:string)=>({version:1,encoder:[tag],networks:[tag],held:[],mean:[0],std:[1],empty:[0]});
/** A data folder with an installed Map AI ("old") and a finished one ("new") that waits for a decision. */
function waits(t:TestContext,stage:MapAiRefused['stage']='publish',at=new Date(AT).toISOString()) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'sms-refused-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const generator=path.join(root,'data','generator'),models=path.join(generator,'mapgen'),run=path.join(models,'run');
  fs.mkdirSync(path.join(run,'latents'),{recursive:true});
  for(const name of SET){fs.writeFileSync(path.join(models,name),'old '+name);fs.writeFileSync(path.join(run,name),'new '+name);}
  fs.writeFileSync(path.join(models,'lineage.json'),JSON.stringify(lineage('old')));
  fs.writeFileSync(path.join(models,'model.json'),JSON.stringify({version:1,created:'2026-12-21T11:17:39.958Z',modes:{ctf:{maps:9,liked:1}},maps:9,rated:1}));
  fs.writeFileSync(path.join(run,'latents','latents.bin'),'x');
  const compared={terrain:{maps:692,installed:.44,now:.47,modes:{ctf:{maps:131,installed:.44,now:.43},rscs:{maps:5,installed:.4,now:.4}}},scenery:{maps:600,installed:1.33,now:1.4}};
  fs.writeFileSync(path.join(run,'refused.json'),JSON.stringify({version:1,at,stage,worse:['terrain','scenery'],compared,args:['auto']}));
  fs.writeFileSync(path.join(run,'ready.json'),JSON.stringify({at:AT,lineage:lineage('new'),labelKeys:{a:'[1,2,4,null,null]'},
    info:{version:1,created:at,modes:{ctf:{maps:12,liked:2}},maps:12,rated:3,compared,scores:{flow:.47}}}));
  return {root,generator,models,run,compared};
}
const drive=(root:string,args:string[],env:NodeJS.ProcessEnv={})=>spawnSync(process.execPath,[...TSX_ARGS,path.resolve('scripts/ai/train-mapgen.ts'),...args],
  {cwd:root,encoding:'utf8',timeout:60_000,env:{...process.env,NODE_NO_WARNINGS:'1',TSX_TSCONFIG_PATH:path.resolve('tsconfig.json'),...env}});

test('a training that waits is installed as it is with --accept, and no other start touches it',t=>{
  const {root,generator,models,run,compared}=waits(t);
  const other=drive(root,['cpu']);
  assert.equal(other.status,1);
  assert.match(other.stderr,/waits for your decision/);
  assert.equal(fs.readFileSync(path.join(run,'flow.pt'),'utf8'),'new flow.pt');
  assert.equal(fs.readFileSync(path.join(models,'flow.pt'),'utf8'),'old flow.pt');

  const taken=drive(root,['cpu','--accept']);
  assert.equal(taken.status,0,taken.stderr);
  for(const name of SET)assert.equal(fs.readFileSync(path.join(models,name),'utf8'),'new '+name);
  const model=JSON.parse(fs.readFileSync(path.join(models,'model.json'),'utf8'));
  assert.equal(model.maps,12);
  assert.deepEqual(model.compared,compared);
  assert.ok(Date.now()-Date.parse(model.created)<60_000);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(models,'lineage.json'),'utf8')).networks,['new']);
  // The label snapshot is as old as the training: later ratings still count as new.
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(generator,'trained-mapai.json'),'utf8')),{trainedAt:AT,keys:{a:'[1,2,4,null,null]'}});
  assert.equal(fs.existsSync(run),false);
  const backup=fs.readdirSync(models).find(name=>name.startsWith('backup-'))!;
  assert.equal(fs.readFileSync(path.join(models,backup,'flow.pt'),'utf8'),'old flow.pt');
  assert.equal(drive(root,['cpu','--accept']).status,1,'nothing waits any more');
});

test('a first network that was taken is used as it is, although the library has changed since',()=>{
  const {generator,run,file,mark,train}=mapAiLibrary(4);
  // What is not installed is said at once, not after the waits between the attempts.
  mark('no-torch');
  const bare=train('cpu','--stop-after','autoencoder');
  assert.deepEqual([bare.status,bare.started],[1,['check.py']]);
  assert.match(bare.stderr,/Error: Python with PyTorch and NumPy was not found/);
  assert.equal(readTrainingFailure(generator,'mapai')?.message,TRAINING_REASONS.noPython);
  assert.equal(fs.existsSync(run),false,'nothing is left of a training that did not begin');
  mark('no-torch',false);

  mark('worse');
  const worse=train('cpu','--stop-after','autoencoder');
  assert.equal(worse.status,4,worse.stderr);
  assert.deepEqual(worse.started,['check.py','train_autoencoder.py']);
  const learned=JSON.parse(fs.readFileSync(path.join(run,'waiting.json'),'utf8')).encoder;
  assert.equal(learned.length,4);

  fs.rmSync(file(0));
  const taken=train('--accept');
  assert.equal(taken.status,0,taken.stderr);
  assert.deepEqual(taken.started,['check.py']);
  // The same after a cancel, when that training goes on.
  fs.rmSync(file(1));
  const further=train('cpu','--resume','--stop-after','autoencoder');
  assert.deepEqual([further.status,further.stderr,further.started],[0,taken.stderr,['check.py']]);
  // It still knows the maps that are gone.
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(run,'accepted.json'),'utf8')).encoder,learned);
});

test('a first network that was taken is not lost when the training ends during its new export',()=>{
  const {models,run,file,mark,train}=mapAiLibrary(4);
  mark('worse');
  assert.equal(train('cpu','--stop-after','autoencoder').status,4);
  const weights=fs.readFileSync(path.join(run,'autoencoder.pt'),'utf8');
  // The library has changed, so the maps are exported again. That breaks off.
  fs.rmSync(file(0));
  const meta=path.join(run,'dataset','meta.json');
  fs.rmSync(meta);
  fs.mkdirSync(meta);
  assert.equal(train('--accept').status,1);
  fs.rmSync(meta,{recursive:true,force:true});
  assert.deepEqual(readUnfinished(models)?.step,{name:'encode',done:0,total:0});
  assert.match(train('cpu').stderr,/An unfinished training/);
  const further=train('--resume','--stop-after','autoencoder');
  assert.deepEqual([further.status,further.started],[0,['check.py']],further.stderr);
  assert.equal(fs.readFileSync(path.join(run,'autoencoder.pt'),'utf8'),weights);
});

test('while a Map AI waits the server starts no other training of it, and a refusal is no failure',t=>{
  const {generator,models,run}=waits(t);
  const jobs:{args:unknown;child:ChildProcess}[]=[];
  const service=new GeneratorService(generator,()=>({}),((_url:unknown,args:unknown)=>{
    // It was never started: a real signal would go to every program of the group (Node 22 on Linux)
    const child=Object.assign(new ChildProcess(),{kill:()=>true});
    jobs.push({args,child});
    return child;
  }) as never);
  assert.equal(service.status().mapAiRefused?.stage,'publish');
  assert.equal(service.start(false,false,true),false);
  assert.equal(service.start(false,false,true,'continue'),false);
  assert.equal(jobs.length,0);
  assert.ok(service.start(false,false,true,'accept'));
  assert.deepEqual(jobs[0].args,['auto','--accept']);
  assert.equal(service.status().mapAiRefused,undefined,'the question is answered');
  assert.equal(service.discardMapAi(),false,'not while it is being installed');
  jobs[0].child.emit('close',1);
  assert.equal(service.status().stage,'failed');

  assert.ok(service.discardMapAi());
  assert.equal(fs.existsSync(run),false);
  assert.equal(fs.readFileSync(path.join(models,'flow.pt'),'utf8'),'old flow.pt');
  assert.equal(service.status().mapAiRefused,undefined);
  assert.equal(service.discardMapAi(),false);
  assert.equal(service.start(false,false,true,'accept'),false);

  // A training that ends with this question has not failed.
  assert.ok(service.start(false,false,true));
  fs.mkdirSync(run);
  fs.writeFileSync(path.join(run,'refused.json'),JSON.stringify({version:1,at:new Date(Date.now()+1).toISOString(),stage:'autoencoder',worse:['colours'],compared:{},args:[]}));
  fs.rmSync(path.join(generator,'failed-mapai.json'),{force:true});
  jobs[1].child.emit('close',4);
  assert.equal(service.status().stage,'idle');
  assert.equal(service.status().mapAiFailure,undefined);
  assert.equal(service.status().mapAiRefused?.stage,'autoencoder');
});

test('only the signed-in owner decides, and a damaged note is no question',async t=>{
  const {root,run,models}=waits(t);
  const app=express();
  app.use('/api/admin',createAdminRouter(path.join(root,'data','admin')));
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(done=>{server.close(done);}));
  const base='http://127.0.0.1:'+(server.address() as AddressInfo).port+'/api/admin/';
  const post=(route:string,headers:Record<string,string>={},body?:string)=>fetch(base+route,{method:'POST',headers,body});
  for(const route of ['generator/train-map-ai?run=accept','generator/discard-map-ai'])assert.equal((await post(route)).status,401);
  const login=JSON.stringify({login:'test',password:randomUUID()}),json={'Content-Type':'application/json'};
  await post('setup',json,login);
  const cookie=(await post('login',json,login)).headers.getSetCookie()[0].split(';')[0];
  const refused=(await (await fetch(base+'generator',{headers:{cookie}})).json()).mapAiRefused;
  assert.deepEqual([refused.stage,refused.worse,refused.compared.terrain.maps,refused.args],['publish',['terrain','scenery'],692,undefined]);
  // A start says how it trains, one way at a time, and this one waits for another answer.
  for(const query of ['','?run=further','?run=continue&run=clean'])assert.equal((await post('generator/train-map-ai'+query,{cookie})).status,400,query);
  assert.equal((await post('generator/train-map-ai?run=clean',{cookie})).status,409);
  assert.equal((await post('generator/discard-map-ai',{cookie})).status,200);
  assert.equal(fs.existsSync(run),false);
  assert.equal((await post('generator/discard-map-ai',{cookie})).status,409);
  fs.mkdirSync(run);
  for(const text of ['{','{}','{"version":1,"at":"x","stage":"publish","worse":[],"compared":{},"args":[]}']){
    fs.writeFileSync(path.join(run,'refused.json'),text);
    assert.equal(readRefused(models),undefined);
  }
});

test('the panel shows old and new for every mode and asks before it throws a training away',async t=>{
  const {compared}=waits(t);
  const status=(refused?:Partial<MapAiRefused>)=>({device:'auto',automatic:{enabled:false,maps:20,scenery:8,quietMinutes:3,intervalMinutes:45},
    stage:'idle',done:0,total:0,model:null,mapAi:{created:'2026-12-21T11:17:39.958Z',modes:{},maps:9,rated:1},
    mapAiRefused:refused&&{at:'2026-12-22T06:00:00Z',stage:'publish',worse:['terrain'],compared,...refused}});
  let now=status({});
  const {calls,restore}=serve({'/api/admin/generator':()=>now,'/api/admin/generator/caps':{},'/api/admin/generator/train-map-ai':()=>(now=status()),
    '/api/admin/generator/discard-map-ai':()=>(now=status())});
  t.after(restore);
  const sent=()=>calls.filter(call=>call.method==='POST').map(call=>call.path.split('/').at(-1)+(call.query.get('run')??''));
  const request=(async(endpoint:string,options?:RequestInit)=>(await fetch('/api/admin/'+endpoint,options)).json()) as Parameters<typeof GeneratorSettings>[0]['request'];
  let page=await render(createElement(GeneratorSettings,{request}));
  await settle();
  const rows=()=>[...document.querySelectorAll('[role=alert] tbody tr')].map(row=>[...row.children].map(cell=>cell.textContent));
  assert.deepEqual(rows(),[['All modes','692','7% worse','5% worse'],['CTF · Capture the Flag','131','2% better','–'],[rows()[2][0],'5','the same','–']]);
  assert.match(page.box.textContent!,/worse than the installed one\. Nothing is lost, you decide\. Both were tested on the same 692 maps/);
  for(const name of ['Train further','Completely from scratch'])assert.ok((get('button',name) as HTMLButtonElement).disabled,name);
  let answer=false,asked=0;
  Object.assign(window,{confirm:()=>{asked++;return answer;}});
  await click(get('button','Discard'));
  assert.deepEqual([asked,sent()],[1,[]]);
  answer=true;
  await click(get('button','Discard'));
  await settle();
  assert.deepEqual(sent(),['discard-map-ai']);
  assert.equal(all('button','Discard').length,0);
  assert.ok(!(get('button','Train further') as HTMLButtonElement).disabled);
  await page.close();

  now=status({});
  page=await render(createElement(GeneratorSettings,{request}));
  await settle();
  await click(get('button','Install it anyway'));
  await settle();
  assert.deepEqual(sent(),['discard-map-ai','train-map-aiaccept']);
  await page.close();

  // Stopped after the first network: nothing can be installed yet, the training goes on.
  now=status({stage:'autoencoder',worse:['outlines'],compared:{outlines:{maps:150,installed:.98,now:.96},colours:{maps:150,installed:.033,now:.034}}});
  page=await render(createElement(GeneratorSettings,{request}));
  await settle();
  assert.match(page.box.textContent!,/stopped before its long part.*right on 96% of the pixels, with the earlier Map AI on 98%.*off by 3\.4%, with the earlier Map AI by 3\.3%/);
  assert.ok(get('button',/^Train on anyway/));
  assert.equal(all('button','Install it anyway').length,0);
});
