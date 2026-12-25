import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writePartToRedraw } from '../src/server/mapAiExample';
import { createEmptyMap } from '../src/shared/emptyMap';
import type { DrawnProp } from '../src/shared/mapgen/assemble';
import { DRAWN_PLANE_COUNT } from '../src/shared/mapgen/datasetPlanes';
import { rasterFrame } from '../src/shared/mapgen/raster';
import { buriedWaypoints, cutDrawing, drawnAgain, partOutline, polygonRoom, propInPart, redrawPart, wholeDrawing } from '../src/shared/mapgen/redraw';
import { uprightAxis } from '../src/shared/mirrorAxis';
import { compileMapSectors, computeMapBounds, createPolygonFromPoints, mirrorPolygon } from '../src/shared/pmsCompiler';
import { parsePmsFull, serializePms, type PmsMapData, type PmsPolygon } from '../src/shared/pmsParser';
import { pointInTriInclusive } from '../src/shared/polygonGeometry';
import { drawingOf } from './drawnPlanes';

type Point={x:number;y:number};
/** Ground of flat triangles whose colour and texture change with the place, moved by a share of a repeat. */
function mapOf(triangles:Point[][],shift=0):PmsMapData {
  const map=createEmptyMap();
  map.polygons=triangles.map(points=>{
    const p=createPolygonFromPoints(points as [Point,Point,Point],{polyType:0});
    for(const v of p.vertices){v.color={r:Math.round(120+v.x/8),g:90,b:Math.round(60+v.y/4),a:255};v.u=v.x/128+shift;v.v=v.y/128;}
    return p;
  });
  Object.assign(map,compileMapSectors(map.polygons,{sectorsNum:25}),computeMapBounds(map));
  return map;
}
const slab=(x0:number,y0:number,x1:number,y1:number)=>[[{x:x0,y:y0},{x:x1,y:y0},{x:x1,y:y1}],[{x:x0,y:y0},{x:x1,y:y1},{x:x0,y:y1}]];
const box=(x0:number,y0:number,x1:number,y1:number)=>[{x:x0,y:y0},{x:x1,y:y0},{x:x1,y:y1},{x:x0,y:y1}];
const options={pictureSize:(file:string)=>file==='missing.png'?undefined:{width:40,height:80}};
const nothing={props:[],colliders:[],spawns:[]};
const areaOf=(polygons:readonly PmsPolygon[])=>polygons.reduce((sum,{vertices:[a,b,c]})=>sum+Math.abs((b.x-a.x)*(c.y-a.y)-(c.x-a.x)*(b.y-a.y))/2,0);
/** The polygon that shows at a place: the last one drawn there. */
const at=(polygons:readonly PmsPolygon[],x:number,y:number)=>polygons.filter(({vertices:[a,b,c]})=>pointInTriInclusive(x,y,a,b,c)).at(-1);
function valueAt({vertices:[a,b,c]}:PmsPolygon,x:number,y:number) {
  const all=(b.x-a.x)*(c.y-a.y)-(c.x-a.x)*(b.y-a.y),m=((x-a.x)*(c.y-a.y)-(c.x-a.x)*(y-a.y))/all,k=((b.x-a.x)*(y-a.y)-(x-a.x)*(b.y-a.y))/all;
  const mix=(of:(v:typeof a)=>number)=>of(a)*(1-m-k)+of(b)*m+of(c)*k;
  return {red:mix(v=>v.color.r),blue:mix(v=>v.color.b),u:mix(v=>v.u),v:mix(v=>v.v)};
}

