import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { imageSize, mapAiInstalled, mapAiRouter, readMapAiModel } from '../src/server/mapAi';
import { KeptDrawings } from '../src/server/keptDrawings';
import { openStore } from '../src/server/trainingStore';
import type { MapAiDrawing } from '../src/shared/mapgen/api';
import { MODEL_FILES } from '../scripts/ai/mapgen/publish';
import type { SoldatMapScanner } from '../src/server/soldatScanner';
import { opacityOf, pictureOpacity, writeExample } from '../src/server/mapAiExample';
import { createEmptyMap } from '../src/shared/emptyMap';
import { parsePmsFull, serializePms } from '../src/shared/pmsParser';
import { computeMapBounds, createPolygonFromPoints } from '../src/shared/pmsCompiler';
import { rasterFrame } from '../src/shared/mapgen/raster';
import { datasetPlanes } from '../src/shared/mapgen/datasetPlanes';
import { DRAWN_PLANE_COUNT } from '../src/shared/mapgen/datasetPlanes';
import { PLANE, rasteriseMap } from '../src/shared/mapgen/raster';
import type { MapIndexEntry } from '../src/shared/apiTypes';
import { acquireTrainingLock, clearTrainingFailure, readTrainingFailure, saveTrainingFailure, trainingLocked } from '../src/server/trainingCheckpoint';

const folder=()=>fs.mkdtempSync(path.join(os.tmpdir(),'sms-map-ai-'));
/** A piece of ground with the picture tree.png in front of it */
function mapWithTree() {
  const map=createEmptyMap();
  map.polygons=[createPolygonFromPoints([{x:-100,y:0},{x:100,y:0},{x:0,y:80}],{polyType:0})];
  map.spawnpoints=[{index:0,active:true,x:0,y:-10,team:1},{index:1,active:false,x:9,y:-10,team:2}];
  map.polyBounds=computeMapBounds(map).polyBounds;
  map.scenery=[{index:1,filename:'tree.png',date:0,usedCount:1}];
  map.props=[{index:0,active:true,style:1,width:64,height:64,x:0,y:0,rotation:0,scaleX:1,scaleY:1,alpha:255,
    color:{r:255,g:255,b:255,a:255},level:0}];
  return map;
}

