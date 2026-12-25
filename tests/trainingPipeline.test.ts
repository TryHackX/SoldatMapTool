import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { ChildProcess, spawn, spawnSync, type ForkOptions } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DEFAULT_AUTOMATIC_TRAINING, validTrainingStep } from '../src/shared/courseModel';
import { GeneratorService } from '../src/server/generatorService';
import { endChild, PYTHON, TSX_ARGS } from '../src/server/platform';
import { acquireTrainingLock, readTrainingFailure } from '../src/server/trainingCheckpoint';
import { persistent, runPython, scriptDigest, sha256, StagedRun, TrainerRefused, TrainingCancelled, wakefulTimeout } from '../scripts/ai/pipeline';
import { TRAINING_REASONS } from '../src/shared/trainingReasons';

function folder(t:TestContext) {
  const dir=fs.mkdtempSync(join(tmpdir(),'sms-pipeline-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}
const stub='../../tests/fixtures/pipeline_stub.py';

const hasPython=spawnSync(PYTHON,['--version'],{windowsHide:true}).status===0;

test('a stage is reused only for the same inputs and complete outputs',async t=>{
  const dir=folder(t);
  let runs=0;
  const work=(run:StagedRun,text='x')=>async()=>{runs++;fs.writeFileSync(run.file('a.json'),text);};
  const first=new StagedRun(dir,true);
  assert.equal(await first.stage('measure','digest-1',['a.json'],work(first)),false);
  assert.equal(await first.stage('measure','digest-1',['a.json'],work(first)),true);
  assert.equal(runs,1);
  // A later process continues from the journal.
  const second=new StagedRun(dir,true);
  assert.equal(await second.stage('measure','digest-1',['a.json'],work(second)),true);
  assert.deepEqual(second.reused,['measure']);
  // Changed inputs, a missing output or an explicit fresh run all repeat the work.
  assert.equal(await second.stage('measure','digest-2',['a.json'],work(second,'y')),false);
  assert.equal(fs.readFileSync(second.file('a.json'),'utf8'),'y');
  fs.rmSync(second.file('a.json'));
  assert.equal(await second.stage('measure','digest-2',['a.json'],work(second)),false);
  assert.equal(await new StagedRun(dir,false).stage('measure','digest-2',['a.json'],work(second)),false);
  assert.equal(runs,4);
  assert.ok(new StagedRun(dir,true).record('measure')!.seconds>=0);
});

test('an interrupted stage leaves no record and removes stale outputs first',async t=>{
  const dir=folder(t);
  const run=new StagedRun(dir,true);
  await run.stage('recognition','d',['model.part.json'],async()=>{fs.writeFileSync(run.file('model.part.json'),'old');});
  await assert.rejects(run.stage('recognition','new inputs',['model.part.json'],async()=>{
    // The previous output is already gone when the new attempt starts.
    assert.equal(fs.existsSync(run.file('model.part.json')),false);
    fs.writeFileSync(run.file('model.part.json'),'half written');
    throw Error('GPU fault');
  }),/GPU fault/);
  const later=new StagedRun(dir,true);
  assert.equal(later.record('recognition'),undefined);
  let repeated=false;
  await later.stage('recognition','new inputs',['model.part.json'],async()=>{repeated=true;fs.writeFileSync(later.file('model.part.json'),'ok');});
  assert.ok(repeated);
  assert.deepEqual(Object.keys(later.summary()),['recognition']);
  later.clear(['model.part.json']);
  assert.equal(fs.existsSync(dir),false);
});

test('a journal that another program reads for a moment does not end a training, and it says how far a stage is',async t=>{
  const dir=fs.mkdtempSync(join(tmpdir(),'sms-journal-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const run=new StagedRun(dir,true),real=fs.renameSync,open=()=>JSON.parse(fs.readFileSync(run.file('run.json'),'utf8')).open;
  let held=2;
  const rename=t.mock.method(fs,'renameSync',(from:string,to:string)=>{
    if(held-->0)throw Object.assign(Error('EPERM: operation not permitted'),{code:'EPERM'});
    real(from,to);
  });
  await run.stage('flow','digest',['flow.pt'],async()=>{
    assert.equal(rename.mock.callCount(),3);
    run.progress(300,900);
    assert.deepEqual(open(),{name:'flow',digest:'digest',done:300,total:900});
    held=1;
    run.progress(600,900);
    assert.equal(open().done,300);
    // Interrupted here, the stage is known by the digest it was begun with, and keeps its progress when it goes on.
    const later=new StagedRun(dir,true);
    assert.equal(later.begun('flow'),'digest');
    await assert.rejects(later.stage('flow','digest',['flow.pt'],async()=>{assert.equal(open().done,300);throw Error('again');}));
    fs.writeFileSync(run.file('flow.pt'),'x');
  });
  assert.equal(open(),undefined);
  assert.equal(new StagedRun(dir,true).begun('flow'),'digest');
});

test('a cancelled run stops before the next stage and a damaged journal means a full run',async t=>{
  const dir=folder(t);
  const controller=new AbortController();
  const run=new StagedRun(dir,true,controller.signal);
  await run.stage('measure','d',[],async()=>{controller.abort();});
  await assert.rejects(run.stage('recognition','d',[],async()=>{}),TrainingCancelled);
  fs.writeFileSync(join(dir,'run.json'),'{broken');
  assert.equal(new StagedRun(dir,true).record('measure'),undefined);
});

test('digests follow content, including the bundled trainer scripts',()=>{
  assert.equal(sha256('a','b'),sha256('ab'));
  assert.notEqual(sha256('a'),sha256('b'));
  assert.match(scriptDigest(['gpu_budget.py']),/^[a-f0-9]{64}$/);
  assert.notEqual(scriptDigest(['gpu_budget.py']),scriptDigest(['gpu_budget.py','recognize.py']));
  assert.throws(()=>scriptDigest(['missing_trainer.py']));
});

test('a Python stage reports progress, fails with its exit code and can be cancelled',{skip:!hasPython},async t=>{
  const dir=folder(t);
  const seen:[number,number,string][]=[];
  await runPython(stub,['ok',join(dir,'out.txt')],{progress:(done,total,note)=>seen.push([done,total,note])});
  assert.deepEqual(seen,[[1,4,'warming up'],[4,4,'']]);
  assert.equal(fs.readFileSync(join(dir,'out.txt'),'utf8'),'done');
  await assert.rejects(runPython(stub,['fail']),/exit code 3/);
  const controller=new AbortController();
  const started=Date.now();
  const waiting=runPython(stub,['wait',join(dir,'never.txt')],{signal:controller.signal,progress:()=>controller.abort()});
  await assert.rejects(waiting,TrainingCancelled);
  assert.ok(Date.now()-started<15000);
  assert.equal(fs.existsSync(join(dir,'never.txt')),false);
  // An already cancelled run never starts the process.
  await assert.rejects(runPython(stub,['ok',join(dir,'late.txt')],{signal:controller.signal}),TrainingCancelled);
  assert.equal(fs.existsSync(join(dir,'late.txt')),false);
  await assert.rejects(runPython(stub,['wait',join(dir,'slow.txt')],{timeoutMs:300}),/time limit/);
});

test('a failed Python stage tells its own reason, and a missing Python or a full card in plain words',{skip:!hasPython},async t=>{
  t.mock.method(console,'error',()=>{});
  const reason=(...args:string[])=>runPython(stub,args).then(()=>assert.fail('it ended well'),error=>error as Error);
  const name='('+stub+', exit code 1)';
  assert.equal((await reason('raise','ValueError("the rows do not fit\\nTraceback of nothing")')).message,'the rows do not fit '+name);
  assert.equal((await reason('raise','KeyError("latents")')).message,"KeyError: 'latents' "+name);
  assert.equal((await reason('fail')).message,'The trainer gave no reason ('+stub+', exit code 3)');
  for(const full of ['RuntimeError("CUDA error: out of memory\\nCUDA kernel errors might be reported later")','RuntimeError("Map network: 20 batches in a row could not be learned from, the last one does not fit the memory")'])
    assert.equal((await reason('raise',full)).message,TRAINING_REASONS.cardFull);
  assert.equal((await reason('raise','ModuleNotFoundError("No module named \'torch\'")')).message,TRAINING_REASONS.noPython);
  // What Windows says when only the entry of its shop answers to the name.
  assert.equal((await reason('say','Python was not found; run without arguments to install from the Microsoft Store','9009')).message,TRAINING_REASONS.noPython);
  const refused=await reason('say',TRAINING_REASONS.fewMaps,'5');
  assert.equal(refused.message,TRAINING_REASONS.fewMaps);
  assert.ok(refused instanceof TrainerRefused);
  let runs=0;
  await assert.rejects(persistent('trainer',()=>{runs++;return runPython(stub,['say','Not enough maps','5']);},{waits:[0,0,0]}),/Not enough maps/);
  assert.equal(runs,1,'another start would end the same way');
});

test('without Python the reason says what to install',async t=>{
  t.mock.method(console,'error',()=>{});
  await assert.rejects(runPython(stub,['ok'],{env:{PATH:folder(t),Path:folder(t)}}),{message:TRAINING_REASONS.noPython});
});

test('the drivers of the recognition and of the pictures end at once on a mistyped option, a taken card or a missing Python',t=>{
  const root=folder(t),generator=join(root,'data','generator');
  fs.mkdirSync(generator,{recursive:true});
  const start=(name:string,...args:string[])=>spawnSync(process.execPath,[...TSX_ARGS,join(process.cwd(),'scripts','ai',name),...args],
    {cwd:root,encoding:'utf8',timeout:60_000,env:{...process.env,TSX_TSCONFIG_PATH:join(process.cwd(),'tsconfig.json'),PATH:root,Path:root}});
  for(const name of ['train-generator.ts','train-visual.ts']){
    const typo=start(name,'cpu','--frehs');
    assert.deepEqual([typo.status,typo.stderr.split('.')[0]],[1,'Error: Unknown option --frehs'],name);
    const lock=acquireTrainingLock(generator);
    const second=start(name,'cpu');
    lock.close();
    assert.deepEqual([second.status,second.stderr.trim()],[1,'Error: '+TRAINING_REASONS.cardTaken],name);
    const bare=start(name,'cpu');
    assert.equal(bare.status,1,name);
    assert.ok(bare.stderr.includes('Error: '+TRAINING_REASONS.noPython),bare.stderr);
  }
  assert.equal(readTrainingFailure(generator,'maps')?.message,TRAINING_REASONS.noPython);
});

test('all staged trainers are cancellable, and a requested stop is not a failure',t=>{
  const dir=folder(t);
  const jobs:(ChildProcess&{sent:unknown[]})[]=[];
  const launch=(_url:string|URL,_args?:readonly string[]|ForkOptions)=>{
    const child=Object.assign(new ChildProcess(),{sent:[] as unknown[]});
    child.send=((message:unknown)=>{child.sent.push(message);return true;}) as ChildProcess['send'];
    jobs.push(child);
    return child;
  };
  const service=new GeneratorService(dir,()=>({}),launch as never);
  assert.ok(service.configure({device:'cuda',automatic:{...DEFAULT_AUTOMATIC_TRAINING,enabled:false}}));
  assert.equal(service.cancel(),false);
  assert.equal(service.status().cancellable,false);
  assert.ok(service.start());
  assert.equal(service.status().cancellable,true);
  jobs[0].emit('message',{stage:'train',done:15991,total:16287,step:{name:'recognition',done:3,total:20}});
  assert.deepEqual(service.status().step,{name:'recognition',done:3,total:20});
  assert.equal(service.status().done,15991);
  // A malformed step never reaches the page.
  jobs[0].emit('message',{stage:'train',done:1,total:2,step:{name:'rm -rf',done:9,total:1}});
  assert.equal(service.status().step,undefined);
  assert.ok(service.cancel());
  assert.deepEqual(jobs[0].sent,[{cancel:true}]);
  assert.equal(service.cancel(),false);
  assert.equal(service.status().cancellable,false);
  jobs[0].emit('close',2);
  const stopped=service.status();
  assert.equal(stopped.stage,'idle');
  assert.equal(stopped.cancelled,true);
  assert.equal(stopped.step,undefined);
  // A crash without a request is still a failure.
  assert.ok(service.start());
  assert.equal(service.status().cancelled,false);
  jobs[1].emit('close',1);
  assert.equal(service.status().stage,'failed');
  assert.equal(service.status().cancelled,false);
  // Both remaining drivers receive the same cancellation message.
  assert.ok(service.start(true));
  assert.equal(service.status().cancellable,true);
  assert.ok(service.cancel());
  assert.deepEqual(jobs[2].sent,[{cancel:true}]);
  jobs[2].emit('close',2);
  assert.ok(service.start(false,false,true));
  assert.ok(service.cancel());
  assert.deepEqual(jobs[3].sent,[{cancel:true}]);
  jobs[3].emit('close',2);
});

test('stage progress accepts known stages and finite positions only',()=>{
  assert.ok(validTrainingStep({name:'recognition',done:0,total:10}));
  assert.ok(validTrainingStep({name:'flow',done:10,total:10}));
  for(const bad of [undefined,null,{},{name:'publish',done:1,total:2},{name:'recognition',done:3,total:2},
    {name:'recognition',done:-1,total:2},{name:'recognition',done:0,total:0},{name:'recognition',done:Number.NaN,total:2}]){
    assert.equal(validTrainingStep(bad),false);
  }
});

async function silenced(work:()=>Promise<void>) {
  const warn=console.warn,lines:string[]=[];
  console.warn=(...args:unknown[])=>{lines.push(args.join(' '));};
  try { await work(); } finally { console.warn=warn; }
  return lines;
}

const died=()=>Error('train_flow.py failed with exit code 15');
test('a trainer that dies is started again after a longer wait each time, and the fourth failure in a row is final',async()=>{
  let runs=0,last=Date.now();
  const gaps:number[]=[];
  // Waits of 1, 60 and 300 ms, given in minutes.
  const waits=[1,60,300].map(ms=>ms/60_000);
  const lines=await silenced(()=>persistent('map network trainer',async()=>{
    gaps.push(Date.now()-last);last=Date.now();
    if(++runs<4)throw died();
  },{waits}));
  assert.equal(runs,4);
  assert.ok(gaps[2]>=55&&gaps[3]>=290,'waited '+gaps.join(', '));
  assert.equal(lines.length,3);
  assert.match(lines[0],/map network trainer stopped \(train_flow\.py failed with exit code 15\).*attempt 2 of 4/);
  runs=0;
  await assert.rejects(silenced(()=>persistent('trainer',async()=>{ runs++;throw Error('still broken'); },{waits:[0,0,0]})),/still broken/);
  assert.equal(runs,4);
});

test('a trainer that got on since its last start has all its attempts again',async t=>{
  const checkpoint=join(folder(t),'flow.ckpt');
  let runs=0;
  await assert.rejects(silenced(()=>persistent('trainer',async()=>{
    // Two runs save a checkpoint before they die, the later ones die at once.
    if(++runs===3||runs===5){fs.writeFileSync(checkpoint,'x');fs.utimesSync(checkpoint,runs,runs);}
    throw died();
  },{checkpoint,waits:[0,0,0]})),/exit code 15/);
  assert.equal(runs,8);
});

test('a cancel ends the wait for the next attempt',async()=>{
  const controller=new AbortController(),started=Date.now();
  let runs=0;
  const waiting=silenced(()=>persistent('trainer',async()=>{ runs++;setTimeout(()=>controller.abort(),20);throw died(); },{signal:controller.signal}));
  await assert.rejects(waiting,TrainingCancelled);
  assert.equal(runs,1);
  assert.ok(Date.now()-started<10_000);
});

test('a cancel and a stage that ran out of its time are not tried again',async()=>{
  let runs=0;
  await assert.rejects(persistent('trainer',async()=>{ runs++;throw new TrainingCancelled(); }),TrainingCancelled);
  assert.equal(runs,1);
  runs=0;
  await assert.rejects(persistent('trainer',async()=>{ runs++;throw Error('mapgen/train_flow.py exceeded its time limit'); }),/time limit/);
  assert.equal(runs,1);
  // A trainer that fails because the run was cancelled meanwhile is not started again either.
  const controller=new AbortController();
  runs=0;
  await assert.rejects(persistent('trainer',async()=>{ runs++;controller.abort();throw Error('killed'); },{signal:controller.signal}),/killed/);
  assert.equal(runs,1);
});

test('a crashed Python trainer says why and ends at once with a failing status',{skip:!hasPython},()=>{
  const dir=join(process.cwd(),'scripts','ai','mapgen');
  const code=(body:string)=>'import sys\nsys.path.insert(0, sys.argv[1])\nfrom exits import run\ndef main():\n    '+body+'\nrun(main)\nprint("not reached")';
  const crash=spawnSync(PYTHON,['-B','-c',code('raise RuntimeError("boom")'),dir],{encoding:'utf8'});
  assert.notEqual(crash.status,0);
  assert.match(crash.stderr,/RuntimeError: boom/);
  assert.doesNotMatch(crash.stdout,/not reached/);
  // A reason the trainer gives itself leaves the usual way, with its text.
  const reason=spawnSync(PYTHON,['-B','-c',code('raise SystemExit("Not enough maps")'),dir],{encoding:'utf8'});
  assert.equal(reason.status,5);
  assert.match(reason.stderr,/Not enough maps/);
});

test('a time limit does not count the hours in which the driver itself stood still',t=>{
  t.mock.timers.enable({apis:['setInterval']});
  let now=0,expired=0;
  const awake=(ms:number)=>{ for(let done=0;done<ms;done+=1000){now+=1000;t.mock.timers.tick(1000);} };
  const stop=wakefulTimeout(120_000,()=>{expired++;},10_000,()=>now);
  awake(30_000);
  // Frozen for eight hours: the clock jumps and no beat was heard. The gap costs three beats.
  now+=8*3600_000;
  awake(10_000);
  assert.equal(expired,0);
  // 30 s awake and 30 s for the gap are gone: a minute is left.
  awake(50_000);
  assert.equal(expired,0);
  awake(10_000);
  assert.equal(expired,1);
  awake(60_000);
  assert.equal(expired,1);
  stop();
  // A short limit still ends on time, and a stopped one never fires.
  let quick=0;
  wakefulTimeout(50,()=>{quick++;},10_000,()=>now);
  now+=50;t.mock.timers.tick(50);
  assert.equal(quick,1);
  const never=wakefulTimeout(1000,()=>{quick++;},10_000,()=>now);
  never();
  awake(5000);
  assert.equal(quick,1);
});

test('a program that could not be started is ended without a signal to anybody',async()=>{
  const child=spawn('sms-no-such-program'),failed=once(child,'error');
  endChild(child);
  assert.equal(((await failed)[0] as NodeJS.ErrnoException).code,'ENOENT');
});
