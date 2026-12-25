import test from 'node:test';
import assert from 'node:assert/strict';
import { createPolygonFromPoints } from '../src/shared/pmsCompiler';
import { parsePmsFull, serializePms, type PmsMapData, type PmsPolygon, type PmsProp } from '../src/shared/pmsParser';
import { createEmptyMap } from '../src/shared/emptyMap';
import {
  CELL_UNITS, DECOR_BACK, DECOR_FRONT, MAX_RASTER_SIDE, PLANE, PLANE_COUNT, mapObjects, rasterFrame, rasteriseMap, rasterScales,
  textureScales,
} from '../src/shared/mapgen/raster';
import { sceneryPlanes } from '../src/shared/mapgen/sceneryPlanes';
import { assembleMap, type DrawnMap } from '../src/shared/mapgen/assemble';
import { MAP_AI_MODES, MAP_AI_MODE_NAMES, MAP_AI_PREFIX, mapAiSizeFits, validMapAiRequest } from '../src/shared/mapgen/api';

type Colour={r:number;g:number;b:number;a:number};
function quad(left:number,top:number,right:number,bottom:number,polyType=0,colour:Colour={r:200,g:100,b:50,a:255}):PmsPolygon[] {
  const corners=[{x:left,y:top},{x:right,y:top},{x:right,y:bottom},{x:left,y:bottom}];
  return [[0,1,2],[0,2,3]].map(ids=>{
    const p=createPolygonFromPoints(ids.map(i=>corners[i]) as [typeof corners[0],typeof corners[0],typeof corners[0]],{polyType,color:colour});
    for(const v of p.vertices)v.color={...colour};
    return p;
  });
}
const mapOf=(polygons:PmsPolygon[],extra:Partial<PmsMapData>={}):PmsMapData=>({...createEmptyMap(),polygons,...extra});
const plane=(raster:{planes:Uint8Array;width:number;height:number},name:keyof typeof PLANE)=>{
  const area=raster.width*raster.height;
  return raster.planes.subarray(PLANE[name]*area,(PLANE[name]+1)*area);
};
const count=(values:Uint8Array,test:(v:number)=>boolean)=>values.reduce((n,v)=>n+Number(test(v)),0);

test('a raster frame is aligned to latent cells, keeps a margin and refuses huge maps',()=>{
  const frame=rasterFrame({left:-100,top:10,right:700,bottom:300})!;
  assert.equal(Math.abs(frame.left%CELL_UNITS),0);
  assert.equal(Math.abs(frame.top%CELL_UNITS),0);
  assert.equal(frame.width%8,0);
  assert.equal(frame.height%8,0);
  assert.ok(frame.left<=-100-2*CELL_UNITS&&frame.left+frame.width*4>=700+2*CELL_UNITS);
  assert.ok(frame.top<=10-2*CELL_UNITS&&frame.top+frame.height*4>=300+2*CELL_UNITS);
  assert.equal(rasterFrame({left:0,top:0,right:(MAX_RASTER_SIDE+8)*4,bottom:100}),undefined);
  assert.equal(rasterFrame({left:0,top:0,right:0,bottom:100}),undefined);
  assert.equal(rasterFrame({left:0,top:0,right:NaN,bottom:100}),undefined);
});