test('picture sizes are read from the header of BMP, PNG, GIF, TGA and JPEG files',()=>{
  const dir=folder();
  try {
    const bmp=Buffer.alloc(54);bmp.write('BM');bmp.writeInt32LE(48,18);bmp.writeInt32LE(-20,22);
    const png=Buffer.alloc(33);png.writeUInt32BE(0x89504e47,0);png.writeUInt32BE(640,16);png.writeUInt32BE(96,20);
    const gif=Buffer.alloc(32);gif.write('GIF89a');gif.writeUInt16LE(12,6);gif.writeUInt16LE(7,8);
    const tga=Buffer.alloc(32);tga.writeUInt16LE(33,12);tga.writeUInt16LE(44,14);
    // A comment longer than the first read, a table (C4) that is no frame header, a fill byte, then the frame itself.
    const segment=(marker:number,body:Buffer)=>{const head=Buffer.from([0xff,marker,0,0]);head.writeUInt16BE(body.length+2,2);return Buffer.concat([head,body]);};
    const before=[Buffer.from([0xff,0xd8]),segment(0xfe,Buffer.alloc(60000,0xc0)),segment(0xfe,Buffer.alloc(60000)),segment(0xc4,Buffer.alloc(30,9))];
    const frame=segment(0xc2,Buffer.from([8,0,150,1,44,3,1,0x11,0,2,0x11,0,3,0x11,0]));
    const jpg=Buffer.concat([...before,Buffer.from([0xff]),frame]);
    for(const [name,bytes] of [['e.jpg',jpg],['cut.jpg',Buffer.concat(before)],['a.bmp',bmp],['b.png',png],['c.gif',gif],['d.tga',tga],['short.png',png.subarray(0,10)],
      ['text.txt',Buffer.from('not an image, but long enough to read a header from')]] as const)fs.writeFileSync(path.join(dir,name),bytes);
    assert.deepEqual(imageSize(path.join(dir,'a.bmp')),{width:48,height:20});   // a top-down BMP has a negative height
    assert.deepEqual(imageSize(path.join(dir,'b.png')),{width:640,height:96});
    assert.deepEqual(imageSize(path.join(dir,'c.gif')),{width:12,height:7});
    assert.deepEqual(imageSize(path.join(dir,'d.tga')),{width:33,height:44});
    assert.deepEqual(imageSize(path.join(dir,'e.jpg')),{width:300,height:150});
    assert.equal(imageSize(path.join(dir,'cut.jpg')),undefined);
    assert.equal(imageSize(path.join(dir,'short.png')),undefined);
    assert.equal(imageSize(path.join(dir,'text.txt')),undefined);
    assert.equal(imageSize(path.join(dir,'missing.png')),undefined);
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});

test('the installed Map AI is recognised by its description and two required networks, and its report is trimmed for status polls',()=>{
  const dir=folder();
  try {
    assert.equal(mapAiInstalled(dir),false);
    assert.equal(readMapAiModel(dir),undefined);
    fs.writeFileSync(path.join(dir,MODEL_FILES[0]),'x');
    assert.equal(mapAiInstalled(dir),false);
    fs.writeFileSync(path.join(dir,MODEL_FILES[1]),'x');
    // The description is written last: until it is there, the files may be half replaced.
    assert.equal(mapAiInstalled(dir),false);
    fs.writeFileSync(path.join(dir,'model.json'),'{}');
    // The objects network is optional: without it maps come without scenery.
    assert.equal(mapAiInstalled(dir),true);
    fs.writeFileSync(path.join(dir,'model.json'),JSON.stringify({version:1,created:'2026-12-20T20:00:00.000Z',
      modes:{ctf:{maps:3358,liked:128}},maps:14162,rated:1605,scores:{kind:.99,edge:.96,overlap:.98,colour:.05,flow:.2},
      digests:{maps:'a'},reports:{flow:{history:[[1,2,3]]}}}));
    const info=readMapAiModel(dir)!;
    assert.equal(info.modes.ctf?.maps,3358);
    assert.equal(info.maps,14162);
    assert.equal('reports' in info,false);
    assert.equal('digests' in info,false);
    fs.writeFileSync(path.join(dir,'model.json'),JSON.stringify({version:2,created:'x',modes:{}}));
    assert.equal(readMapAiModel(dir),undefined);
    fs.writeFileSync(path.join(dir,'model.json'),'{broken');
    assert.equal(readMapAiModel(dir),undefined);
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});

test('a failed training leaves one plain line until a later run publishes',()=>{
  const dir=folder();
  try {
    assert.equal(readTrainingFailure(dir,'mapai'),undefined);
    saveTrainingFailure(dir,'mapai',Error('\n  The new Map AI is not better than the installed one.\n    at somewhere'),1000);
    assert.deepEqual(readTrainingFailure(dir,'mapai'),{at:1000,message:'The new Map AI is not better than the installed one.'});
    // A model published after the failure makes the note history.
    assert.equal(readTrainingFailure(dir,'mapai',2000),undefined);
    assert.equal(readTrainingFailure(dir,'maps'),undefined);
    saveTrainingFailure(dir,'maps','x'.repeat(900),5);
    assert.equal(readTrainingFailure(dir,'maps')!.message.length,400);
    clearTrainingFailure(dir,'mapai');
    assert.equal(readTrainingFailure(dir,'mapai'),undefined);
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});

test('an example map is encoded with the measured opacity of its scenery, and 60 % where nothing was measured',()=>{
  const dir=folder();
  try {
    assert.equal(opacityOf(pictureOpacity(dir))('tree.png'),.6);
    fs.mkdirSync(path.join(dir,'visual-cache'));
    fs.writeFileSync(path.join(dir,'visual-cache','assets.json'),JSON.stringify([
      {kind:'scenery',name:'Tree.png',coverage:.25,valid:true},{kind:'scenery',name:'speck.png',coverage:.001,valid:true},
      {kind:'scenery',name:'broken.png',coverage:.9,valid:false},{kind:'textures',name:'rock.png',coverage:1,valid:true}]));
    const opacity=pictureOpacity(dir),of=opacityOf(opacity);
    assert.deepEqual(['TREE.png','speck.png','broken.png','rock.png','toString'].map(of),[.25,.05,.6,.6,.6]);

    const map=mapWithTree(),target=path.join(dir,'example.planes'),made=writeExample(map,opacity,target)!;
    const frame=rasterFrame(map.polyBounds)!;
    assert.deepEqual([made.left,made.top,made.width,made.height],[frame.left,frame.top,frame.width,frame.height]);
    assert.deepEqual(made.spawns,[[1,0,-10]]);
    const written=fs.readFileSync(made.planes);
    assert.ok(written.equals(datasetPlanes(map,frame,()=>.25)!.planes));
    assert.ok(!written.equals(datasetPlanes(map,frame,()=>.6)!.planes));
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});

/** The routes of the Map AI on a temporary folder. `worker` is the script that stands in for the Python process. */
async function withRouter(worker:string,work:(base:string,started:()=>number,dir:string)=>Promise<void>,scanner:Partial<SoldatMapScanner>={}) {
  const dir=folder(),models=path.join(dir,'mapgen'),stub=path.join(dir,'worker.cjs');
  fs.mkdirSync(models);
  for(const name of MODEL_FILES)fs.writeFileSync(path.join(models,name),'x');
  fs.writeFileSync(path.join(models,'model.json'),JSON.stringify({version:1,created:'x',modes:{}}));
  fs.writeFileSync(stub,worker);
  const real=childProcess.spawn,children:childProcess.ChildProcess[]=[];
  childProcess.spawn=(()=>{const child=real(process.execPath,[stub],{windowsHide:true});children.push(child);return child;}) as unknown as typeof real;
  syncBuiltinESMExports();
  const server=express().use('/ai',mapAiRouter(dir,scanner as SoldatMapScanner,path.join(dir,'runtime'),new KeptDrawings(path.join(dir,'drawings')))).listen(0,'127.0.0.1');
  try {
    await new Promise(done=>server.once('listening',done));
    await work(`http://127.0.0.1:${(server.address() as AddressInfo).port}/ai`,()=>children.length,dir);
  } finally {
    childProcess.spawn=real;
    syncBuiltinESMExports();
    for(const child of children)if(child.exitCode===null&&child.signalCode===null){const gone=new Promise(done=>child.once('exit',done));child.kill();await gone;}
    server.closeAllConnections();
    await new Promise(done=>server.close(done));
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:10,retryDelay:100});
  }
}
const entry=(id:string,patch:Partial<MapIndexEntry>={}):MapIndexEntry=>({id,baseName:id,crc32:id.length*7919,fileSize:1000,polyWidth:3000,polyHeight:1200,
  polygonCount:400,limitViolationCount:0,parseWarningCount:0,spawnTeamCounts:{},polyTypeCounts:{},modeGroupId:'dm',...patch} as MapIndexEntry);
const drawingRequest=(signal?:AbortSignal)=>({method:'POST',signal,headers:{'Content-Type':'application/json'},
  body:JSON.stringify({requestId:'request-1',mode:'ctf',seed:1,layout:'free'})});
const stateOf=async (base:string)=>(await (await fetch(base)).json() as {state:string}).state;
const until=async (true_:()=>boolean|Promise<boolean>)=>{for(let i=0;i<400&&!await true_();i++)await new Promise(done=>setTimeout(done,10));};
/** Loads for ever and leaves when it is told to, as the real worker does. */
const LOADING="process.stdin.on('data',text=>{if(String(text).includes('quit'))process.exit(0);});";

test('an example map is encoded with the pictures as the last training measured them, without a new start of the server',async t=>{
  t.mock.method(console,'warn',()=>{});
  // Keeps the planes it was given and refuses the drawing.
  const looking="console.log(JSON.stringify({ready:true}));let n=0;require('readline').createInterface({input:process.stdin}).on('line',line=>{"+
    "const r=JSON.parse(line);if(r.cmd==='quit')process.exit(0);require('fs').copyFileSync(r.like.planes,__dirname+'/seen-'+n++);"+
    "console.log(JSON.stringify({id:r.id,error:'enough'}));});";
  let file='';
  await withRouter(looking,async (base,_started,dir)=>{
    file=path.join(dir,'example.pms');
    fs.writeFileSync(file,serializePms(mapWithTree()));
    fs.mkdirSync(path.join(dir,'visual-cache'));
    const planes:Buffer[]=[];
    for(const [i,coverage] of [.25,1,1].entries()){
      fs.writeFileSync(path.join(dir,'visual-cache','assets.json'),JSON.stringify([{kind:'scenery',name:'tree.png',coverage,valid:true}]));
      const answer=await fetch(base+'/generate',{...drawingRequest(),body:JSON.stringify({requestId:'request-'+i,mode:'ctf',seed:1,like:{mapId:'x',strength:.5}})});
      assert.equal(answer.status,500);
      planes.push(fs.readFileSync(path.join(dir,'seen-'+i)));
    }
    assert.deepEqual([planes[0].equals(planes[1]),planes[1].equals(planes[2])],[false,true]);
  },{getMapFilePath:()=>file,getMapEntry:entry});
});

test('closing the dialog while the worker starts does not read as a missing Python',async()=>{
  await withRouter(LOADING,async (base,started,dir)=>{
    const dialog=new AbortController();
    const asked=fetch(base+'/generate',drawingRequest(dialog.signal)).catch(()=>undefined);
    await until(()=>started()===1);
    dialog.abort();
    await asked;
    await until(()=>!trainingLocked(dir));
    assert.equal(await stateOf(base),'ready');
  });
});

test('a worker that ends by itself, or never becomes ready, reads as a generator that did not start',async t=>{
  await withRouter('process.exit(1);',async base=>{
    assert.equal((await fetch(base+'/generate',drawingRequest())).status,500);
    assert.equal(await stateOf(base),'python');
  });
  await withRouter(LOADING,async (base,started)=>{
    const real=globalThis.setTimeout;
    // Only the two minutes a worker gets to load are shortened.
    t.mock.method(globalThis,'setTimeout',((work:()=>void,ms:number,...rest:[])=>real(work,ms===120_000?300:ms,...rest)) as typeof setTimeout);
    assert.equal((await fetch(base+'/generate',drawingRequest())).status,500);
    assert.equal(started(),1);
    assert.equal(await stateOf(base),'python');
  });
});

/** Is ready at once and draws until it is told to leave, which takes it a moment. The file `drawing` says that it began. */
const DRAWING="console.log(JSON.stringify({ready:true,device:'cpu'}));process.stdin.on('data',text=>{if(String(text).includes('generate'))"+
  "require('fs').writeFileSync(__dirname+'/drawing','');if(String(text).includes('quit'))setTimeout(()=>process.exit(0),700);});";

test('while a map is drawn no training starts, also until a worker that was given up has left the card',async()=>{
  await withRouter(DRAWING,async (base,started,dir)=>{
    const dialog=new AbortController(),drawing=path.join(dir,'drawing');
    const asked=fetch(base+'/generate',drawingRequest(dialog.signal)).catch(()=>undefined);
    await until(()=>fs.existsSync(drawing));
    assert.ok(trainingLocked(dir));
    assert.equal(await stateOf(base),'ready','the lock is the own one');
    assert.equal((await fetch(base+'/generate',drawingRequest())).status,429);
    dialog.abort();
    await asked;
    await until(async()=>(await (await fetch(base+'/progress?requestId=request-1')).json())===null);
    assert.ok(trainingLocked(dir),'the worker still holds the card');
    await until(()=>!trainingLocked(dir));
    assert.ok(!trainingLocked(dir));
    assert.equal(started(),1);
  });
});

test('a worker that dies while it draws costs that drawing, and the next request starts a new one',async()=>{
  await withRouter("console.log(JSON.stringify({ready:true}));process.stdin.on('data',()=>process.exit(1));",async (base,started,dir)=>{
    for(const times of [1,2]){
      assert.equal((await fetch(base+'/generate',drawingRequest())).status,500);
      assert.equal(started(),times);
      assert.equal(await stateOf(base),'ready');
      assert.ok(!trainingLocked(dir));
    }
  });
});

test('a training that has the card is told apart from a generator that does not work',async()=>{
  await withRouter(LOADING,async (base,started,dir)=>{
    const lock=acquireTrainingLock(dir);
    try {
      assert.equal(await stateOf(base),'training');
      assert.equal((await fetch(base+'/generate',drawingRequest())).status,409);
      assert.equal(started(),0);
    } finally { lock.close(); }
    assert.equal(await stateOf(base),'ready');
  });
});

/** Hands out the drawing of `drawingIn` for every variant and writes down what it was asked for. */
const DRAWS="const fs=require('fs'),path=require('path');console.log(JSON.stringify({ready:true,device:'card'}));"+
  "require('readline').createInterface({input:process.stdin}).on('line',line=>{const r=JSON.parse(line);if(r.cmd==='quit')process.exit(0);"+
  "fs.writeFileSync(path.join(__dirname,'asked.json'),line);const maps=[];"+
  "for(let k=0;k<r.count;k++){const planes=path.join(r.out,r.id+'-'+k+'.planes');fs.copyFileSync(path.join(__dirname,'drawn.bin'),planes);"+
  "maps.push({...JSON.parse(fs.readFileSync(path.join(__dirname,'drawn.json'))),planes,seed:r.seed+k,index:k,nearest:.2,layout:r.layout?.[k]?.name});}"+
  "console.log(JSON.stringify({id:r.id,maps}));});";
/** A hill with a rolling outline and shading, and two pictures over it. */
function drawingIn(dir:string) {
  const line=Array.from({length:101},(_,i)=>({x:8*i,y:100+30*Math.sin(i/12)}));
  const ground=line.slice(1).flatMap((p,i)=>[[line[i],p,{x:p.x,y:300}],[line[i],{x:p.x,y:300},{x:line[i].x,y:300}]] as const)
    .map(corners=>createPolygonFromPoints([...corners],{polyType:0}));
  const frame={left:-32,top:0,width:216,height:88},n=frame.width*frame.height,planes=new Uint8Array(DRAWN_PLANE_COUNT*n);
  planes.set(rasteriseMap({...createEmptyMap(),polygons:ground},frame,128)!.planes);
  for(let i=0;i<n;i++)if(planes[i])for(const plane of [PLANE.red,PLANE.green,PLANE.blue])planes[plane*n+i]=120+Math.round(20*Math.sin(i%frame.width/4)*Math.sin(i/frame.width/4));
  fs.writeFileSync(path.join(dir,'drawn.bin'),planes);
  const prop=(file:string,x:number)=>({file,x,y:40,rotation:0,scaleX:1,scaleY:1,alpha:255,colour:[255,255,255],level:0,support:2});
  fs.writeFileSync(path.join(dir,'drawn.json'),JSON.stringify({...frame,spawns:[[1,100,60]],props:[prop('sign.bmp',100),prop('tree.png',300)],colliders:[],
    globals:{texture:'sand.bmp',uvScaleX:128,uvScaleY:128,skyTop:[9,9,9],skyBottom:[9,9,9],weather:1,steps:1,jet:77,grenades:1,medikits:1}}));
}
const post=(url:string,body?:unknown)=>fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body??{})});
const withPictures=(dir:string)=>({getResolver:()=>({findBestRenderFile:(_:string,name:string)=>({fullPath:path.join(dir,'picture.png'),diskName:name})})}) as unknown as Partial<SoldatMapScanner>;

