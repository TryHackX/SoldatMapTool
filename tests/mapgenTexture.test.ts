import test from 'node:test';
import assert from 'node:assert/strict';
import { createPolygonFromPoints } from '../src/shared/pmsCompiler';
import type { PmsMapData, PmsPolygon } from '../src/shared/pmsParser';
import { createEmptyMap } from '../src/shared/emptyMap';
import { PLANE, PLANE_COUNT, rasteriseMap, type MapRaster } from '../src/shared/mapgen/raster';
import { SCENERY_PLANES } from '../src/shared/mapgen/sceneryPlanes';
import { TEXTURE_LEVELS, TEXTURE_PLANES, TEXTURE_ZERO, frameOffset, texturePlanes } from '../src/shared/mapgen/texturePlanes';
import {
  DRAWN_TEXTURE_PLANES, bentPlainGround, drawnTextureField, smearedGround, textureDisplacement, type TextureField,
} from '../src/shared/mapgen/textureLayout';
import { DATASET_PLANES, DRAWN_PLANE_COUNT, TEXTURE_PLANE_AT, datasetPlanes } from '../src/shared/mapgen/datasetPlanes';
import { assembleMap, type DrawnMap } from '../src/shared/mapgen/assemble';

function quad(left:number,top:number,right:number,bottom:number,uv:(x:number,y:number)=>[number,number],alpha=255):PmsPolygon[] {
  const corners=[{x:left,y:top},{x:right,y:top},{x:right,y:bottom},{x:left,y:bottom}];
  return [[0,1,2],[0,2,3]].map(ids=>{
    const p=createPolygonFromPoints(ids.map(i=>corners[i]) as [typeof corners[0],typeof corners[0],typeof corners[0]],
      {polyType:0,color:{r:200,g:150,b:100,a:alpha}});
    for(const v of p.vertices){v.color={r:200,g:150,b:100,a:alpha};[v.u,v.v]=uv(v.x,v.y);}
    return p;
  });
}
const mapOf=(polygons:PmsPolygon[]):PmsMapData=>({...createEmptyMap(),polygons});
const frame={left:-64,top:-64,width:96,height:64};
const area=frame.width*frame.height;
const at=(x:number,y:number)=>Math.floor((y-frame.top)/4)*frame.width+Math.floor((x-frame.left)/4);
const level=(value:number)=>Math.round(value*TEXTURE_LEVELS)+TEXTURE_ZERO;
const plain=(x:number,y:number):[number,number]=>[x/128,y/128];

test('texture planes: a plain mapping is 1, 0, 0, 1 and its phase runs with the ground',()=>{
  const planes=texturePlanes(mapOf(quad(0,0,256,128,plain)),frame,[128,128]);
  assert.equal(planes.length,TEXTURE_PLANES*area);
  const i=at(66,34);
  assert.deepEqual([0,1,2,3].map(c=>planes[c*area+i]),[level(1),level(0),level(0),level(1)]);
  // The pixel centre is at x = 66, y = 34: 66 / 128 and 34 / 128 of a repeat.
  assert.equal(planes[4*area+i],Math.round(66/128*256));
  assert.equal(planes[5*area+i],Math.round(34/128*256));
  // Sky keeps the plain slopes and no phase.
  const sky=at(-40,-40);
  assert.deepEqual([0,1,2,3,4,5].map(c=>planes[c*area+sky]),[level(1),level(0),level(0),level(1),0,0]);
});

test('texture planes: a turned and a stretched texture, measured against the usual scale',()=>{
  // The texture turned a quarter: u runs down, v runs to the left. And twice as large along v.
  const turned=texturePlanes(mapOf(quad(0,0,256,128,(x,y)=>[y/128,-x/256])),frame,[128,128]);
  const i=at(66,34);
  assert.deepEqual([0,1,2,3].map(c=>turned[c*area+i]),[level(0),level(1),level(-.5),level(0)]);
  // A faint overlay does not take over the texture of the ground below it.
  const ground=quad(0,0,256,128,plain),haze=quad(0,0,256,128,(x,y)=>[y/128,x/128],40);
  const kept=texturePlanes(mapOf([...ground,...haze]),frame,[128,128]);
  assert.deepEqual([0,1,2,3].map(c=>kept[c*area+i]),[level(1),level(0),level(0),level(1)]);
  // Alone, it is all there is.
  const alone=texturePlanes(mapOf(haze),frame,[128,128]);
  assert.deepEqual([0,1].map(c=>alone[c*area+i]),[level(0),level(1)]);
});