test('kinds, coverage and colours of a rectangle, with visual polygons kept apart',()=>{
  const map=mapOf([...quad(0,0,128,64),...quad(32,-64,96,0,3,{r:10,g:20,b:30,a:255}),...quad(-64,0,0,64,24),...quad(128,0,192,64,5)]);
  const raster=rasteriseMap(map,{left:-128,top:-128,width:96,height:64})!;
  assert.equal(raster.planes.length,PLANE_COUNT*96*64);
  const kind=plane(raster,'kind'),decor=plane(raster,'decor'),cover=plane(raster,'cover');
  assert.equal(count(kind,v=>v===1),32*16);
  assert.equal(count(kind,v=>v===6),16*16);          // polyType 5 is kind 6
  assert.equal(count(decor,v=>v===DECOR_FRONT),16*16);
  assert.equal(count(decor,v=>v===DECOR_BACK),16*16);
  assert.equal(count(cover,v=>v===255),48*16);        // only what players can touch
  assert.equal(count(cover,v=>v>0&&v<255),0);         // the edges lie on pixel borders
  const at=(x:number,y:number)=>Math.floor((y+128)/4)*96+Math.floor((x+128)/4);
  assert.deepEqual(['red','green','blue','alpha'].map(n=>plane(raster,n as 'red')[at(64,32)]),[200,100,50,255]);
  assert.deepEqual(['red','green','blue','alpha'].map(n=>plane(raster,n as 'red')[at(64,-32)]),[10,20,30,255]);
  assert.equal(plane(raster,'alpha')[at(-100,-100)],0);
});

test('a slope is covered in part, and a translucent quad is blended once along its diagonal',()=>{
  const slope=createPolygonFromPoints([{x:0,y:64},{x:128,y:0},{x:128,y:64}],{color:{r:255,g:255,b:255,a:255}});
  const raster=rasteriseMap(mapOf([slope]),{left:-64,top:-64,width:64,height:48})!;
  assert.ok(count(plane(raster,'cover'),v=>v>0&&v<255)>20);
  // Vertices on a 16-unit grid put pixel centres exactly on the shared diagonal.
  const glass=rasteriseMap(mapOf(quad(0,0,64,64,0,{r:100,g:100,b:100,a:128})),{left:-64,top:-64,width:48,height:48})!;
  const alpha=plane(glass,'alpha');
  assert.equal(count(alpha,v=>v>0),16*16);
  assert.equal(count(alpha,v=>v>0&&v!==128),0);
});

test('the usual texture mapping gives zero displacement, per axis, and a moved texture shows',()=>{
  const polygons=quad(0,0,256,128);
  for(const p of polygons)for(const v of p.vertices){v.u=v.x/128+.25;v.v=v.y/150+.5;}
  const map=mapOf(polygons);
  assert.deepEqual(textureScales(map).map(Math.round),[128,150]);
  const raster=rasteriseMap(map)!;
  assert.deepEqual(rasterScales(raster).map(Math.round),[128,150]);
  assert.deepEqual(raster.uvOffset!.map(v=>Math.round(v*4)/4),[.25,.5]);
  const painted=plane(raster,'alpha');
  for(const name of ['du','dv'] as const)assert.equal(plane(raster,name).filter((_,i)=>painted[i]).some(v=>v>1&&v<255),false);
  // The same polygons with the texture of one half shifted by a third of a repeat.
  for(const v of polygons[1].vertices)v.u+=1/3;
  const moved=rasteriseMap(mapOf(polygons),raster,rasterScales(raster),raster.uvOffset)!;
  const shifted=count(plane(moved,'du'),v=>Math.abs(v-85)<=2);
  assert.ok(shifted>.4*count(painted,v=>v>0)&&shifted<.6*count(painted,v=>v>0));
});

test('scenery planes say where props cover the picture, per layer',()=>{
  const prop=(level:number,x:number,alpha=255,rotation=0):PmsProp=>({index:0,active:true,style:1,width:32,height:16,x,y:0,rotation,
    scaleX:2,scaleY:2,alpha,color:{r:255,g:255,b:255,a:255},level});
  const map={props:[prop(0,0),prop(2,128,128),{...prop(1,0),active:false},prop(1,-200,255,Math.PI/2)],
    scenery:[{index:1,filename:'Tree.PNG',date:0,usedCount:3}]};
  const frame={left:-256,top:-128,width:128,height:64};
  const planes=sceneryPlanes(map,frame,file=>file==='Tree.PNG'?.5:1);
  const layer=(i:number)=>planes.subarray(i*128*64,(i+1)*128*64);
  assert.equal(count(layer(0),v=>v===128),16*8);            // 64 x 32 units at half opacity
  assert.equal(count(layer(2),v=>v===64),16*8);             // and at half alpha again
  // The turned prop covers 32 x 64 units. The inactive one covers nothing.
  assert.equal(count(layer(1),v=>v>0),8*16);
});