test('the last drawings are kept: another number of polygons, a barred picture and a picture need no new drawing',async t=>{
  t.mock.method(console,'warn',()=>{});
  const pictures=folder();
  t.after(()=>fs.rmSync(pictures,{recursive:true,force:true}));
  const png=Buffer.alloc(33);png.writeUInt32BE(0x89504e47,0);png.writeUInt32BE(32,16);png.writeUInt32BE(32,20);
  fs.writeFileSync(path.join(pictures,'picture.png'),png);
  await withRouter(DRAWS,async (base,started,dir)=>{
    drawingIn(dir);
    const kept=async()=>(await (await fetch(base+'/drawings')).json() as {drawings:MapAiDrawing[]}).drawings;
    assert.deepEqual(await kept(),[]);
    const made=await (await post(base+'/generate',{requestId:'request-1',mode:'ctf',seed:7,count:2,layout:'free',scenery:'light'})).json();
    assert.deepEqual(made.maps.map((m:{id:string;seed:number})=>[m.id,m.seed]),[['request-1-0',7],['request-1-1',8]]);
    const list=await kept();
    assert.deepEqual(list.map(d=>[d.id,d.seed,d.detail,d.nearest,d.device,d.request.scenery]),[['request-1-0',7,'normal',.2,'card','light'],['request-1-1',8,'normal',.2,'card','light']]);

    const again=async (detail?:string)=>(await post(base+'/drawings/request-1-1/map',{detail})).json();
    // The same drawing gives the same file, however often it is made again.
    assert.equal((await again()).pmsBase64,made.maps[1].pmsBase64);
    const hand=await again('hand'),before=made.maps[1].report;
    assert.ok(hand.report.polygons*2<before.polygons,`${hand.report.polygons} against ${before.polygons}`);
    assert.deepEqual([hand.report.props,hand.report.starts],[2,1]);
    assert.equal((await again()).detail,'hand');
    assert.deepEqual((await kept()).map(d=>d.detail),['normal','hand']);

    // The owner bars a picture he saw on it.
    fs.mkdirSync(path.join(dir,'scenery-descriptions'));
    fs.writeFileSync(path.join(dir,'scenery-descriptions','descriptions.jsonl'),JSON.stringify({key:'scenery/sign.png',group:'a',unsuitable:true,caption:''}));
    const without=parsePmsFull(Buffer.from((await again('normal')).pmsBase64,'base64'));
    assert.deepEqual(without.scenery.map(s=>s.filename),['tree.png']);
    assert.equal(without.polygons.length,before.polygons);

    assert.equal((await fetch(base+'/drawings/request-1-1/picture')).status,404);
    const jpeg=Buffer.concat([Buffer.from([0xff,0xd8]),Buffer.alloc(200)]);
    assert.equal((await post(base+'/drawings/request-1-1/picture',{picture:'data:image/jpeg;base64,'+jpeg.toString('base64')})).status,204);
    assert.equal((await post(base+'/drawings/request-1-1/picture',{picture:'data:text/html;base64,'+jpeg.toString('base64')})).status,400);
    assert.ok(Buffer.from(await (await fetch(base+'/drawings/request-1-1/picture')).arrayBuffer()).equals(jpeg));
    assert.equal((await fetch(base+'/drawings/request-1-1/opened',{method:'POST'})).status,204);
    // A new start of the program finds them all.
    const later=new KeptDrawings(path.join(dir,'drawings'));
    later.change('request-1-0',{savedAs:'ctf_ai_7'});
    assert.deepEqual(later.list().map(d=>[d.id,d.picture,d.opened,d.savedAs]),[['request-1-0',undefined,undefined,'ctf_ai_7'],['request-1-1',true,true,undefined]]);

    for(const [id,body,status] of [['request-1-9',{},404],['..%2Fconfig',{},404],['request-1-1',{detail:'huge'},400]] as const)
      assert.equal((await post(base+'/drawings/'+id+'/map',body)).status,status,id);
    // A training has the card: nothing is drawn, and the kept drawings can still be changed.
    const lock=acquireTrainingLock(dir);
    try {
      assert.equal((await post(base+'/generate',{requestId:'request-2',mode:'ctf',seed:7,layout:'free'})).status,409);
      assert.equal((await post(base+'/drawings/request-1-1/map',{detail:'low'})).status,200);
    } finally { lock.close(); }
    assert.equal(started(),1);
  },withPictures(pictures));
});

