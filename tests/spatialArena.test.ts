import test from 'node:test';
import assert from 'node:assert/strict';
import { spatialSample, trainingWeight } from '../src/shared/spatialSamples';
import { sampleMode } from '../src/server/generatorSamples';
import type { MapIndexEntry } from '../src/shared/apiTypes';
import { createEmptyMap } from '../src/shared/emptyMap';
import { createPolygonFromPoints } from '../src/shared/pmsCompiler';
import { validSpatialModel, type SpatialModel } from '../src/shared/spatialModel';

test('unprefixed maps require game evidence, ambiguous maps remain open to review',()=>{
  const entry={baseName:'Jaspis',modeGroupId:'dm',prefix:'__none__',polygonCount:100,
    spawnTeamCounts:{0:7},polyTypeCounts:{},startJetGame:80} as unknown as MapIndexEntry;
  assert.equal(sampleMode(entry),'symmetric');
  const course={...entry,spawnTeamCounts:{1:1,6:1},polyTypeCounts:{5:20},startJetGame:0} as MapIndexEntry;
  assert.equal(sampleMode(course),'climb');
  assert.equal(sampleMode({...course,polyTypeCounts:entry.polyTypeCounts}),undefined);
  assert.equal(sampleMode({...course,startJetGame:90}),undefined);
  assert.equal(sampleMode({...entry,baseName:'climbTraining'}),undefined);
});

test('three image planes retain rooms, separate spawns and goals and omit decorative faces',()=>{
  const map=createEmptyMap({title:'',texture:'default.bmp'});
  const tri=(y:number)=>createPolygonFromPoints([{x:0,y},{x:160,y},{x:0,y:y+20}]);
  map.polygons=[tri(0),tri(80),{...tri(-160),polyType:3}];
  map.spawnpoints=[{active:true,team:1,x:32,y:50,index:0},{active:true,team:6,x:128,y:50,index:1}];
  const sample=spatialSample(map)!;
  assert.equal(sample.aspect,1.6);
  const bytes=Buffer.from(sample.raster,'base64');
  assert.equal(bytes.length,3*40*64);
  assert.equal(bytes[2*64+3],255);
  assert.equal(bytes[20*64+3],0);
  assert.equal(bytes[34*64+3],255);
  assert.ok(bytes[2560+20*64+12]>220&&bytes[2560+20*64+51]===0);
  assert.ok(bytes[5120+20*64+51]>220&&bytes[5120+20*64+12]===0);
  assert.equal(spatialSample({...map,polygons:map.polygons.slice(-1)}),undefined);
});

function fixture():SpatialModel {
  return {version:1,hardware:'CPU',params:1,peakMiB:0,seconds:1,train:100,validation:8,
    scanned:109,used:108,excluded:1,unreadable:0,rated:2,classified:1,error:.01,baseline:.2,
    classifier:{ctf:[6,8]}};
}
test('spatial reports validate classifier results and source counts',()=>{
  const model=fixture();
  assert.ok(validSpatialModel(model));
  assert.ok(!validSpatialModel({...model,classifier:{ctf:[7,6]}}));
  assert.ok(validSpatialModel({...model,classifier:{db:[4,5],rscs:[1,1],inf:[0,1],htf:[1,1],zombie:[0,0]}}));
  assert.ok(!validSpatialModel({...model,classifier:{db:[3,2]}}));
  assert.ok(!validSpatialModel({...model,noPrefix:{climb:-1}}));
  assert.ok(!validSpatialModel({...model,used:101}));
});
test('source stars determine training weights',()=>{
  assert.deepEqual([undefined,1,2,3,4,5].map(trainingWeight),[1,.35,.65,1,1.6,2.5]);
});
