import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { GeneratorService, publishModel } from '../src/server/generatorService';
import { normalizeConfig } from '../src/server/appConfig';
import { type CourseModel, validateCourseModel } from '../src/shared/courseModel';

test('the report of a recognition training is checked before it replaces the old one, and an older installation keeps its own', t=>{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'sms-model-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const service = new GeneratorService(dir);
  const model:CourseModel = {version:1,device:'cpu',created:new Date().toISOString(),spatial:{version:1,hardware:'CPU',params:1,peakMiB:0,seconds:1,
    train:100,validation:8,scanned:109,used:108,excluded:1,unreadable:0,rated:2,classified:1,error:.01,baseline:.2}};
  assert.ok(validateCourseModel(model));
  for (const bad of [{spatial:undefined},{spatial:{...model.spatial,error:1}},{device:'tpu'},{created:'yesterday'}]) assert.equal(validateCourseModel({...model,...bad}),false);
  assert.equal(service.configure({device:'unrecognized'}),false);
  assert.ok(service.configure({device:'auto'}));
  // Up to 2.25 the file also held the weights of four networks that nothing used.
  const older = {...model,modes:{ctf:{training:80,holdout:20,hidden:[[1]]}}};
  fs.writeFileSync(path.join(dir,'model.json'),JSON.stringify(older));
  assert.deepEqual(JSON.parse(JSON.stringify(service.status().model)),model);
  assert.throws(()=>publishModel(dir,{...model,spatial:undefined}),/Invalid trained model/);
  publishModel(dir,{...model,device:'cuda'});
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir,'previous.json'),'utf8')),older);
  assert.equal(new GeneratorService(dir).status().model?.device,'cuda');
  fs.writeFileSync(path.join(dir,'model.json'),'broken');
  const restarted = new GeneratorService(dir);
  assert.equal(restarted.status().model,null);
  publishModel(dir,model);
  assert.equal(new GeneratorService(dir).status().model?.device,'cpu');
});

test('a source is on unless it was turned off, and has a full path',()=>{
  const cfg = normalizeConfig({soldatPath:'test',extraSources:[{path:'maps'}]});
  assert.equal(cfg.extraSources[0].enabled,true);
  assert.equal(cfg.extraSources[0].path,path.resolve('maps'));
  assert.equal(normalizeConfig({soldatPath:'test',extraSources:[{path:'ignored',enabled:false}]}).extraSources[0].enabled,false);
});