test('only the last drawings are kept, inside the space they may take, and half written ones are cleared away',async()=>{
  const dir=folder();
  try {
    const drawing=(id:string,at:string):MapAiDrawing=>({id,at,request:{requestId:id,mode:'ctf',seed:1},seed:1,detail:'normal',seconds:1,device:''});
    const lists={left:0,top:0,width:8,height:8,spawns:[],props:[],colliders:[],globals:null},noise=()=>Uint8Array.from({length:4000},()=>Math.random()*256);
    const store=new KeptDrawings(dir,{drawings:3,bytes:1e6}),ids=()=>store.list().map(d=>d.id);
    for(const n of [2,1,3,4])await store.keep(drawing('drawing-'+n,`2026-12-2${n}T10:00:00Z`),lists,noise());
    assert.deepEqual(ids(),['drawing-2','drawing-3','drawing-4']);
    // The program ended before the description of a drawing was written, and a description was damaged.
    fs.writeFileSync(path.join(dir,'drawing-9.planes.gz'),'x');
    fs.writeFileSync(path.join(dir,'drawing-3.json'),'{"drawing":');
    assert.deepEqual(ids(),['drawing-2','drawing-4']);
    await store.keep(drawing('drawing-5','2026-12-25T10:00:00Z'),lists,noise());
    assert.deepEqual(fs.readdirSync(dir).sort(),['drawing-2','drawing-4','drawing-5'].flatMap(id=>[id+'.json',id+'.planes.gz']));
    const narrow=new KeptDrawings(dir,{drawings:3,bytes:9000});
    await narrow.keep(drawing('drawing-6','2026-12-26T10:00:00Z'),lists,noise());
    assert.deepEqual(narrow.list().map(d=>d.id),['drawing-5','drawing-6']);
    assert.throws(()=>narrow.open('drawing-2'),(error:Error&{status?:number})=>error.status===404&&/only the last 3/.test(error.message));
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});

test('a map of the library or a kept drawing gives the plan of every variant, and an excluded map cannot be followed',async t=>{
  t.mock.method(console,'warn',()=>{});
  let file='';
  const maps=[entry('dm_plan'),entry('dm_junk',{crc32:77}),entry('dm_huge',{polyWidth:15000,polyHeight:15000}),entry('dm_broken',{parseWarningCount:1})];
  await withRouter(DRAWS,async (base,_started,dir)=>{
    drawingIn(dir);
    file=path.join(dir,'plan.pms');
    fs.writeFileSync(file,serializePms({...mapWithTree(),texture:'rock.bmp',bgColorTop:{r:1,g:2,b:3,a:255}}));
    const looks=(body:{maps:{pmsBase64:string}[]})=>{const map=parsePmsFull(Buffer.from(body.maps[0].pmsBase64,'base64'));return [map.texture,map.bgColorTop.r,map.startJet];};
    const db=openStore(dir);
    db.exec("INSERT INTO training_source SELECT 'dm_junk',77,1000,id,NULL FROM training_category WHERE mode='exclude'");
    db.close();
    const draw=async(id:string,more:object)=>{
      const answer=await post(base+'/generate',{requestId:id,mode:'symmetric',seed:3,...more});
      return {status:answer.status,body:await answer.json(),asked:()=>JSON.parse(fs.readFileSync(path.join(dir,'asked.json'),'utf8'))};
    };
    const plan=await draw('request-a',{count:2,plan:{mapId:'dm_plan'},layoutDetail:'close'});
    assert.equal(plan.status,200);
    assert.deepEqual(plan.asked().layout.map((l:{name:string;coarse:number;style:boolean;spawns:unknown})=>[l.name,l.coarse,l.style,l.spawns]),Array(2).fill(['dm_plan',2,false,[[1,0,-10]]]));
    assert.deepEqual(plan.body.maps.map((m:{layoutOf:string;layoutStars?:number})=>[m.layoutOf,m.layoutStars]),Array(2).fill(['dm_plan',undefined]));
    assert.deepEqual(looks(plan.body),['sand.bmp',9,77]);
    // With its style also its texture and its sky, but not the fuel, which belongs to the mode.
    assert.deepEqual(looks((await draw('request-s',{plan:{mapId:'dm_plan',style:true}})).body),['rock.bmp',1,77]);
    assert.deepEqual(looks((await draw('request-t',{like:{mapId:'dm_plan',strength:.2}})).body),['rock.bmp',1,77]);

    // More like a drawing: its own ground is the plan, and it gives the style.
    const more=await draw('request-b',{plan:{drawing:'request-a-1',style:true}});
    const [layout]=more.asked().layout;
    assert.deepEqual([layout.name,layout.style,layout.width>=200],['dm_ai_4',true,true]);
    const near=await draw('request-c',{like:{drawing:'request-a-1',strength:.3}});
    assert.deepEqual([near.asked().like.strength,near.asked().like.width,near.asked().layout],[.3,layout.width,undefined]);

    for(const [mapId,text] of [['dm_junk',/You excluded this map/],['dm_huge',/too large/],['dm_broken',/damaged/],['gone',/no longer in the library/]] as const)
      for(const wish of [{plan:{mapId}},{like:{mapId,strength:.5}}])
        assert.match((await draw('request-d',wish)).body.error,text);
    assert.match((await draw('request-e',{plan:{drawing:'request-z-0'}})).body.error,/not kept any more/);
    assert.equal((await draw('request-f',{plan:{mapId:'dm_plan',drawing:'request-a-1'}})).status,400);

    // A map a little too large for a plan can still be stayed close to.
    maps.push(entry('dm_wide',{polyWidth:10000,polyHeight:7000}));
    assert.equal((await (await post(base+'/sources',{ids:['dm_wide']})).json()).sources[0].problem,'This map is too large for the Map AI.');
    assert.equal((await (await post(base+'/sources',{ids:['dm_wide'],near:true})).json()).sources[0].problem,undefined);
    const facts=await (await post(base+'/sources',{ids:['dm_plan','dm_junk','gone']})).json();
    assert.deepEqual(facts.sources.map((s:{mapId:string;mode:string;problem?:string})=>[s.mapId,s.mode,!!s.problem]),[['dm_plan','other',false],['dm_junk','other',true]]);
  },{getMapFilePath:id=>maps.some(m=>m.id===id)?file:null,getMapEntry:id=>maps.find(m=>m.id===id)??null,
    getResolver:()=>({findBestRenderFile:(kind:string,name:string)=>kind==='textures'?{fullPath:name,diskName:name}:null}) as unknown as ReturnType<SoldatMapScanner['getResolver']>});
});
