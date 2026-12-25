import test from 'node:test';
import assert from 'node:assert/strict';
import { insertElementBundle } from '../src/client/editor/EditorDocument';
import { createEmptyMap } from '../src/shared/emptyMap';
import { placeDecoration, sceneryRoom } from '../src/shared/mapgen/decorate';
import type { DrawnProp } from '../src/shared/mapgen/assemble';
import { rasterFrame } from '../src/shared/mapgen/raster';
import { uprightAxis } from '../src/shared/mirrorAxis';
import { compileMapSectors, computeMapBounds, createPolygonFromPoints } from '../src/shared/pmsCompiler';
import { parsePmsFull, serializePms, type PmsMapData } from '../src/shared/pmsParser';

/** A floor 800 units wide with its top at y = 0, an Alpha start and `props` crates in the sky. */
function floorMap(props=0):PmsMapData {
  const map=createEmptyMap();
  const corners=[{x:-400,y:0},{x:400,y:0},{x:400,y:120},{x:-400,y:120}];
  map.polygons=[[0,1,2],[0,2,3]].map(at=>createPolygonFromPoints(at.map(i=>corners[i]) as [typeof corners[0],typeof corners[0],typeof corners[0]],{polyType:0}));
  map.spawnpoints=[{index:0,active:true,x:10,y:-20,team:1}];
  map.scenery=props?[{index:1,filename:'crate.bmp',date:0,usedCount:props}]:[];
  map.props=Array.from({length:props},(_,index)=>({index,active:true,style:1,width:32,height:32,x:index,y:-300,rotation:0,scaleX:1,scaleY:1,alpha:255,
    color:{r:255,g:255,b:255,a:255},level:1}));
  Object.assign(map,compileMapSectors(map.polygons,{sectorsNum:25}),computeMapBounds(map));
  return map;
}
const standing=(file:string,x:number,more:Partial<DrawnProp>={}):DrawnProp=>({file,support:0,at:[x,-10],frame:'world',turn:0,box:[0,1,0,1],opacity:1,
  scaleX:1,scaleY:1,alpha:255,colour:[200,100,50],level:0,width:40,height:80,...more} as DrawnProp);
const options={pictureSize:(file:string)=>file==='missing.png'?undefined:{width:40,height:80},barred:(file:string)=>file==='barred.png'};

test('what the Map AI wrote stands on the floor of the map, each collider on its prop, and nothing of the map changes',()=>{
  const map=floorMap(2),before=structuredClone(map),frame=rasterFrame(map.polyBounds)!;
  const {bundle,owners,left}=placeDecoration(map,frame,{colliders:[],kits:[[7,100,-16],[8,-100,-16]],props:[
    standing('tree.png',-300),standing('missing.png',-200),standing('barred.png',-100),standing('Crate.bmp',0,{collider:[0,0,.5],level:2}),
    standing('tree.png',300,{at:[300,-200]})]},options);
  assert.deepEqual(bundle.props.map(p=>[p.sceneryName,p.level,Math.round(p.x),Math.round(p.y+80)]),[['tree.png',0,-320,3],['crate.bmp',2,-20,3]]);
  assert.deepEqual([left.missingPictures,left.barredProps,left.unsupportedProps],[1,1,1]);
  assert.deepEqual(owners,[1]);
  const [collider]=bundle.colliders;
  assert.ok(Math.abs(collider.x)<1&&Math.abs(collider.y+37)<2&&collider.radius===20,JSON.stringify(collider));
  assert.deepEqual(bundle.spawns,[{team:7,x:100,y:-16},{team:8,x:-100,y:-16}]);
  assert.deepEqual(map,before);

  // As the editor inserts it: the terrain of the file is the same to the byte, the map's own objects come first.
  const {nextMap,nextSelection}=insertElementBundle(map,bundle,map.polyBounds,(map.polyBounds.left+map.polyBounds.right)/2,(map.polyBounds.top+map.polyBounds.bottom)/2);
  assert.deepEqual([nextSelection.polygons,nextSelection.props,nextSelection.colliders,nextSelection.spawns],[[],[2,3],[0],[1,2]]);
  const file=serializePms(nextMap),terrain=serializePms({...map,props:[],scenery:[],colliders:[],spawnpoints:[],waypoints:[]});
  // After the terrain come five lists, each with its count of four bytes.
  assert.ok(Buffer.from(file.subarray(0,terrain.length-20)).equals(Buffer.from(terrain.subarray(0,terrain.length-20))));
  const again=parsePmsFull(file);
  assert.deepEqual(again.scenery.map(s=>[s.filename,s.usedCount]),[['crate.bmp',3],['tree.png',1]]);
  assert.deepEqual(again.spawnpoints.slice(0,1).map(s=>[s.team,s.x,s.y]),[[1,10,-20]]);
});

