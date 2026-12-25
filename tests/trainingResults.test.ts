import { click, get, render, serve, settle } from './dom';
import { createElement } from 'react';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { checkEvaluation, measure, recordResult } from '../src/server/trainingResults';
import { saveTrainingCheckpoint, readTrainingCheckpoint } from '../src/server/trainingCheckpoint';
import { createAdminRouter } from '../src/server/adminRouter';
import { TrainingSchedule } from '../src/server/trainingSchedule';
import { TrainingProgress } from '../src/client/components/TrainingProgress';
import { clearlyWorse } from '../src/shared/trainingResults';
import { DEFAULT_AUTOMATIC_TRAINING, type TrainingQueueItem } from '../src/shared/courseModel';
import { AutomaticTrainingPanel } from '../src/client/components/AutomaticTrainingPanel';
import { TRAINING_REASONS } from '../src/shared/trainingReasons';

const row=(index:number,actual:string,predicted:string)=>({id:index.toString(16).padStart(64,'0'),actual,predicted});
const old=[row(1,'ctf','climb'),row(2,'climb','climb'),row(3,'ctf','ctf'),row(4,'ctf','other')];
const next=[row(2,'climb','ctf'),row(3,'climb','ctf'),row(1,'ctf','ctf'),row(5,'ctf','ctf')];
const metrics={evaluation:{version:'maps-v1',rows:old},used:12,topics:['ctf','climb','ctf']};

test('matched recognition compares identical files with unchanged answers, even if the group has grown',()=>{
  const score=measure(next,old);
  assert.deepEqual(score.matched,{before:1,total:2,fixed:1,lost:1,correct:1});
  assert.equal(score.correct,2);
  assert.equal(score.classes.find(row=>row.label==='ctf')?.matched?.fixed,1);
  assert.deepEqual(score.shifts,[
    {from:'climb',to:'ctf',fixed:false,count:1},
    {from:'climb',to:'ctf',fixed:true,count:1},
  ]);
  assert.deepEqual(score.confusions,[{actual:'climb',predicted:'ctf',count:2}]);
  assert.equal(measure(next,[]).matched,undefined);
  assert.equal(measure([],old).total,0);
});

test('measurement protocol, classes, duplicates and identifiers are checked',()=>{
  for(const rows of [[old[1],old[1]],[row(1,'ctf','tree')],[row(1,'exclude','ctf')],[{...old[0],id:'file.pms'}]]){
    assert.throws(()=>checkEvaluation('maps',{version:'maps-v1',rows}));
  }
  assert.throws(()=>checkEvaluation('scenery',metrics.evaluation));
  const result=recordResult('maps',metrics,10,1);
  assert.equal(result.history[0].score.matched,undefined);
  const updated=recordResult('maps',{...metrics,evaluation:{version:'maps-v2',rows:next}},20,0,result);
  assert.equal(updated.history[0].score.matched,undefined);
  assert.equal(updated.history[0].previousTime,undefined);
  assert.deepEqual(updated.history[0].topics,[{label:'ctf',count:2},{label:'climb',count:1}]);
});

test('DB and the other recognition labels survive reporting without comparing relabelled maps',()=>{
  const before=recordResult('maps',{...metrics,evaluation:{version:'maps-v1',rows:[],
    rowsWeak:[row(4,'other','other'),row(5,'rscs','ctf')]}},12,0);
  const after=recordResult('maps',{...metrics,evaluation:{version:'maps-v1',rows:[],
    rowsWeak:[row(4,'db','db'),row(5,'rscs','rscs'),row(6,'inf','htf')],
    rowsOwner:[row(7,'hns','zombie')]},topics:['db','hns']},16,2,before).history[0];
  assert.equal(after.weak?.matched?.total,1);
  assert.deepEqual(after.weak?.classes.find(item=>item.label==='db'),{label:'db',total:1,correct:1});
  assert.deepEqual(after.owner?.confusions,[{actual:'hns',predicted:'zombie',count:1}]);
  assert.equal(after.topics.find(item=>item.label==='db')?.count,1);
});