function ground(uv=plain):MapRaster {
  const raster=rasteriseMap(mapOf(quad(0,0,256,128,uv)),frame,[128,128],[0,0])!;
  return {...raster,planes:Uint8Array.from(raster.planes),uvOffset:frameOffset(frame,[128,128])};
}
/** A field with the same slopes everywhere and no certain phase. */
function field(slopes:[number,number,number,number]):TextureField {
  const slope=new Float32Array(4*area);
  for(let c=0;c<4;c++)slope.fill(slopes[c],c*area,(c+1)*area);
  return {width:frame.width,height:frame.height,slope,phase:new Float32Array(8*area)};
}
/** The place within one repeat, in 256 levels. */
const levels=(plane:Float32Array)=>Uint8Array.from(plane,v=>Math.round(v*256)&255);
const circular=(a:number,b:number)=>{const d=Math.abs(a-b)%256;return Math.min(d,256-d);};

test('a plain field leaves the texture plain, also when it is plain and mirrored or a little noisy',()=>{
  for(const slopes of [[1,0,0,1],[-1,0,0,1],[1.05,-.04,.03,.96]] as [number,number,number,number][]){
    const report=textureDisplacement(ground(),field(slopes));
    assert.equal(report.strength,0);
    assert.ok(report.shift.every(plane=>plane.every(v=>v===0)));
  }
});

test('slopes bend the texture: the displacement grows along the ground as the slope says',()=>{
  // u gains half a world unit per unit of y on top of the plain mapping.
  const report=textureDisplacement(ground(),field([1,.5,0,1]));
  assert.ok(report.strength>.1);
  const [du,dv]=report.shift.map(levels);
  // 64 units further down the displacement is 32 units larger: a quarter repeat, 64 levels.
  assert.ok(circular((du[at(130,98)]-du[at(130,34)]+256)%256,64)<=3,String([du[at(130,34)],du[at(130,98)]]));
  // Along x nothing changes, and v stays plain.
  assert.ok(circular(du[at(40,66)],du[at(200,66)])<=3);
  assert.ok(circular(dv[at(130,98)],dv[at(130,34)])<=2);
  // The air has the shift of the ground beside it, for pockets that the vectoriser fills.
  for(const plane of report.shift)assert.equal(plane[at(260,66)],plane[at(254,66)]);
  assert.notEqual(report.shift[0][at(260,66)],0);
});

test('a certain phase places the picture: the same part of it shows along the whole floor',()=>{
  // The field knows which row of the picture is shown: a quarter of it below the plain mapping.
  const drawnField=field([1,0,0,1]),shownAt=(y:number)=>(Math.floor((y-frame.top)/4)*4+2)/128+.25;
  for(let i=0;i<area;i++){
    const angle=2*Math.PI*shownAt(frame.top+4*Math.floor(i/frame.width));
    drawnField.phase[2*area+i]=Math.cos(angle);drawnField.phase[3*area+i]=Math.sin(angle);
  }
  const report=textureDisplacement(ground(),drawnField);
  assert.ok(report.anchored>.4);
  const dv=levels(report.shift[1]);
  for(const [x,y] of [[30,18],[130,66],[220,110]]){
    // Picture phase = displacement + where the plain mapping of the frame would be.
    const shown=dv[at(x,y)]/256+(Math.floor(y/4)*4+2-frame.top)/128,off=shown-shownAt(y);
    assert.ok(Math.abs(off-Math.round(off))<.03,x+','+y+' '+shown);
  }
  // The same through the displacement phase: a steady shift of half a repeat along u.
  const shifted=field([1,0,0,1]);
  for(let i=0;i<area;i++){shifted.phase[4*area+i]=-1;shifted.phase[5*area+i]=0;shifted.phase[6*area+i]=1;}
  const [du,still]=textureDisplacement(ground(),shifted).shift.map(levels);
  assert.ok(circular(du[at(130,66)],128)<=2&&circular(du[at(30,18)],128)<=2);
  assert.ok(circular(still[at(130,66)],0)<=2);
});

test('fields from bytes: a library map knows its picture phase, a drawn map says how sure it is',()=>{
  const bytes=texturePlanes(mapOf(quad(0,0,256,128,(x,y)=>[x/128+.25,y/128])),frame,[128,128]);
  const i=at(66,34);
  assert.equal(bytes[i],level(1));
  assert.ok(Math.abs(circular(bytes[4*area+i],(66/128+.25)*256))<=3,String(bytes[4*area+i]));
  const drawn=new Uint8Array(DRAWN_TEXTURE_PLANES*area).fill(128);
  drawn[i]=level(.5);drawn[4*area+i]=255;drawn[5*area+i]=1;
  const read=drawnTextureField(drawn,frame.width,frame.height);
  assert.deepEqual([read.slope[i],read.phase[i],read.phase[area+i],read.phase[2*area+i]],[.5,1,-1,0]);
  assert.throws(()=>textureDisplacement(ground(),{...read,width:8}),/does not fit/);
});