test('a full map takes only what the game has room for, spread over the whole map',()=>{
  const map=floorMap(497),frame=rasterFrame(map.polyBounds)!;
  assert.equal(sceneryRoom(map),3);
  map.colliders=Array.from({length:127},(_,index)=>({index,active:true,x:index,y:-300,radius:16}));
  const props=Array.from({length:9},(_,i)=>standing('tree.png',-360+90*i,{collider:[0,0,.5]}));
  const {bundle,owners}=placeDecoration(map,frame,{props,colliders:[],kits:[]},options);
  assert.deepEqual(bundle.props.map(p=>Math.round(p.x)+20),[-360,-90,180]);
  assert.deepEqual([bundle.colliders.length,owners],[1,[0]]);
  assert.equal(sceneryRoom(floorMap(501)),0);
  assert.deepEqual(placeDecoration(floorMap(501),frame,{props,colliders:[],kits:[]},options).bundle.props,[]);
});

test('for a map whose halves are edited together only the left half is filled, with room left for its mirror images',()=>{
  const map=floorMap(494),frame=rasterFrame(map.polyBounds)!,mirror=uprightAxis(0);
  const props=Array.from({length:9},(_,i)=>standing('tree.png',-360+90*i,{collider:[0,0,.5]}));
  const {bundle,owners}=placeDecoration(map,frame,{props,colliders:[[-300,-10,8],[300,-10,8]],kits:[[7,-200,-16],[7,200,-16]]},{...options,mirror});
  assert.deepEqual(bundle.props.map(p=>Math.round(p.x)+20),[-360,-270,-90]);
  assert.deepEqual([bundle.colliders.map(c=>Math.round(c.x)),owners],[[-300,-360,-270,-90],[-1,0,1,2]]);
  assert.deepEqual(bundle.spawns.map(s=>s.x),[-200]);
});

test('a map with the full number of pictures gets only more of those it has',()=>{
  const map=floorMap(1),frame=rasterFrame(map.polyBounds)!;
  map.scenery=[map.scenery[0],...Array.from({length:498},(_,i)=>({index:i+2,filename:i+'.png',date:0,usedCount:0}))];
  const drawn={props:['tree.png','CRATE.bmp','bush.png','tree.png'].map((file,i)=>standing(file,-300+200*i)),colliders:[],kits:[]};
  assert.deepEqual(placeDecoration(map,frame,drawn,options).bundle.props.map(p=>p.sceneryName),['tree.png','crate.bmp','tree.png']);
});

test('a large picture brings no collider wider than mappers place',()=>{
  const map=floorMap(),frame=rasterFrame(map.polyBounds)!;
  const colliders=[[.25,1],[.25,8],[.5,8]].map(([share,scale])=>
    placeDecoration(map,frame,{colliders:[],kits:[],props:[standing('house.png',0,{collider:[0,0,share],scaleX:scale,scaleY:scale})]},options).bundle.colliders[0].radius);
  assert.deepEqual(colliders,[10,32,32]);
});