test('history and last answers share one checkpoint, API returns only bounded anonymous summaries',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'sms-results-')),generator=join(dir,'generator');
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const keys={privateMap:JSON.stringify([5,233,5,'my category','ctf'])};
  saveTrainingCheckpoint(generator,'maps',keys,99);
  saveTrainingCheckpoint(generator,'maps',keys,100,metrics);
  const m=readTrainingCheckpoint(generator,'maps');
  assert.equal(m.progress!.history[0].changes,0);
  assert.equal(m.progress!.history[0].score.matched,undefined);
  for(let i=101;i<130;i++)saveTrainingCheckpoint(generator,'maps',keys,i,{...metrics,
    evaluation:{version:'maps-v1',rows:next,rowsWeak:old,rowsOwner:[next[0]]}});
  const art={version:'scenery-v1',rows:[row(50,'tree','sun')]};
  saveTrainingCheckpoint(generator,'scenery',{privateArt:'changed'},345,{evaluation:art,used:1,topics:['tree'],transfers:2});
  assert.throws(()=>saveTrainingCheckpoint(generator,'scenery',{},400,metrics));
  assert.equal(readTrainingCheckpoint(generator,'scenery').trainedAt,345);
  const app=express();
  app.use(createAdminRouter(join(dir,'admin')));
  const server=app.listen(0,'127.0.0.1');
  t.after(()=>server.close());
  await once(server,'listening');
  const url='http://127.0.0.1:'+(server.address() as AddressInfo).port+'/generator/results';
  const response=await fetch(url);
  assert.equal(response.status,200);
  assert.equal(response.headers.get('cache-control'),'no-store');
  const body=await response.text();
  for(const secret of ['privateMap','my category','privateArt',old[0].id,'evaluation'])assert.equal(body.includes(secret),false);
  const data=JSON.parse(body);
  assert.equal(data.maps.length,24);
  assert.equal(data.maps[0].previousTime,128);
  assert.equal(data.maps[0].owner.total,1);
  assert.equal(data.maps[0].weak.total,4);
  assert.equal(data.scenery[0].changes,1);
  assert.equal(data.scenery[0].score.correct,0);
  assert.equal(data.scenery[0].transfers,2);
  assert.equal((await (await fetch(url+'?latest=1')).json()).maps.length,1);
});

test('a training is announced with the test on his own labels, and the fixed reviews only without one',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'sms-results-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const result=()=>new TrainingSchedule(dir,()=>({})).inspectQueue(DEFAULT_AUTOMATIC_TRAINING).maps.result;
  saveTrainingCheckpoint(dir,'maps',{},100,metrics);
  assert.deepEqual(result(),{total:4,correct:2,matched:undefined,own:false});
  const own=Array.from({length:40},(_,i)=>row(100+i,'ctf','ctf'));
  const run=(time:number,wrong:number)=>saveTrainingCheckpoint(dir,'maps',{},time,{...metrics,
    evaluation:{version:'maps-v1',rows:next,rowsOwner:own.map((r,i)=>i<wrong?{...r,predicted:'climb'}:r)}});
  run(200,2);
  assert.deepEqual(result(),{total:40,correct:38,matched:undefined,own:true},'nothing to compare it with yet');
  run(300,14);
  assert.deepEqual(result(),{total:40,correct:26,matched:{total:40,before:38,correct:26,fixed:0,lost:12},own:true});

  const {restore}=serve({'/api/admin/generator/activity':()=>({pending:3,goal:20,running:false,result:result()}),
    '/api/admin/generator/results':()=>({maps:readTrainingCheckpoint(dir,'maps').progress!.history,scenery:[]})});
  t.after(restore);
  const page=await render(createElement(TrainingProgress,{kind:'maps'}));
  await settle(700);
  assert.match(page.box.textContent!,/Training results · 26\/40.*recognises your maps clearly worse than before/);
  await click(get('button',/Training results/));
  await settle(100);
  const report=document.body.textContent!;
  assert.match(report,/Test on your categoriesCorrect · 26 of 40/);
  assert.match(report,/Visual review · CTF and Climb · 2\/4/,'the old reviews are one of the details');
});

test('a few answers more or less are no worse training',()=>{
  const worse=(fixed:number,lost:number)=>clearlyWorse({total:446,correct:406,before:406+lost-fixed,fixed,lost});
  assert.deepEqual([worse(0,3),worse(20,28),worse(0,5),worse(10,30)],[false,false,true,true]);
});

test('after a failure the line below the ratings and the panel say whether the training is tried again by itself',async()=>{
  const failedAt=Date.now()-60_000,reason=TRAINING_REASONS.noPython;
  const line=async(item:Partial<TrainingQueueItem>)=>{
    const {restore}=serve({'/api/admin/generator/activity':{pending:25,goal:20,running:false,failedAt,...item}});
    const page=await render(createElement(TrainingProgress,{kind:'maps'}));
    await settle(700);
    const text=page.box.textContent!;
    await page.close();
    restore();
    return text;
  };
  // Today the time is enough, on another day the date stands before it
  const lateToday=new Date().setHours(23,59,59,0);
  assert.match(await line({trainedAt:1,failure:'GPU fault',nextAt:lateToday}),/brought no result\. Next attempt after 11:59 PM\./);
  assert.match(await line({trainedAt:1,failure:'GPU fault',nextAt:lateToday+864e5}),/brought no result\. Next attempt after \w+ \d+, 11:59 PM\./);
  assert.match(await line({failure:reason}),/The first training failed\. Settings → AI training says why/);
  assert.match(await line({}),/The last training brought no result\./);

  const page=await render(createElement(AutomaticTrainingPanel,{value:DEFAULT_AUTOMATIC_TRAINING,disabled:false,dirty:false,update:()=>{},
    queue:{maps:{pending:25,failedAt,failure:reason},scenery:{pending:0}}}));
  assert.match(page.box.textContent!,/Python with PyTorch and NumPy was not found.*It does not start by itself again/);
  assert.doesNotMatch(page.box.textContent!,/needed · -/);
  await page.close();
});