test('a part drawn again joins the ground around it without a gap, a step or a change of colour and texture',()=>{
  const map=mapOf([...slab(-600,0,600,160),...slab(-300,-300,-100,-240)],.3),frame=rasterFrame(map.polyBounds)!;
  // The drawing: a hill on a floor that lies three units lower, in other colours and with the texture moved.
  const other=mapOf([...slab(-600,3,600,157),[{x:-90,y:4},{x:0,y:-120},{x:90,y:4}]],.7);
  for(const p of other.polygons)for(const v of p.vertices)v.color={...v.color,r:v.color.r-30,g:120};
  for(const outline of [box(-200,-200,200,260),[{x:-210,y:-150},{x:30,y:-200},{x:190,y:-90},{x:230,y:200},{x:-170,y:230}]]){
    const part=partOutline(outline,frame),before=structuredClone(map.polygons);
    const {map:next,report}=redrawPart(map,frame,part,{...nothing,planes:drawingOf(other,frame)},options);
    assert.deepEqual(map.polygons,before);
    assert.deepEqual([report.cut,report.removed],[2,0]);
    const made=next.polygons.slice(-report.polygons),outside=next.polygons.slice(0,-report.polygons);
    // What does not reach into the part is the very same polygon, in the file too.
    assert.deepEqual(outside.filter(p=>map.polygons.includes(p)),map.polygons.slice(2));
    assert.ok(at(made,0,-90),'the hill is there');
    // Along the border the ground is whole, and both sides show the same.
    let shared=0;
    part.forEach((a,i)=>{
      const b=part[(i+1)%part.length],length=Math.hypot(b.x-a.x,b.y-a.y),nx=(b.y-a.y)/length,ny=-(b.x-a.x)/length;
      for(let s=1;s<length;s+=2){
        const x=a.x+s*(b.x-a.x)/length,y=a.y+s*(b.y-a.y)/length,o=at(outside,x+nx*.3,y+ny*.3),n=at(made,x-nx*.3,y-ny*.3);
        if(Math.min(Math.abs(y),Math.abs(y-160))<1)continue;
        assert.equal(!!o,!!n,`${x},${y}`);
        if(!o||!n)continue;
        shared++;
        const p=valueAt(o,x,y),q=valueAt(n,x,y),whole=(d:number)=>Math.abs(d-Math.round(d));
        assert.ok(Math.abs(p.red-q.red)<1.5&&Math.abs(p.blue-q.blue)<1.5&&whole(p.u-q.u)<.02&&whole(p.v-q.v)<.02,JSON.stringify([x,y,p,q]));
      }
    });
    assert.ok(shared>100,String(shared));
    // Nothing of the old ground outside is lost or covered twice.
    const inside=redrawPart(map,frame,part,{...nothing,planes:new Uint8Array(DRAWN_PLANE_COUNT*frame.width*frame.height)},options);
    assert.ok(Math.abs(areaOf(outside)-areaOf(inside.map.polygons.slice(0,inside.map.polygons.length-inside.report.polygons)))<1);
    const read=parsePmsFull(serializePms(next));
    assert.deepEqual([read.polygons.length,read.parseWarnings],[next.polygons.length,[]]);
  }
});

test('a thin polygon with a texture of its own along the border goes on into the new ground',()=>{
  const map=mapOf([[{x:-300,y:80},{x:-300,y:70},{x:300,y:80}],[{x:-300,y:70},{x:-300,y:0},{x:300,y:0}],[{x:-300,y:70},{x:300,y:0},{x:300,y:80}],...slab(-600,80,600,500)]);
  for(const v of map.polygons[0].vertices)v.u=v.x/190;
  const frame=rasterFrame(map.polyBounds)!,part=partOutline(box(-400,80,400,300),frame);
  const {map:next,report}=redrawPart(map,frame,part,{...nothing,planes:drawingOf(map,frame)},options),made=next.polygons.slice(-report.polygons);
  for(let x=-290;x<300;x+=20){
    const off=valueAt(map.polygons[0],x,80).u-valueAt(at(made,x,80.01)!,x,80).u;
    assert.ok(Math.abs(off-Math.round(off))<.02,x+': '+off);
  }
});

test('a dark haze over the ground of the map is mixed into the colour of the new ground beside it',()=>{
  const map=mapOf([...slab(-600,0,600,160),...slab(-260,-40,-20,200)]),frame=rasterFrame(map.polyBounds)!;
  for(const p of map.polygons.slice(2)){p.polyType=3;for(const v of p.vertices)v.color={r:0,g:0,b:0,a:128};}
  const part=partOutline(box(-200,-200,200,260),frame),{map:next,report}=redrawPart(map,frame,part,{...nothing,planes:drawingOf(map,frame)},options);
  const made=next.polygons.slice(-report.polygons),ground=map.polygons.slice(0,2);
  for(const y of [20,80,140])for(const [x,share] of [[-200,127/255],[200,1]] as const){
    const inside=at(made.filter(p=>!p.polyType),x-Math.sign(x)*.01,y)!,before=valueAt(at(ground,x,y)!,x,y);
    assert.ok(Math.abs(valueAt(inside,x,y).red-share*before.red)<1.5,JSON.stringify([x,y,valueAt(inside,x,y),before]));
  }
});

