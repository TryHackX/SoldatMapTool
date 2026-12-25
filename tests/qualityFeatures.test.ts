import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { auditKey } from '../src/server/climbCollections';
import { loadQualityFeatures, qualityFeatures, QUALITY_FEATURE_COUNT, saveQualityFeatures } from '../src/server/qualityFeatures';
import { createEmptyMap, makeQuadPolys } from '../src/shared/emptyMap';
import { spatialSample } from '../src/shared/spatialSamples';

const white={r:255,g:255,b:255,a:255};
const black={r:0,g:0,b:0,a:255};

function square(){
  const map=createEmptyMap({texture:'blank.bmp'});
  map.polygons=makeQuadPolys(0,0,200,200,{topColor:white,bottomColor:white});
  map.polyBounds={left:0,top:0,right:200,bottom:200,width:200,height:200};
  map.bgColorTop=black;
  map.bgColorBtm=black;
  return map;
}

test('Geometry measurements use the terrain raster and distinguish seams, hazards and vertex shading',()=>{
  const map=square();
  const values=qualityFeatures(map);
  assert.equal(values.length,QUALITY_FEATURE_COUNT);
  assert.deepEqual(qualityFeatures(map,spatialSample(map)!.raster),values);
  assert.deepEqual(values.slice(0,5),[1,0,0,0,0]);
  assert.ok(Math.abs(values[5]-4/(4+2*Math.SQRT2))<.00001);
  assert.equal(values[8],0);
  assert.deepEqual(values.slice(11,18),[0,1,0,0,0,0,1]);
  map.polygons[0].polyType=5;
  assert.equal(qualityFeatures(map)[8],.5);
  map.polygons.reverse();
  assert.equal(qualityFeatures(map)[8],.5);
  map.polygons[0].vertices[0].color=black;
  map.bgColorBtm=white;
  const shaded=qualityFeatures(map);
  assert.equal(shaded[11],1);
  assert.ok(shaded[13]>0&&shaded[15]>0&&shaded[16]>0);
  map.polygons.pop();
  const triangle=qualityFeatures(map);
  assert.ok(triangle[0]<.51&&triangle[1]>0&&triangle[2]>0&&triangle[3]>0);
  assert.equal(triangle[5],1);
});

test('Scenery measurements use visible placements and ignore names, editor data and unavailable props',()=>{
  const map=square(),before=qualityFeatures(map);
  map.scenery=[{index:1,filename:'tree.png',date:0,usedCount:1}];
  const prop={index:1,active:true,style:1,width:20,height:30,x:10,y:15,rotation:0,scaleX:1,scaleY:1,
    alpha:255,color:white,level:0};
  map.props=[{...prop,active:false},{...prop,style:2},{...prop,alpha:0}];
  assert.deepEqual(qualityFeatures(map),before);
  map.props=[prop,{...prop,index:2,x:150,level:2,rotation:Math.PI/2,scaleX:-2,color:black,alpha:127}];
  const measured=qualityFeatures(map);
  assert.equal(measured[18],1);
  assert.ok(measured[19]>0&&measured[20]>0);
  assert.deepEqual(measured.slice(21,24),[.5,.5,.5]);
  assert.ok(measured.slice(24).every(v=>v>0));
  map.mapName='by a different author';
  map.texture='renamed.bmp';
  map.scenery[0].filename='other.png';
  map.crc32=343992349;
  Object.assign(map,{editorCourseStyle:'new style'});
  assert.deepEqual(qualityFeatures(map),measured);
});

test('Empty and degenerate maps always produce finite fixed-length values',()=>{
  const empty=createEmptyMap({texture:'blank.bmp'});
  const flat=square();
  flat.polygons=makeQuadPolys(20,0,20,0);
  for(const map of [empty,flat]){
    const values=qualityFeatures(map);
    assert.equal(values.length,QUALITY_FEATURE_COUNT);
    assert.ok(values.every(x=>Number.isFinite(x)&&x>=0&&x<=1));
  }
});

test('The quality cache validates schema, size and every vector before reading or replacing it',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'quality-test-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'quality-features.json');
  assert.equal(loadQualityFeatures(dir).size,0);
  const key=auditKey({crc32:99,fileSize:12000});
  const values=qualityFeatures(square()),features=new Map([[key,values]]);
  saveQualityFeatures(dir,features);
  assert.deepEqual(loadQualityFeatures(dir),features);
  const valid=JSON.parse(fs.readFileSync(file,'utf8'));
  for(const row of [values.slice(1),[NaN,...values.slice(1)],new Array<number>(QUALITY_FEATURE_COUNT)]){
    assert.throws(()=>saveQualityFeatures(dir,new Map([[key,row]])));
    assert.deepEqual(loadQualityFeatures(dir),features);
  }
  for(const bad of [{...valid,version:valid.version+1}, {...valid,rows:[...valid.rows,...valid.rows]},
    {...valid,rows:[['wrong',values]]}, {...valid,rows:[[key,values.slice(1)]]},
    {...valid,rows:[[key,[1.1,...values.slice(1)]]]}]){
    fs.writeFileSync(file,JSON.stringify(bad));
    assert.equal(loadQualityFeatures(dir).size,0);
  }
  fs.writeFileSync(file,'{');
  assert.equal(loadQualityFeatures(dir).size,0);
  fs.truncateSync(file,33*1024*1024);
  assert.equal(loadQualityFeatures(dir).size,0);
});
