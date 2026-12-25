import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MapAiTraining, trainingStepText } from '../src/client/components/GeneratorSettings';
import type { MapAiModelInfo } from '../src/shared/mapgen/api';

type Status=NonNullable<Parameters<typeof MapAiTraining>[0]['status']>;
const status=(patch:Partial<Status>={}):Status=>({device:'cuda',model:null,stage:'idle',done:0,total:0,...patch} as Status);
const render=(patch:Partial<Status>|undefined,disabled=false)=>renderToStaticMarkup(
  createElement(MapAiTraining,{status:patch===undefined?undefined:status(patch),disabled,train:()=>undefined,decide:()=>undefined}));
const model:MapAiModelInfo={created:'2026-12-20T20:00:00.000Z',maps:14162,rated:1605,hardware:'NVIDIA GeForce RTX 3080 Ti',hours:5.4,
  pictures:6584,textures:767,modes:{ctf:{maps:3358,liked:420},trenchwars:{maps:258,liked:31},hns:{maps:0,liked:0}},
  scores:{kind:.9956,edge:.9704,overlap:.989,colour:.0332,flow:.5479,objects:2.12}};

test('before the first training the section says so and offers the button',()=>{
  const html=render({});
  assert.match(html,/Train the Map AI/);
  assert.match(html,/The Map AI is not trained yet/);
  assert.doesNotMatch(html,/disabled=""/);
  assert.match(render({},true),/disabled=""/);
  // Nothing about a missing model while the status is still loading.
  assert.doesNotMatch(render(undefined),/not trained yet/);
});

test('with a model the owner chooses between training it further and starting completely from scratch',()=>{
  assert.doesNotMatch(render({}),/Train further|from scratch:/);
  const html=render({mapAi:model});
  assert.match(html,/>Train further<\/button>/);
  assert.match(html,/>Completely from scratch<\/button>/);
  assert.match(html,/forgets the excluded ones/);
  // The one that keeps the first network stands under More, and all are locked while a training runs.
  assert.match(html,/More<\/summary>.*about nine and a half hours.*>From scratch, the first network stays<\/button><\/details>/);
  assert.equal((render({mapAi:model,trainingMapAi:true,stage:'train'}).match(/disabled=""/g)??[]).length,3);
  assert.equal((html.match(/disabled=""/g)??[]).length,0);
});

test('an installed model shows what it learned from, per mode, and its checks',()=>{
  const html=render({mapAi:model,mapAiPending:12});
  assert.match(html,/Learned from 14,162 maps, 1,605 of them rated by you · 6,584 scenery pictures · 767 textures/);
  assert.match(html,/5\.4 h of training/);
  assert.doesNotMatch(html,/still remembers/);
  const remembers=(mapAi:number)=>render({mapAi:model,remembered:{maps:0,scenery:0,mapAi}});
  assert.match(remembers(527),/Excluded maps this model still remembers · 527\. Only a training completely from scratch forgets them\./);
  assert.doesNotMatch(remembers(0),/from scratch forgets/);
  assert.match(html,/Maps you rated or recategorised since this training · 12/);
  assert.match(html,/CTF · Capture the Flag<\/td><td>3,358<\/td><td>420/);
  assert.match(html,/Trenchwars<\/td><td>258<\/td><td>31/);
  // A mode without training maps has no row.
  assert.equal((html.match(/<tr class="border-t/g)??[]).length,2);
  assert.match(html,/held-out loss 0\.5479/);
  assert.match(html,/2\.12 nats per token/);
  assert.doesNotMatch(html,/not trained yet/);
});

test('a running training shows its stage and locks the button, a failed one shows the reason',()=>{
  const scanning=render({trainingMapAi:true,stage:'scan'});
  assert.match(scanning,/Indexing training maps/);
  assert.match(scanning,/disabled=""/);
  assert.match(render({trainingMapAi:true,stage:'measure',done:500,total:14445}),/Drawing the planes of 500 \/ 14445 maps/);
  assert.match(render({trainingMapAi:true,stage:'measure',done:5,total:9,step:{name:'pictures',done:5,total:9}}),/Measuring the pictures · 5 \/ 9/);
  const training=render({trainingMapAi:true,stage:'train',step:{name:'flow',done:30,total:180}});
  assert.match(training,/Training the Map AI · map network 17%/);
  assert.equal(trainingStepText({name:'objects',done:1,total:4}),' · objects network 25%');
  // Another trainer running does not show as Map AI progress.
  assert.doesNotMatch(render({trainingMapAi:false,stage:'train'}),/Training the Map AI ·/);
  const failed=render({mapAiFailure:'CUDA out of memory',mapAi:model});
  assert.match(failed,/ended without a new model/);
  assert.match(failed,/CUDA out of memory/);
  assert.doesNotMatch(render({trainingMapAi:true,stage:'train',mapAiFailure:'old reason'}),/old reason/);
  // A percentage that stands still says nothing.
  assert.doesNotMatch(render({trainingMapAi:true,stage:'train',step:{name:'flow',done:30,total:180},paused:'2026-12-22T22:10:00.000Z'}),/17%/);
});

test('stage progress is appended to the training line',()=>{
  assert.equal(trainingStepText(undefined),'');
  assert.equal(trainingStepText({name:'recognition',done:20,total:20}),' · map recognition 100%');
});