test('ground that the drawing does not go on with ends a little inside the part, and a hole can be drawn into one polygon',()=>{
  const map=mapOf([[{x:-900,y:-300},{x:900,y:-300},{x:0,y:900}]]),frame=rasterFrame(map.polyBounds)!,whole=areaOf(map.polygons);
  const part=partOutline(box(-150,-260,150,40),frame),{map:next,report}=redrawPart(map,frame,part,{...nothing,planes:new Uint8Array(DRAWN_PLANE_COUNT*frame.width*frame.height)},options);
  const made=next.polygons.slice(-report.polygons),outside=next.polygons.slice(0,-report.polygons);
  assert.ok(Math.abs(areaOf(outside)-(whole-300*300))<1,String(areaOf(outside)));
  assert.equal(at(next.polygons,0,-110),undefined);
  for(const [x,y] of [[-134,-110],[134,-110],[0,-244],[0,24]])assert.ok(at(made,x,y),`${x},${y}`);
});

test('only what lies in the part is exchanged, and pictures of the map look as they do in the map',()=>{
  const map=mapOf(slab(-600,0,600,160)),frame=rasterFrame(map.polyBounds)!,part=partOutline(box(-200,-200,200,260),frame);
  map.scenery=['Tree.png','light.png'].map((filename,i)=>({index:i+1,filename,date:0,usedCount:1}));
  const own=(style:number,x:number,more={})=>({index:0,active:true,style,width:40,height:80,x,y:-80,rotation:0,scaleX:1,scaleY:1,alpha:255,color:{r:10,g:20,b:30,a:255},level:1,...more});
  map.props=[own(1,-400),own(1,0),own(2,300,{alpha:50,level:2,scaleX:2}),own(1,175)].map((p,index)=>({...p,index}));
  map.spawnpoints=[[1,-300],[5,20],[2,300]].map(([team,x],index)=>({index,active:true,x,y:-20,team}));
  map.colliders=[-300,0].map((x,index)=>({index,active:true,x,y:-60,radius:20}));
  assert.deepEqual(map.props.map(p=>propInPart(p,part)),[false,true,false,true]);
  const written=(file:string,x:number,more={})=>({file,support:0,at:[x,-6],frame:'world',turn:0,box:[0,1,0,1],opacity:1,scaleX:1,scaleY:1,alpha:255,
    colour:[250,250,250],level:0,width:40,height:80,...more}) as DrawnProp;
  const {map:next,report}=redrawPart(map,frame,part,{planes:drawingOf(map,frame),colliders:[],spawns:[[5,-50,-20],[7,60,40]],props:[
    written('tree.png',-100,{scaleX:-1.2}),written('light.png',-60,{scaleX:1.5}),written('tree.png',0,{scaleX:5,scaleY:5}),written('new.png',80,{collider:[0,0,.5]}),written('missing.png',90)]},options);
  assert.deepEqual(next.scenery.map(s=>s.filename),['Tree.png','light.png','new.png']);
  assert.deepEqual(next.props.map(p=>[p.index,p.style,p.alpha,p.level,p.color.r,p.scaleX]),
    [[0,1,255,1,10,1],[1,2,50,2,10,2],[2,1,255,1,10,-1],[3,2,50,2,10,2],[4,3,255,0,250,1]]);
  assert.deepEqual(next.spawnpoints.map(s=>[s.index,s.team,s.x]),[[0,1,-300],[1,2,300],[2,5,-50],[3,7,60]]);
  assert.ok(next.spawnpoints[3].y<0,'a kit in the ground is lifted');
  assert.deepEqual([next.colliders.length,next.colliders[0].x,report.props,report.missingPictures,report.movedSpawns],[2,-300,3,1,1]);
});