test('objects of a map keep their order, skip inactive props and carry both texture scales',()=>{
  const map=mapOf(quad(0,0,128,64),{
    scenery:[{index:1,filename:'a.png',date:0,usedCount:1}],
    props:[{index:0,active:false,style:1,width:8,height:8,x:1,y:2,rotation:0,scaleX:1,scaleY:1,alpha:255,color:{r:1,g:2,b:3,a:255},level:0},
      {index:1,active:true,style:1,width:8,height:8,x:5.126,y:6,rotation:.5,scaleX:-1,scaleY:2,alpha:200,color:{r:1,g:2,b:3,a:255},level:2}],
    spawnpoints:[{index:0,active:true,x:10,y:-20,team:1},{index:1,active:false,x:0,y:0,team:2}],
    colliders:[{index:0,active:true,x:3,y:4,radius:32}]});
  const objects=mapObjects(map);
  assert.deepEqual(objects.props.map(p=>[p.index,p.file,p.x,p.scaleX,p.level,p.colour]),[[1,'a.png',5.13,-1,2,[1,2,3]]]);
  assert.deepEqual(objects.spawns,[[1,10,-20]]);
  assert.deepEqual(objects.colliders,[[3,4,32]]);
  assert.equal(objects.globals.uvScaleX,128);
});

function drawn(extra:Partial<DrawnMap>={}):DrawnMap {
  // A floor of 256 x 64 units under open air, as the planes of a raster.
  const raster=rasteriseMap(mapOf(quad(0,64,256,128)),{left:-64,top:-64,width:96,height:64})!;
  return {left:raster.left,top:raster.top,width:raster.width,height:raster.height,planes:raster.planes,
    spawns:[],props:[],colliders:[],globals:null,...extra};
}

test('assembling: polygons from planes, safe starts, one flag per team, snapped props, a loadable file',()=>{
  const {map,report}=assembleMap(drawn({
    spawns:[[1,40,40],[2,200,100],[5,60,50],[5,90,50],[6,220,50],[8,120,-500]],
    props:[{file:'tree.png',x:100,y:20,rotation:0,scaleX:1,scaleY:1,alpha:255,colour:[255,200,100],level:0,support:0},
      {file:'missing.png',x:0,y:0,rotation:0,scaleX:1,scaleY:1,alpha:255,colour:[255,255,255],level:0,support:2},
      {file:'Tree.png',x:10,y:-40,rotation:0,scaleX:1,scaleY:1,alpha:300,colour:[1,2,3],level:7,support:2}],
    colliders:[[50,50,40]],
    globals:{texture:'rock.bmp',uvScaleX:128,uvScaleY:150,skyTop:[1,2,3],skyBottom:[4,5,6],weather:2,steps:1,jet:190,
      grenades:4,medikits:6},
  }),{pictureSize:file=>file.toLowerCase()==='tree.png'?{width:32,height:40}:undefined,hasTexture:()=>true});
  assert.ok(map.polygons.length>=2&&map.polygons.length===report.polygons);
  assert.deepEqual(map.polygons.map(p=>p.polyType).filter(t=>t!==0),[]);
  // The Bravo start was inside the floor and is lifted into the air above it.
  const bravo=map.spawnpoints.find(s=>s.team===2)!;
  assert.ok(bravo.y<64&&bravo.y>40);
  assert.equal(report.movedSpawns,1);
  assert.equal(map.spawnpoints.filter(s=>s.team===5).length,1);
  assert.deepEqual([report.starts,report.flags,report.pickups],[2,2,1]);
  assert.equal(map.props.length,2);
  assert.equal(report.missingPictures,1);
  assert.equal(map.scenery.length,1);                // one picture, whatever the spelling
  assert.equal(map.scenery[0].usedCount,2);
  // The standing tree is 40 units tall: its foot meets the floor at y = 64.
  assert.ok(Math.abs(map.props[0].y+40-64)<=4,String(map.props[0].y));
  assert.equal(map.props[1].y,-40);
  assert.deepEqual([map.props[1].alpha,map.props[1].level],[255,2]);
  assert.deepEqual([map.texture,map.weather,map.steps,map.startJet,map.grenadePacks,map.medikits],['rock.bmp',2,1,190,4,6]);
  assert.deepEqual([map.bgColorTop.r,map.bgColorBtm.b],[1,6]);
  assert.equal(map.colliders.length,1);
  // The texture runs with the ground at the drawn scale, counted from the top of the frame.
  assert.equal(map.polygons[0].vertices.every(v=>Math.abs(v.v-(v.y+64)/150)<1e-6),true);
  const loaded=parsePmsFull(serializePms(map));
  assert.equal(loaded.parseWarnings.length,0);
  assert.equal(loaded.polygons.length,map.polygons.length);
  assert.equal(loaded.props.length,2);
  assert.equal(loaded.mapName,'Soldat Map Studio AI');
});