test('dataset planes are the raster, the scenery and the texture field in one block',()=>{
  const map=mapOf(quad(0,0,256,128,plain));
  const {planes}=datasetPlanes(map,frame,()=>.6)!;
  assert.equal(planes.length,DATASET_PLANES.length*area);
  assert.equal(DATASET_PLANES.length,PLANE_COUNT+SCENERY_PLANES+TEXTURE_PLANES);
  assert.equal(TEXTURE_PLANE_AT,PLANE_COUNT+SCENERY_PLANES);
  assert.equal(DRAWN_PLANE_COUNT,PLANE_COUNT+SCENERY_PLANES+DRAWN_TEXTURE_PLANES);
  // Everything but the displacement is the raster as it is.
  assert.deepEqual(Array.from(planes.subarray(0,PLANE.du*area)),Array.from(rasteriseMap(map,frame)!.planes.subarray(0,PLANE.du*area)));
  assert.equal(planes[TEXTURE_PLANE_AT*area+at(66,34)],level(1));
  assert.deepEqual(DATASET_PLANES.slice(-6),['ja','jb','jc','jd','ua','va']);
});

test('dataset displacement: plain ground is zero, the start of the mapping is kept apart, one polygon owns a pixel',()=>{
  const i=at(66,34);
  const du=(made:{planes:Uint8Array})=>made.planes[PLANE.du*area+i],dv=(made:{planes:Uint8Array})=>made.planes[PLANE.dv*area+i];
  // A plain mapping that starts at the world origin. The corner of the frame is 64 units to the
  // left and above: half a repeat, which is the offset of the map and no displacement.
  const world=datasetPlanes(mapOf(quad(0,0,256,128,plain)),frame,()=>.6)!;
  assert.deepEqual([du(world),dv(world),...world.uvOffset],[0,0,.5,.5]);
  // The same mapping moved with the frame has no offset either, wherever the map lies.
  const moved=datasetPlanes(mapOf(quad(0,0,256,128,(x,y)=>[(x-frame.left)/128,(y-frame.top)/128])),frame,()=>.6)!;
  assert.deepEqual([du(moved),dv(moved),...moved.uvOffset],[0,0,0,0]);
  // Two thirds of the ground plain, one third with the texture moved by a quarter repeat.
  const mixed=datasetPlanes(mapOf([...quad(0,0,176,128,plain),...quad(176,0,256,128,(x,y)=>[x/128+.25,y/128])]),frame,()=>.6)!;
  assert.deepEqual([du(mixed),mixed.planes[PLANE.du*area+at(220,34)],...mixed.uvOffset],[0,64,.5,.5]);
  // Displacement, the plain mapping of the frame and the offset together are the picture phase.
  const bent=datasetPlanes(mapOf(quad(0,0,256,128,(x,y)=>[x/128+y/256+.3,y/100])),frame,()=>.6,[128,128])!;
  for(const [x,y] of [[30,18],[130,66],[220,110]]){
    const k=at(x,y),col=Math.floor((x-frame.left)/4)+.5,row=Math.floor((y-frame.top)/4)+.5;
    const u=(bent.planes[PLANE.du*area+k]/256+col*4/128+bent.uvOffset[0])%1;
    const v=(bent.planes[PLANE.dv*area+k]/256+row*4/128+bent.uvOffset[1])%1;
    const eu=Math.abs(u-bent.planes[(TEXTURE_PLANE_AT+4)*area+k]/256),ev=Math.abs(v-bent.planes[(TEXTURE_PLANE_AT+5)*area+k]/256);
    assert.ok(Math.min(eu,1-eu)<.01&&Math.min(ev,1-ev)<.01,[x,y,eu,ev].join());
  }
  // An invisible polygon on top does not take over the displacement of the ground below it.
  const ghost=quad(0,0,256,128,(x,y)=>[x/128+.4,y/128],0);
  const covered=datasetPlanes(mapOf([...quad(0,0,256,128,plain),...ghost]),frame,()=>.6)!;
  assert.deepEqual([du(covered),dv(covered),...covered.uvOffset],[0,0,.5,.5]);
  // Nothing is written into the sky.
  assert.equal(world.planes[PLANE.du*area+at(-40,-40)],0);
});