test('the outline of a part stays in the frame, and of a lasso that crosses itself the largest loop counts',()=>{
  const frame={left:-320,top:-160,width:160,height:80},area=(p:Point[])=>p.reduce((s,a,i)=>{const b=p[(i+1)%p.length];return s+a.x*b.y-a.y*b.x;},0)/2;
  const all=partOutline(box(1000,1000,-1000,-1000),frame);
  assert.equal(area(all),640*320);
  const loops=partOutline([{x:-200,y:-100},{x:100,y:100},{x:100,y:-100},{x:-50,y:50}],frame);
  assert.ok(area(loops)>5000&&loops.length===3,JSON.stringify(loops));
  assert.throws(()=>partOutline(box(400,400,500,500),frame),/outside the map/);
  assert.throws(()=>partOutline([{x:0,y:0},{x:100,y:0}],frame),/no area/);
});

test('locked things in the part stay as they are, and nothing new is put on a locked layer',()=>{
  const map=mapOf(slab(-600,0,600,160)),frame=rasterFrame(map.polyBounds)!,part=partOutline(box(-200,-200,200,260),frame);
  map.scenery=[{index:1,filename:'tree.png',date:0,usedCount:3}];
  map.props=[[-100,1],[0,0],[100,2]].map(([x,level],index)=>({index,active:true,style:1,width:40,height:80,x,y:-80,rotation:0,scaleX:1,scaleY:1,alpha:255,color:{r:10,g:20,b:30,a:255},level}));
  map.props[2].group=7;
  map.spawnpoints=[[1,-50],[5,20],[2,60]].map(([team,x],index)=>({index,active:true,x,y:-20,team}));
  map.colliders=[0,50].map((x,index)=>({index,active:true,x,y:-60,radius:20}));
  const locks={groups:[7],levels:[1],teams:[5],colliders:true},{props,spawnpoints,colliders}=structuredClone(map);
  assert.deepEqual(drawnAgain(map,part,locks),{polygons:[0,1],props:[1],spawns:[0,2],colliders:[]});
  const drawn={planes:drawingOf(map,frame),colliders:[[0,-100,20]] as [number,number,number][],spawns:[[2,-50,-20]] as [number,number,number][],
    props:[0,1].map(level=>({file:'other.png',support:0,at:[-60+80*level,-6],frame:'world',turn:0,box:[0,1,0,1],opacity:1,scaleX:1,scaleY:1,alpha:255,colour:[250,250,250],level,width:40,height:80})) as unknown as DrawnProp[]};
  const next=redrawPart(map,frame,part,drawn,{...options,locks}).map;
  assert.deepEqual(next.props.slice(0,2),[props[0],{...props[2],index:1}]);
  assert.deepEqual(next.props.slice(2).map(p=>[p.level,p.style]),[[0,2]]);
  assert.deepEqual(next.colliders,colliders);
  assert.deepEqual(next.spawnpoints,[{...spawnpoints[1],index:0},{index:1,active:true,x:-50,y:-20,team:2}]);
});

test('a crumb of ground in the air is left out, a platform and what goes on in the map stay',()=>{
  const map=mapOf([...slab(-600,0,600,160),...slab(-600,-300,-500,-280)]),frame=rasterFrame(map.polyBounds)!,part=partOutline(box(-200,-200,200,260),frame);
  const drawn=(...more:Point[][])=>({...nothing,planes:drawingOf(mapOf([...slab(-600,0,600,160),...more]),frame)});
  const made=(planes:ReturnType<typeof drawn>)=>{const {map:next,report}=redrawPart(map,frame,part,planes,options);return next.polygons.slice(-report.polygons);};
  const polygons=made(drawn(...slab(-104,-100,-88,-88),...slab(20,-120,100,-100)));
  assert.equal(at(polygons,-96,-94),undefined);
  assert.ok(at(polygons,60,-110),'the platform is there');
  assert.ok(at(made(drawn([{x:-104,y:2},{x:-96,y:-16},{x:-88,y:2}])),-96,-4),'a bump of the floor is there');
});