test('assembling without objects still gives a map, and a missing texture falls back to the default',()=>{
  const {map,report}=assembleMap(drawn({globals:{texture:'gone.bmp',uvScaleX:128,uvScaleY:128,skyTop:[0,0,0],skyBottom:[0,0,0],
    weather:0,steps:0,jet:0,grenades:0,medikits:0}}),{pictureSize:()=>undefined,hasTexture:()=>false});
  assert.equal(report.texture,'default.bmp');
  assert.equal(map.texture,'default.bmp');
  assert.equal(map.spawnpoints.length,0);
  assert.throws(()=>assembleMap({...drawn(),planes:new Uint8Array(10)},{pictureSize:()=>undefined}),/Incomplete/);
});

test('requests to the Map AI are checked strictly, and every mode has a name and a prefix',()=>{
  const base={requestId:'abcdefgh1234',mode:'ctf',seed:7};
  assert.ok(validMapAiRequest(base));
  assert.ok(validMapAiRequest({...base,count:4,size:[2000,900],symmetric:'yes',scenery:'rich',detail:'high',taste:'any',guidance:2.5,
    like:{mapId:'ctf_Ash',strength:.5}}));
  // A custom size must fit the largest canvas as a whole, not only side by side.
  for(const size of [[16000,3900],[8000,8000],[256,16000]])assert.ok(validMapAiRequest({...base,size}),String(size));
  for(const size of [[16000,16000],[16000,4000],[8100,8000]])assert.equal(validMapAiRequest({...base,size}),false,String(size));
  assert.deepEqual([mapAiSizeFits(3200,1800),mapAiSizeFits(16000,3936),mapAiSizeFits(16000,3968)],[true,true,false]);
  for(const bad of [{...base,requestId:'short'},{...base,requestId:'has space 12345'},{...base,mode:'chess'},{...base,seed:-1},
    {...base,seed:1.5},{...base,count:5},{...base,size:[10,900]},{...base,size:'huge'},{...base,symmetric:'maybe'},
    {...base,scenery:'lots'},{...base,detail:'ultra'},{...base,guidance:9},{...base,like:{mapId:'',strength:.5}},
    {...base,like:{mapId:'a',strength:2}},null,'ctf']){
    assert.equal(validMapAiRequest(bad),false,JSON.stringify(bad));
  }
  for(const mode of MAP_AI_MODES){
    assert.ok(MAP_AI_MODE_NAMES[mode]);
    assert.equal(typeof MAP_AI_PREFIX[mode],'string');
  }
});