test('the offset of a map moves the whole texture, and a certain picture phase is read against it',()=>{
  const raster=ground();
  const globals={texture:'rock.bmp',uvScaleX:128,uvScaleY:128,skyTop:[0,0,0] as [number,number,number],
    skyBottom:[0,0,0] as [number,number,number],weather:0,steps:0,jet:0,grenades:0,medikits:0};
  const base={left:frame.left,top:frame.top,width:frame.width,height:frame.height,spawns:[],props:[],colliders:[]};
  const moved=assembleMap({...base,planes:Uint8Array.from(raster.planes),globals:{...globals,uvOffsetX:.25,uvOffsetY:.5}},
    {pictureSize:()=>undefined});
  for(const p of moved.map.polygons)for(const v of p.vertices){
    assert.ok(Math.abs(v.u-(v.x-frame.left)/128-.25)<1e-6);
    assert.ok(Math.abs(v.v-(v.y-frame.top)/128-.5)<1e-6);
  }
  // A field that knows the picture phase everywhere gives that picture, whatever offset the map has.
  const planes=new Uint8Array(DRAWN_PLANE_COUNT*area);
  planes.set(raster.planes);
  const texture=planes.subarray(TEXTURE_PLANE_AT*area);
  texture.fill(128);
  texture.fill(level(1),0,area);texture.fill(level(1),3*area,4*area);
  // Picture phase of a plain mapping that starts at the world origin, as unit vectors.
  for(let y=0;y<frame.height;y++)for(let x=0;x<frame.width;x++){
    const k=y*frame.width+x,u=(frame.left+(x+.5)*4)/128*2*Math.PI,v=(frame.top+(y+.5)*4)/128*2*Math.PI;
    texture[4*area+k]=Math.round(128+127*Math.cos(u));texture[5*area+k]=Math.round(128+127*Math.sin(u));
    texture[6*area+k]=Math.round(128+127*Math.cos(v));texture[7*area+k]=Math.round(128+127*Math.sin(v));
  }
  for(const offset of [0,.3]){
    const placed=assembleMap({...base,planes:Uint8Array.from(planes),globals:{...globals,uvOffsetX:offset,uvOffsetY:offset}},
      {pictureSize:()=>undefined});
    assert.ok(placed.report.texturePlaced>.9);
    for(const p of placed.map.polygons)for(const v of p.vertices){
      const u=v.u-v.x/128,w=v.v-v.y/128;
      assert.ok(Math.abs(u-Math.round(u))<.02&&Math.abs(w-Math.round(w))<.02,[offset,u,w].join());
    }
  }
});

test('assembling a drawn map uses its texture field, and a map without one stays plain',()=>{
  const raster=ground();
  const globals={texture:'rock.bmp',uvScaleX:128,uvScaleY:128,skyTop:[0,0,0] as [number,number,number],
    skyBottom:[0,0,0] as [number,number,number],weather:0,steps:0,jet:0,grenades:0,medikits:0};
  const base={left:frame.left,top:frame.top,width:frame.width,height:frame.height,spawns:[],props:[],colliders:[],globals};
  const flat=assembleMap({...base,planes:Uint8Array.from(raster.planes)},{pictureSize:()=>undefined});
  assert.deepEqual([flat.report.textureBend,flat.report.texturePlaced],[0,0]);
  // Plain: the texture starts at the corner of the frame and runs with the ground.
  for(const p of flat.map.polygons)for(const v of p.vertices)assert.ok(Math.abs(v.u-(v.x-frame.left)/128)<1e-6);
  // The same ground with a field that leans the texture: u = x / 128 + y / 256.
  const planes=new Uint8Array(DRAWN_PLANE_COUNT*area);
  planes.set(raster.planes);
  const texture=planes.subarray(TEXTURE_PLANE_AT*area);
  texture.fill(128);
  texture.fill(level(1),0,area);texture.fill(level(.5),area,2*area);texture.fill(level(1),3*area,4*area);
  const bent=assembleMap({...base,planes},{pictureSize:()=>undefined});
  assert.ok(bent.report.textureBend>.1);
  // Every polygon carries the slope: u changes by half a unit of the plain mapping per unit of y.
  let checked=0;
  for(const p of bent.map.polygons){
    const [a,b,c]=p.vertices,det=(b.x-a.x)*(c.y-a.y)-(c.x-a.x)*(b.y-a.y);
    if(Math.abs(det)<2000)continue;
    const uy=((c.u-a.u)*(b.x-a.x)-(b.u-a.u)*(c.x-a.x))/det*128;
    assert.ok(Math.abs(uy-.5)<.12,String(uy));
    checked++;
  }
  assert.ok(checked>0);
});

/** A raster of solid, painted ground where `solid` says so, without any texture displacement yet. */
function bare(width:number,height:number,solid:(x:number,y:number)=>boolean):MapRaster {
  const size=width*height,planes=new Uint8Array(PLANE_COUNT*size);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++)if(solid(x,y)){
    const i=y*width+x;
    planes[PLANE.kind*size+i]=1;planes[PLANE.cover*size+i]=255;planes[PLANE.alpha*size+i]=255;
  }
  return {left:0,top:0,width,height,planes,uvScale:128,uvScaleY:128,uvOffset:[0,0]};
}
const steps=(plane:Uint8Array,from:number,count:number)=>
  Array.from({length:count},(_,k)=>{const d=(plane[from+k+1]-plane[from+k]+256)%256;return d>128?d-256:d;});