test('with both halves edited the other half gets the mirror image, joined to its own ground',()=>{
  const mirror={...uprightAxis(0),swapTeams:true},half=mapOf([...slab(-600,0,0,160),...slab(-300,-300,-160,-240)]);
  const map=mapOf([]);
  // The floor runs through the axis in one piece, and the right half lies four units lower than the left one at its end.
  map.polygons=[...mapOf([...slab(-600,0,600,160)]).polygons,...half.polygons.slice(2),...half.polygons.slice(2).map(p=>mirrorPolygon(p,mirror,true)),...mapOf(slab(-60,-400,60,-380)).polygons];
  Object.assign(map,compileMapSectors(map.polygons,{sectorsNum:25}),computeMapBounds(map));
  map.spawnpoints=[[1,-300],[5,-250],[2,300],[6,250]].map(([team,x],index)=>({index,active:true,x,y:-20,team}));
  const frame=rasterFrame(map.polyBounds)!,part=partOutline(box(-400,-340,-100,240),frame),before=structuredClone(map);
  const hill=mapOf([...slab(-600,0,600,160),[{x:-330,y:4},{x:-250,y:-120},{x:-170,y:4}]]);
  const {map:next}=redrawPart(map,frame,part,{props:[],colliders:[],spawns:[[1,-350,-20],[5,-250,-140]],planes:drawingOf(hill,frame)},options,mirror);
  assert.deepEqual(map,before);
  assert.deepEqual(next.spawnpoints.map(s=>[s.index,s.team,s.x]),[[0,1,-350],[1,5,-250],[2,2,350],[3,6,250]]);
  // What lies outside is the very same polygon, and nothing is covered twice or left open.
  assert.equal(next.polygons.filter(p=>map.polygons.includes(p)).length,2);
  const ground=next.polygons.filter(p=>p.polyType!==3);
  for(let x=-590;x<600;x+=9)for(let y=-330;y<230;y+=9){
    const here=ground.filter(({vertices:[a,b,c]})=>pointInTriInclusive(x+.13,y+.17,a,b,c)).length,there=ground.filter(({vertices:[a,b,c]})=>pointInTriInclusive(-x-.13,y+.17,a,b,c)).length;
    assert.ok(here<2&&here===there,JSON.stringify([x,y,here,there]));
  }
  assert.ok(at(next.polygons,250,-90)&&at(next.polygons,-250,-90)&&!at(next.polygons,230,-270),'the hill stands on both halves instead of the ledges');
});

test('a new polygon that reaches from one side of the part to another has the colours of the old ground at both',()=>{
  // Brightest in the middle, so that the ground at one side says nothing about the other.
  const map=mapOf([...slab(-600,0,0,160),...slab(0,0,600,160)]),frame=rasterFrame(map.polyBounds)!,part=partOutline(box(-200,-200,200,260),frame),red=(x:number)=>240-.3*Math.abs(x);
  for(const p of map.polygons)for(const v of p.vertices)v.color={r:red(v.x),g:90,b:60,a:255};
  const {map:next,report}=redrawPart(map,frame,part,{...nothing,planes:drawingOf(map,frame)},options),made=next.polygons.slice(-report.polygons);
  const border=made.flatMap(p=>p.vertices).filter(v=>Math.abs(Math.abs(v.x)-200)<.1);
  assert.ok(border.some(v=>v.x<0)&&border.some(v=>v.x>0));
  for(const v of border)assert.ok(Math.abs(v.color.r-red(v.x))<3,`${v.x},${v.y}: ${v.color.r}`);
});