test('a long front keeps its slope from end to end and is not torn between two repeats',()=>{
  const W=4096,H=32,size=W*H,turn=1120;
  for(const real of [1.5,1.51]){
    // The texture is stretched along the first part of the front and plain after it. The field
    // knows the displacement everywhere. In the second run its slopes are a little off, as a byte
    // would round them, while the phases stay exact.
    const raster=bare(W,H,()=>true);
    const slope=new Float32Array(4*size),phase=new Float32Array(8*size);
    for(let y=0;y<H;y++)for(let x=0;x<W;x++){
      const i=y*W+x,world=(Math.min(x,turn)+.5)*4,angle=2*Math.PI*(real-1)*world/128;
      slope[i]=x<turn?1.5:1;slope[3*size+i]=1;
      phase[4*size+i]=Math.cos(angle);phase[5*size+i]=Math.sin(angle);phase[6*size+i]=1;
    }
    const report=textureDisplacement(raster,{width:W,height:H,slope,phase});
    assert.ok(report.anchored>.9);
    const du=levels(report.shift[0]).subarray(16*W,17*W);
    // Four levels per pixel while it is stretched (half a world unit per unit), none after.
    const expected=(real-1)*4/128*256;
    for(const delta of steps(du,8,turn-24))assert.ok(Math.abs(delta-expected)<=3,real+' stretched '+delta);
    for(const delta of steps(du,turn+16,W-turn-32))assert.ok(Math.abs(delta)<=2,real+' plain '+delta);
  }
});

test('pieces of ground that do not touch are laid out apart, however close they are',()=>{
  // Two fronts eight rows apart: the upper one stretched, the lower one plain, no phase known.
  const W=4096,H=72,size=W*H;
  const raster=bare(W,H,(_,y)=>y<32||y>=40);
  const slope=new Float32Array(4*size);
  for(let y=0;y<H;y++)for(let x=0;x<W;x++){const i=y*W+x;slope[i]=y<32?1.5:1;slope[3*size+i]=1;}
  const started=Date.now();
  const du=levels(textureDisplacement(raster,{width:W,height:H,slope,phase:new Float32Array(8*size)}).shift[0]);
  assert.ok(Date.now()-started<30_000,'took '+(Date.now()-started)+' ms');
  const row=(y:number)=>du.subarray(y*W,(y+1)*W);
  // Over 64 world units in the middle: a quarter repeat on the stretched front, nothing on the plain one.
  const change=(plane:Uint8Array)=>steps(plane,2040,16).reduce((a,b)=>a+b,0);
  assert.ok(Math.abs(change(row(16))-64)<=3,String(change(row(16))));
  assert.ok(Math.abs(change(row(56)))<=1,String(change(row(56))));
});

function phaseBytes(bytes:Uint8Array,i:number,size:number,turns:number,length=1){
  bytes[i]=128+Math.round(127*length*Math.cos(2*Math.PI*turns));
  bytes[i+size]=128+Math.round(127*length*Math.sin(2*Math.PI*turns));
}

test('four pixels of uncertain phase do not start a new repeat on a long front',()=>{
  const W=4096,H=8,n=W*H,raster=bare(W,H,()=>true),bytes=new Uint8Array(DRAWN_TEXTURE_PLANES*n).fill(128);
  // The byte slope rounds 1.51 to 1.5. By the gap the integrated error exceeds half a repeat.
  bytes.fill(level(1.51),0,n);bytes.fill(level(1),3*n,4*n);bytes.fill(255,10*n,11*n);
  for(let i=0;i<n;i++){
    const x=i%W;
    if(x<2464||x>=2468)phaseBytes(bytes,8*n+i,n,(x+.5)*4*.51/128);
  }
  const du=levels(textureDisplacement(raster,drawnTextureField(bytes,W,H)).shift[0]);
  for(const delta of steps(du,2456,22))assert.ok(Math.abs(delta-4.08)<2,String(delta));
});

test('one pixel of air separates both the solution and the phase alignment of two islands',()=>{
  const W=96,H=24,n=W*H;
  // Both edges occupy the same four-row cell. Only the upper island knows the picture phase.
  for(const overlap of [false,true]){
    const raster=bare(W,H,(_,y)=>y!==9),bytes=new Uint8Array(DRAWN_TEXTURE_PLANES*n).fill(128);
    bytes.fill(level(1),0,n);bytes.fill(level(1),3*n,4*n);
    for(let i=0;i<n;i++){
      const upper=i<9*W;
      if(upper&&overlap)phaseBytes(bytes,4*n+i,n,(i%W+.5)*4/128+.25,.9);
      phaseBytes(bytes,8*n+i,n,upper&&!overlap ? .25 : 0);
    }
    const du=levels(textureDisplacement(raster,drawnTextureField(bytes,W,H)).shift[0]);
    assert.deepEqual([4,8,10,20].map(y=>du[y*W+60]),[64,64,0,0]);
  }
});

test('a quantised scale keeps the picture moving forward where phase confidence changes',()=>{
  const decoded=128*2**(5/16);
  for(const axis of [0,1]){
    const W=axis?24:2048,H=axis?2048:24,n=W*H,raster=bare(W,H,()=>true);
    const scale=axis?162.3:155.8,bytes=new Uint8Array(DRAWN_TEXTURE_PLANES*n).fill(128);
    if(axis)raster.uvScaleY=decoded;else raster.uvScale=decoded;
    raster.uvOffset=[.25,.25];
    bytes.fill(level(axis ? 1 : .75),0,n);bytes.fill(level(axis ? .75 : 1),3*n,4*n);
    for(let i=0;i<n;i++){
      const x=axis?Math.floor(i/W):i%W,pos=(x+.5)*4,turns=.75*pos/scale;
      phaseBytes(bytes,(4+2*axis)*n+i,n,turns+.25,x<536 ? .9 : 1);
      phaseBytes(bytes,(8+2*axis)*n+i,n,turns-pos/scale,x<536 ? 1 : .9);
    }
    const plane=levels(textureDisplacement(raster,drawnTextureField(bytes,W,H)).shift[axis]);
    const line=Uint8Array.from({length:2048},(_,x)=>plane[x*(axis?W:1)]);
    const expected=4*(.75/scale-1/decoded)*256;
    for(const delta of steps(line,524,24))assert.ok(Math.abs(delta-expected)<1.5,String([axis,delta]));
    for(const x of [32,512,1024,2000])assert.ok(circular(line[x],(x+.5)*expected)<2,String([axis,x,line[x]]));
  }
});

/** A drawn map of `raster` whose texture field is written by `paint` as bytes. */
function drawnMap(raster:MapRaster,paint:(texture:Uint8Array,size:number)=>void):DrawnMap {
  const {width,height,left,top}=raster,size=width*height,planes=new Uint8Array(DRAWN_PLANE_COUNT*size);
  planes.set(raster.planes);
  const texture=planes.subarray(TEXTURE_PLANE_AT*size);
  texture.fill(128);
  paint(texture,size);
  return {left,top,width,height,planes,spawns:[],props:[],colliders:[],globals:null};
}

test('phases that contradict each other do not bend ground that was drawn plain',()=>{
  const W=256,H=64;
  const drawn=drawnMap(bare(W,H,()=>true),(texture,size)=>{
    texture.fill(level(1),0,size);texture.fill(level(1),3*size,4*size);
    // Certain of a phase in every patch of 64 units, and a tenth of a repeat off in turn.
    for(let i=0;i<size;i++){
      const off=(i%W>>4)+(Math.floor(i/W)>>4)&1?.1:-.1;
      phaseBytes(texture,8*size+i,size,off);phaseBytes(texture,10*size+i,size,-off);
    }
  });
  const {report}=assembleMap(drawn,{pictureSize:()=>undefined});
  assert.ok(report.texturePlaced>.9);
  assert.ok(report.plainBent<.1,String(report.plainBent));
});

test('a turned texture needs few polygons, also over a pocket of air that is filled',()=>{
  const W=312,H=312,slopes=[0,1,-1,0];
  const drawn=drawnMap(bare(W,H,(x,y)=>!(x===200&&y===201)),(texture,size)=>
    slopes.forEach((slope,c)=>texture.fill(level(slope),c*size,(c+1)*size)));
  const {map,report}=assembleMap(drawn,{maxPolygons:2800,pictureSize:()=>undefined});
  assert.ok(report.polygons<100,String(report.polygons));
  const made=texturePlanes(map,drawn,[128,128]),size=W*H;
  let right=0;
  for(let i=0;i<size;i++)if(slopes.every((slope,c)=>Math.abs((made[c*size+i]-TEXTURE_ZERO)/TEXTURE_LEVELS-slope)<.15))right++;
  assert.ok(right>.9*size,String(right/size));
});

test('the report counts the plain ground on which the finished polygons bend the texture',()=>{
  const raster=ground(),drawnPlain=field([1,0,0,1]);
  const made=(polygons:PmsPolygon[])=>texturePlanes(mapOf(polygons),raster,[128,128]);
  const map=made([...quad(0,0,192,128,plain),...quad(192,0,256,128,(x,y)=>[x/128+.3*y/128,y/128])]);
  assert.ok(Math.abs(bentPlainGround(map,raster,drawnPlain)-.25)<.02);
  // Ground that was drawn bent is not counted, mirrored ground is plain.
  assert.equal(bentPlainGround(map,raster,field([1,.3,0,1])),0);
  assert.equal(bentPlainGround(made(quad(0,0,256,128,(x,y)=>[-x/128,y/128])),raster,drawnPlain),0);
});

test('ground counts as smeared where the texture is pulled or squeezed beyond double, however it is turned',()=>{
  const raster=ground(),share=(uv:(x:number,y:number)=>[number,number])=>
    smearedGround(texturePlanes(mapOf([...quad(0,0,192,128,plain),...quad(192,0,256,128,uv)]),raster,[128,128]),raster);
  // Turned by 45 degrees, at the usual size, mirrored, and pulled along the turned axis.
  const r=Math.SQRT1_2/128;
  assert.equal(share((x,y)=>[(x+y)*r,(y-x)*r]),0);
  assert.equal(share((x,y)=>[-x/128,y/128]),0);
  assert.ok(Math.abs(share((x,y)=>[(x+y)*r*.3,(y-x)*r])-.25)<.02);
  assert.ok(Math.abs(share((x,y)=>[(x+y)*r*2.4,(y-x)*r])-.25)<.02);
});