test('shading over the old ground goes with it: no fringe in the air, no corner that its colour does not need, and the networks do not see it',()=>{
  const shaded=mapOf(slab(-600,0,600,160)),frame=rasterFrame(shaded.polyBounds)!,part=partOutline(box(-200,-200,200,260),frame);
  // Forty strips over the same ground, in its own colours.
  const strips=mapOf(Array.from({length:40},(_,i)=>slab(-600,4*i,600,4*i+4)).flat()).polygons.map(p=>({...p,polyType:3}));
  shaded.polygons.push(...strips);
  // The drawing goes on with ground that lies lower.
  const {map:next,report}=redrawPart(shaded,frame,part,{...nothing,planes:drawingOf(mapOf(slab(-600,30,600,160)),frame)},options),made=next.polygons.slice(-report.polygons);
  const ground=made.filter(p=>p.polyType!==3),middle=({vertices:[a,b,c]}:PmsPolygon)=>[(a.x+b.x+c.x)/3,(a.y+b.y+c.y)/3] as const;
  for(const p of made)if(p.polyType===3)assert.ok(at(ground,...middle(p)),JSON.stringify(middle(p)));
  assert.ok(new Set(ground.flatMap(p=>p.vertices).filter(v=>Math.abs(v.x+200)<.1).map(v=>v.y)).size<=6);
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'sms-part-'));
  try {
    const planes=(map:PmsMapData)=>{const file=path.join(folder,'part.planes');writePartToRedraw(map,box(-200,-200,200,260),{},file);return fs.readFileSync(file).subarray(0,2*frame.width*frame.height);};
    assert.deepEqual(planes(shaded),planes(mapOf(slab(-600,0,600,160))));
  } finally { fs.rmSync(folder,{recursive:true,force:true}); }
});

test('what the page gets of a drawing makes the same map as the whole drawing',()=>{
  const map=mapOf([...slab(-600,0,600,160),...slab(-300,-300,-100,-240)]),frame=rasterFrame(map.polyBounds)!,part=partOutline(box(-100,-100,120,100),frame);
  const planes=drawingOf(mapOf([...slab(-600,3,600,157),[{x:-50,y:4},{x:0,y:-80},{x:50,y:4}]]),frame),cut=cutDrawing(planes,frame,part);
  assert.ok(cut.planes.length<planes.length);
  assert.deepEqual(redrawPart(map,frame,part,{...nothing,planes:wholeDrawing(cut,frame)},options),redrawPart(map,frame,part,{...nothing,planes},options));
});

test('it is known before how many polygons fit, and afterwards which bot points stand in the ground',()=>{
  const map=mapOf([...slab(-600,0,600,160),...slab(-100,-100,-50,-50)]),part=partOutline(box(-200,-200,200,260),rasterFrame(map.polyBounds)!);
  // Two polygons go, and the two of the floor are cut into about four each.
  assert.equal(polygonRoom(map,part,false),5000-(4-2+2*4));
  assert.equal(polygonRoom(map,part,true),(5000-(4+2*(-2+2*4)))/2);
  map.waypoints=[[0,-60],[0,20],[80,-60]].map(([x,y],index)=>({index:index+1,active:true,id:index+1,x,y,left:false,right:false,up:false,down:false,jetpack:false,pathNum:1,action:0,connections:[]}));
  const next={...map,polygons:[...map.polygons,...mapOf(slab(-20,-80,20,-10)).polygons]};
  assert.deepEqual(buriedWaypoints(map,next),[0]);
});

test('the worker is told what lies in the part',()=>{
  const map=mapOf(slab(-600,0,600,160)),folder=fs.mkdtempSync(path.join(os.tmpdir(),'sms-part-'));
  try {
    map.scenery=[{index:1,filename:'tree.png',date:0,usedCount:2}];
    map.props=[-400,-20].map((x,index)=>({index,active:true,style:1,width:40,height:80,x,y:-80,rotation:0,scaleX:1,scaleY:1,alpha:255,color:{r:10,g:20,b:30,a:255},level:1}));
    map.spawnpoints=[[1,-300],[5,20]].map(([team,x],index)=>({index,active:true,x,y:-20,team}));
    const file=path.join(folder,'part.planes'),{frame,part,request}=writePartToRedraw(map,box(-200,-200,200,900),{},file)!;
    assert.deepEqual(frame,rasterFrame(map.polyBounds));
    assert.deepEqual(part,partOutline(box(-200,-200,200,900),frame));
    assert.deepEqual([request.wanted,request.map.inside,request.map.spawns.length,request.map.props.length],[1,[[5,20,-20]],2,2]);
    assert.deepEqual(request.map.props[0],{file:'tree.png',colour:[10,20,30]});
    assert.equal(fs.statSync(file).size,18*frame.width*frame.height);
    assert.equal(request.map.planes,file);
  } finally { fs.rmSync(folder,{recursive:true,force:true}); }
});