/** A drawing of solid ground whose slopes are `at`, averaged over nine by nine pixels like the
 * network learns them, and never sure of a phase. */
function averaged(W:number,H:number,at:(x:number,y:number)=>number[]):DrawnMap {
  return drawnMap(bare(W,H,()=>true),(texture,size)=>{
    for(let y=0;y<H;y++)for(let x=0;x<W;x++){
      const sum=[0,0,0,0];
      for(let k=0;k<81;k++)at(x+k%9-4,y+Math.floor(k/9)-4).forEach((v,c)=>{sum[c]+=v/81;});
      sum.forEach((v,c)=>{texture[c*size+y*W+x]=level(v);});
    }
  });
}

test('ground drawn partly mirrored is not smeared where the two hands meet',()=>{
  // Patches of 128 units in a chequered pattern, so that no fold of the texture can join them.
  const drawn=averaged(192,96,(x,y)=>[(x>>5)+(y>>5)&1?-1:1,0,0,1]);
  const {report}=assembleMap(drawn,{pictureSize:()=>undefined});
  assert.ok(report.smeared<.01&&report.plainBent<.05,String([report.smeared,report.plainBent]));
});

test('a direction that the mean of the slopes made short gets its size back, and the turn stays',()=>{
  const c=Math.cos(.5),s=Math.sin(.5);
  // Turned by half a radian, and the stretch along v is a fifth of what it should be.
  const short=assembleMap(averaged(96,64,()=>[c,-s,.2*s,.2*c]),{pictureSize:()=>undefined});
  assert.equal(short.report.smeared,0);
  const made=texturePlanes(short.map,{left:0,top:0,width:96,height:64},[128,128]),i=32*96+48;
  [c,-s,s,c].forEach((slope,p)=>assert.ok(Math.abs((made[p*96*64+i]-TEXTURE_ZERO)/TEXTURE_LEVELS-slope)<.05,String(p)));
  // A stretch that mappers use stays as it was drawn.
  const drawn=assembleMap(averaged(96,64,()=>[1,0,0,.75]),{pictureSize:()=>undefined});
  assert.ok(drawn.map.polygons.every(p=>p.vertices.every(v=>Math.abs((v.v-p.vertices[0].v)-(v.y-p.vertices[0].y)*.75/128)<.04)));
});

test('a band of the picture follows a bent outline',()=>{
  // The texture leans with a slope of one half: v is a quarter along y = x / 2 + 40, all the way.
  const W=256,H=192,n=W*H,on=(x:number,y:number)=>y*4>=x*2+40;
  const band=drawnMap(bare(W,H,on),(texture,size)=>{
    const values=[1,0,-.5,1];
    values.forEach((slope,c)=>texture.fill(level(slope),c*size,(c+1)*size));
    for(let i=0;i<size;i++)phaseBytes(texture,6*size+i,size,.25+((Math.floor(i/W)+.5)*4-(i%W+.5)*2-40)/128);
  });
  const {map,report}=assembleMap(band,{pictureSize:()=>undefined});
  assert.equal(report.smeared,0);
  const made=texturePlanes(map,{left:0,top:0,width:W,height:H},[128,128]);
  for(const x of [20,100,180,240]){
    const y=Math.ceil((x*2+40)/4)+3,phase=made[5*n+y*W+x]/256,wanted=.25+((y+.5)*4-(x+.5)*2-40)/128;
    assert.ok(Math.abs(phase-wanted-Math.round(phase-wanted))<.03,String([x,phase,wanted]));
  }
});

test('phases that ask for one part of the picture all over the ground do not pull it into stripes',()=>{
  const drawn=drawnMap(bare(192,96,()=>true),(texture,size)=>{
    texture.fill(level(1),0,size);texture.fill(level(1),3*size,4*size);
    for(let i=0;i<size;i++)phaseBytes(texture,6*size+i,size,.25);
  });
  const {report}=assembleMap(drawn,{pictureSize:()=>undefined});
  assert.ok(report.smeared<.01&&report.plainBent<.01,String([report.smeared,report.plainBent]));
});

test('the same drawing assembles to the same file, and a start is tested where the file puts it',()=>{
  const raster=ground();
  const base={left:frame.left,top:frame.top,width:frame.width,height:frame.height,props:[],colliders:[],globals:null};
  const spawns:[number,number,number][]=[[1,40.4,-20.2],[2,255.7,40]];
  const once=assembleMap({...base,spawns,planes:Uint8Array.from(raster.planes)},{pictureSize:()=>undefined});
  const again=assembleMap({...base,spawns,planes:Uint8Array.from(raster.planes)},{pictureSize:()=>undefined});
  assert.equal(once.map.randomId,again.map.randomId);
  assert.equal(once.map.crc32,again.map.crc32);
  assert.ok(once.map.randomId>0);
  // x = 255.7 is air, but the file stores 256, which is the first column of... nothing: the ground
  // ends at 256, so the start stays where it is. One unit to the left it would be inside and lifted.
  assert.deepEqual(once.map.spawnpoints.map(s=>[s.team,s.x,s.y]),[[1,40,-20],[2,256,40]]);
  const inside=assembleMap({...base,spawns:[[2,254.6,40]],planes:Uint8Array.from(raster.planes)},{pictureSize:()=>undefined});
  assert.equal(inside.report.movedSpawns,1);
  assert.ok(inside.map.spawnpoints[0].y<0);
});

test('a start is not left inside rock that only the finished polygons have',()=>{
  // A block with one pixel of air in it, and a start drawn in that pocket. Repairing the outline
  // fills the pocket, so the planes still show air where the file has rock.
  const raster=bare(32,32,(x,y)=>x>2&&x<28&&y>5&&y<28&&!(x===15&&y===12));
  const {map,report}=assembleMap({left:0,top:0,width:32,height:32,planes:Uint8Array.from(raster.planes),spawns:[[1,61,49]],
    props:[],colliders:[],globals:null},{pictureSize:()=>undefined});
  const inside=(x:number,y:number)=>map.polygons.some(({vertices:v})=>{
    const d=v.map((p,i)=>(x-p.x)*(v[(i+1)%3].y-p.y)-(y-p.y)*(v[(i+1)%3].x-p.x));
    return d.every(z=>z>0)||d.every(z=>z<0);
  });
  assert.equal(inside(61,49),true);
  assert.equal(report.movedSpawns,1);
  assert.deepEqual(map.spawnpoints.map(s=>inside(s.x,s.y)),[false]);
  // It is lifted to the free air above the block, not dropped.
  assert.ok(map.spawnpoints[0].y<24);
});

test('an opaque prop in front of everything that would hide the map is left out',()=>{
  const raster=ground();
  const prop=(extra:object)=>({file:'wall.png',x:frame.left,y:frame.top,rotation:0,scaleX:1,scaleY:1,alpha:255,
    colour:[0,0,0] as [number,number,number],level:2,support:2,...extra});
  const whole={scaleX:frame.width*4/16,scaleY:frame.height*4/16};
  const {map,report}=assembleMap({left:frame.left,top:frame.top,width:frame.width,height:frame.height,planes:Uint8Array.from(raster.planes),
    spawns:[],colliders:[],globals:null,props:[
      prop(whole),                       // a black panel over the whole map, in front: left out
      prop({...whole,level:0}),          // the same panel behind everything hides nothing
      prop({...whole,alpha:60}),         // and a faint one is fog
      prop({x:100,y:-40}),               // a small one in front is a detail
    ]},{pictureSize:()=>({width:16,height:16})});
  assert.equal(report.coveringProps,1);
  assert.deepEqual(map.props.map(p=>[p.level,p.alpha,p.scaleX>1]),[[0,255,true],[2,60,true],[2,255,false]]);
});

test('a prop that was to stand on a floor is moved onto it, and one that finds no floor is left out',()=>{
  const raster=ground();
  const prop=(y:number)=>({file:'tree.png',x:100,y,rotation:0,scaleX:1,scaleY:1,alpha:255,colour:[255,255,255] as [number,number,number],
    level:0,support:0,width:16,height:16});
  // The floor is at y = 0. The first prop ends four units above it, the second forty-four (as
  // far off as the network may be), the third a hundred and four: that one meant no floor here.
  const {map,report}=assembleMap({left:frame.left,top:frame.top,width:frame.width,height:frame.height,planes:Uint8Array.from(raster.planes),
    spawns:[],props:[prop(-20),prop(-60),prop(-120)],colliders:[],globals:null},{pictureSize:()=>({width:16,height:16})});
  // They stand three units into the floor, as scenery does in library maps.
  assert.deepEqual(map.props.map(p=>p.y),[-13,-13]);
  assert.equal(report.unsupportedProps,1);
  assert.equal(report.props,2);
  assert.equal(map.scenery[0].usedCount,2);
  // A network that names where the prop touches the ground, for a picture whose size the
  // vocabulary does not know: the foot goes there at the size of the file on this computer (48
  // tall), whatever size the place in the file was worked out with.
  const unsized=(extra:object)=>({...prop(-18),width:undefined,height:undefined,anchor:[108,-2] as [number,number],...extra});
  const named=assembleMap({left:frame.left,top:frame.top,width:frame.width,height:frame.height,planes:Uint8Array.from(raster.planes),
    spawns:[],props:[unsized({}),unsized({support:1})],colliders:[],globals:null},
    {pictureSize:()=>({width:16,height:48})});
  assert.deepEqual(named.map.props.map(p=>[p.x,p.y,p.height]),[[100,-45,48]]);
  // The second one was to hang, and there is no ceiling above the floor: it is left out.
  assert.equal(named.report.unsupportedProps,1);
});
