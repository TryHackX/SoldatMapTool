import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { DrawingGallery, scoresOf } from '../src/server/drawingGallery';
import { drawnGrounds } from '../src/server/drawnGrounds';
import { GeneratorService } from '../src/server/generatorService';
import type { SoldatMapScanner } from '../src/server/soldatScanner';
import { acquireTrainingLock, trainingLocked } from '../src/server/trainingCheckpoint';
import { openStore, trainingLibrary } from '../src/server/trainingStore';
import type { GalleryDrawings, GalleryState, MapAiRequest } from '../src/shared/mapgen/api';
import { parsePmsFull, parsePmsSummary, serializePms } from '../src/shared/pmsParser';
import { DRAWS, drawingIn, folder, post, until, withPictures, withRouter } from './mapAiRoutes';

/** Looks for a free graphics card so often in the tests, in ms. */
const SOON=20;
/** Takes this long for every map. */
const SLOW=(ms:number)=>DRAWS.replace('console.log(JSON.stringify({id:r.id,maps}));',`setTimeout(()=>console.log(JSON.stringify({id:r.id,maps})),${ms});`);

async function pictures(t:TestContext) {
  const dir=folder();
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  await sharp({create:{width:32,height:32,channels:3,background:'#808080'}}).png().toFile(path.join(dir,'picture.png'));
  return {...withPictures(dir),isIndexReady:()=>true,getAllEntries:()=>[]} as unknown as Partial<SoldatMapScanner>;
}
const state=async (base:string)=>(await (await fetch(base+'/gallery')).json()) as GalleryState;
const shown=async (base:string)=>(await (await fetch(base+'/gallery/drawings')).json()) as GalleryDrawings;
const order=(base:string,patch:object={})=>post(base+'/gallery/order',{modes:['ctf'],count:1,layout:'free',...patch});
const jobs=(dir:string)=>JSON.parse(fs.readFileSync(path.join(dir,'drawing-queue.json'),'utf8')).jobs as MapAiRequest[];

test('an order is drawn one map after another, of all its modes in turn, and every map lies in the gallery with its picture',async t=>{
  const scanner=await pictures(t);
  await withRouter(DRAWS,async (base,started,dir)=>{
    drawingIn(dir);
    assert.deepEqual([(await state(base)).total,(await shown(base)).drawings],[0,[]]);
    const asked=await (await order(base,{modes:['ctf','climb'],count:3,detail:'hand'})).json() as GalleryState;
    assert.deepEqual([asked.total,asked.done,asked.paused],[3,0,false]);
    await until(async()=>(await state(base)).drawings===3);
    const {drawings}=await shown(base);
    assert.deepEqual(drawings.map(d=>[d.request.mode,d.detail,d.model,d.picture]).sort(),[['climb','hand','x',true],['ctf','hand','x',true],['ctf','hand','x',true]]);
    const picture=await sharp(Buffer.from(await (await fetch(base+'/drawings/'+drawings[0].id+'/picture')).arrayBuffer())).metadata();
    assert.deepEqual([picture.format,picture.width,picture.height],['jpeg',480,288]);
    const {pmsBase64}=await (await post(base+'/drawings/'+drawings[0].id+'/map')).json();
    assert.ok(parsePmsFull(Buffer.from(pmsBase64,'base64')).polygons.length);
    const after=await state(base);
    assert.equal(after.total,0,'nothing waits any more');
    assert.equal(after.bytes,fs.readdirSync(path.join(dir,'drawings')).reduce((sum,name)=>sum+fs.statSync(path.join(dir,'drawings',name)).size,0));
    assert.equal(started(),1);
    // None of this is among the last drawings of the New map window.
    assert.deepEqual((await (await fetch(base+'/drawings')).json()).drawings,[]);
    for(const wrong of [{modes:[]},{count:201},{count:0},{modes:['ctf','ctf']},{modes:['nothing']},{detail:'huge'}])assert.equal((await order(base,wrong)).status,400,JSON.stringify(wrong));
  },scanner,dir=>({gallery:new DrawingGallery(dir,SOON)}));
});

test('a training gets the graphics card at once, and the map that was broken off is drawn after it with the same seed',async t=>{
  const scanner=await pictures(t);
  let service:GeneratorService|undefined;
  const child=new ChildProcess();
  await withRouter(SLOW(1500),async (base,_started,dir)=>{
    drawingIn(dir);
    service=new GeneratorService(dir,()=>({}),()=>child);
    await order(base);
    await until(()=>fs.existsSync(path.join(dir,'asked.json')));
    const [{seed}]=jobs(dir);
    assert.equal(trainingLocked(dir),false,'the lock of the gallery is free for a training');
    assert.ok(service.start(false,false,true,'full'));
    // The trainer is a program of its own and takes the lock itself.
    acquireTrainingLock(dir).close();
    await until(async()=>(await state(base)).hold==='training');
    assert.deepEqual([(await state(base)).hold,(await state(base)).done,jobs(dir).length],['training',0,1]);
    child.emit('close',0);
    await until(async()=>(await state(base)).drawings===1);
    assert.deepEqual((await shown(base)).drawings.map(d=>d.seed),[seed]);
  },scanner,dir=>({gallery:new DrawingGallery(dir,SOON),training:()=>service?.atWork()!==undefined}));
});

test('a drawing of the New map window waits for the map of the gallery and comes before the next one',async t=>{
  const scanner=await pictures(t);
  await withRouter(SLOW(300),async (base,started,dir)=>{
    drawingIn(dir);
    await order(base,{count:3});
    await until(()=>fs.existsSync(path.join(dir,'asked.json')));
    const mine=post(base+'/generate',{requestId:'request-1',mode:'ctf',seed:7,layout:'free'});
    await until(async()=>(await (await fetch(base+'/progress?requestId=request-1')).json())?.stage==='waiting_for_a_drawing_of_the_gallery');
    const made=await (await mine).json();
    assert.equal(made.maps[0].seed,7);
    assert.equal((await state(base)).drawings,1);
    await until(async()=>(await state(base)).drawings===3);
    assert.equal((await state(base)).drawings,3);
    assert.equal(started(),1);
  },scanner,dir=>({gallery:new DrawingGallery(dir,SOON)}));
});

test('after a new start the queue goes on when it was running, and stays paused when it was paused',async t=>{
  const scanner=await pictures(t);
  const left=folder();
  t.after(()=>fs.rmSync(left,{recursive:true,force:true}));
  await withRouter(DRAWS,async (base,_started,dir)=>{
    drawingIn(dir);
    const lock=acquireTrainingLock(dir);
    try {
      await order(base,{count:2});
      assert.ok((await (await post(base+'/gallery/pause',{paused:true})).json()).paused);
    } finally { lock.close(); }
    await new Promise(done=>setTimeout(done,5*SOON));
    assert.deepEqual([(await state(base)).drawings,(await state(base)).total],[0,2]);
    fs.copyFileSync(path.join(dir,'drawing-queue.json'),path.join(left,'paused.json'));
    await post(base+'/gallery/clear');
    assert.equal((await state(base)).total,0);
  },scanner,dir=>({gallery:new DrawingGallery(dir,SOON)}));
  for(const paused of [true,false])await withRouter(DRAWS,async (base,_started,dir)=>{
    drawingIn(dir);
    if(paused){
      await new Promise(done=>setTimeout(done,5*SOON));
      assert.deepEqual([(await state(base)).paused,(await state(base)).total,(await state(base)).drawings],[true,2,0]);
      await post(base+'/gallery/pause',{paused:false});
    }
    await until(async()=>(await state(base)).drawings===2);
    assert.equal((await state(base)).drawings,2);
  },scanner,dir=>{
    fs.writeFileSync(path.join(dir,'drawing-queue.json'),JSON.stringify({...JSON.parse(fs.readFileSync(path.join(left,'paused.json'),'utf8')),paused}));
    drawingIn(dir);
    return {gallery:new DrawingGallery(dir,SOON)};
  });
});

test('the gallery stops when its space is used up and after three failures, and says why',async t=>{
  t.mock.method(console,'warn',()=>{});
  const scanner=await pictures(t);
  await withRouter(DRAWS,async (base,_started,dir)=>{
    await until(async()=>(await state(base)).hold==='room');
    assert.deepEqual([(await state(base)).hold,(await state(base)).total],['room',1]);
    drawingIn(dir);
    await post(base+'/gallery/room',{gb:1});
    await until(async()=>(await state(base)).drawings===2);
    assert.equal((await state(base)).drawings,2);
  },scanner,dir=>{
    fs.mkdirSync(path.join(dir,'drawings'));
    const request={requestId:'gallery-old',mode:'ctf',seed:1};
    fs.writeFileSync(path.join(dir,'drawings','gallery-old-0.json'),JSON.stringify({drawing:{id:'gallery-old-0',at:'2026-12-25T01:00:00Z',seed:1,seconds:1,device:'',detail:'normal',request},drawn:{props:[]}}));
    fs.writeFileSync(path.join(dir,'drawings','gallery-old-0.planes.gz'),'');
    fs.truncateSync(path.join(dir,'drawings','gallery-old-0.planes.gz'),110_000_000);
    fs.writeFileSync(path.join(dir,'drawing-queue.json'),JSON.stringify({paused:false,total:1,done:0,most:.1*1024**3,jobs:[{requestId:'gallery-new',mode:'ctf',seed:2,count:1,layout:'free'}]}));
    return {gallery:new DrawingGallery(dir,SOON)};
  });
  await withRouter("console.log(JSON.stringify({ready:true}));require('readline').createInterface({input:process.stdin}).on('line',line=>{const r=JSON.parse(line);"+
    "if(r.cmd==='quit')process.exit(0);console.log(JSON.stringify({id:r.id,error:'broken'}));});",async (base,_started,dir)=>{
    await order(base,{count:2});
    await until(async()=>(await state(base)).paused);
    const now=await state(base);
    assert.deepEqual([now.paused,now.total,now.done,jobs(dir).length],[true,2,0,2]);
    assert.match(now.problem!,/could not draw/);
  },scanner,dir=>({gallery:new DrawingGallery(dir,SOON)}));
});

test('a map that never comes out does not keep the others from being drawn, nor does a file that is held for a moment',async t=>{
  t.mock.method(console,'warn',()=>{});
  t.mock.method(console,'error',()=>{});
  const scanner=await pictures(t);
  const failing=DRAWS.replace("const maps=[];","if(r.mode==='climb'){console.log(JSON.stringify({id:r.id,error:'broken'}));return;}const maps=[];");
  await withRouter(failing,async (base,_started,dir)=>{
    drawingIn(dir);
    await order(base,{modes:['climb','ctf'],count:6});
    await until(async()=>(await state(base)).paused);
    const now=await state(base);
    assert.deepEqual([now.drawings,now.done,now.total,jobs(dir).map(job=>job.mode)],[3,3,6,['climb','climb','climb']]);
    await post(base+'/gallery/clear');

    const rename=fs.renameSync;
    let held=0;
    const mock=t.mock.method(fs,'renameSync',(from:string,to:string)=>{
      if(to.endsWith('drawing-queue.json')&&fs.existsSync(path.join(dir,'drawings'))&&fs.readdirSync(path.join(dir,'drawings')).length>9&&held++<1)
        throw Object.assign(Error('held'),{code:'EPERM'});
      return rename(from,to);
    });
    try {
      await order(base,{count:3});
      await until(async()=>(await state(base)).drawings===6);
    } finally { mock.mock.restore(); }
    assert.deepEqual([held>0,(await state(base)).drawings,(await state(base)).total],[true,6,0]);
  },scanner,dir=>({gallery:new DrawingGallery(dir,SOON)}));
});

test('of two windows that ask for a map while the gallery draws, the second hears at once that a map is being drawn',async t=>{
  const scanner=await pictures(t);
  await withRouter(SLOW(300),async (base,_started,dir)=>{
    drawingIn(dir);
    await order(base);
    // The worker has handed over its map, and the picture of it is being made.
    await until(async()=>{ const now=(await state(base)).now;return !!now&&!now.progress; });
    const ask=(n:number)=>post(base+'/generate',{requestId:'request-'+n,mode:'ctf',seed:n,layout:'free'});
    const answers=await Promise.all([ask(1),ask(2)]);
    assert.deepEqual(answers.map(answer=>answer.status).sort(),[200,429]);
  },scanner,dir=>({gallery:new DrawingGallery(dir,SOON)}));
});

test('stars, the bin and more like one: the stars outlive a drawing that is gone, and nothing goes without a click',async t=>{
  const scanner=await pictures(t);
  await withRouter(DRAWS,async (base,_started,dir)=>{
    drawingIn(dir);
    await order(base,{count:3,scenery:'light'});
    await until(async()=>(await state(base)).drawings===3);
    const ids=(await shown(base)).drawings.map(d=>d.id);
    assert.equal((await post(base+'/gallery/rate',{id:ids[0],stars:4.5})).status,200);
    assert.equal((await post(base+'/gallery/rate',{id:ids[1],stars:1})).status,200);
    assert.equal((await post(base+'/gallery/rate',{id:ids[1],stars:7})).status,400);
    assert.equal((await post(base+'/gallery/rate',{id:'request-none',stars:3})).status,404);
    assert.equal(fs.existsSync(path.join(dir,'training-labels.sqlite')),false,'the ratings of maps know nothing of it');

    await post(base+'/gallery/delete',{ids:[ids[1]],deleted:true});
    assert.equal((await state(base)).drawings,2);
    await post(base+'/gallery/delete',{ids:[ids[1]],deleted:false});
    assert.equal((await state(base)).drawings,3);
    await post(base+'/gallery/delete',{ids:[ids[1],ids[2]],deleted:true});
    const full=(await state(base)).bytes;
    await post(base+'/gallery/empty');
    assert.ok((await state(base)).bytes<full);
    const {drawings,scores}=await shown(base);
    assert.deepEqual(drawings.map(d=>[d.id,d.stars]),[[ids[0],4.5]]);
    assert.deepEqual(scores.find(s=>s.of==='mode'),{of:'mode',name:'ctf',rated:2,average:2.75,good:1});
    assert.equal(fs.readdirSync(path.join(dir,'drawings')).length,3);

    await post(base+'/gallery/more',{id:ids[0],use:'near',count:1});
    await until(async()=>(await state(base)).drawings===2);
    const asked=JSON.parse(fs.readFileSync(path.join(dir,'asked.json'),'utf8'));
    assert.deepEqual([asked.like.strength,asked.scenery],[.3,'light']);
    await post(base+'/gallery/more',{id:ids[0],use:'plan',count:2});
    await until(async()=>(await state(base)).drawings===4);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'asked.json'),'utf8')).layout[0].style,true);
  },scanner,dir=>({gallery:new DrawingGallery(dir,SOON)}));
});

test('the table puts the drawings together by mode, layout map, closeness and model',()=>{
  const rated=(stars:number,patch:object,request:object={})=>({stars,at:'',seed:1,request:{requestId:'x',mode:'ctf',seed:1,layoutDetail:'normal',...request} as MapAiRequest,model:'m1',...patch});
  const scores=scoresOf([rated(5,{layoutOf:'ctf_ash'}),rated(4,{layoutOf:'ctf_ash'},{layoutDetail:'close'}),rated(1,{layoutOf:'ctf_run'}),rated(2,{},{layout:'free',layoutDetail:undefined}),
    rated(3,{layoutOf:'ctf_ai_1'},{plan:{drawing:'gallery-1'}})]);
  const of=(kind:string)=>scores.filter(s=>s.of===kind).map(s=>[s.name,s.rated,s.average,s.good]);
  assert.deepEqual(of('mode'),[['ctf',5,3,2]]);
  assert.deepEqual(of('layout'),[['ctf_ash',2,4.5,2],['ctf_run',1,1,0]]);
  assert.deepEqual(of('closeness'),[['close',1,4,1],['normal',2,3,1],['plan',1,3,0],['free',1,2,0]]);
});

test('no training learns from a map that was drawn, until somebody changes its ground',async t=>{
  const scanner=await pictures(t);
  await withRouter(DRAWS,async (base,_started,dir)=>{
    drawingIn(dir);
    const {maps:[{pmsBase64}]}=await (await post(base+'/generate',{requestId:'request-1',mode:'ctf',seed:7,layout:'free'})).json();
    const bytes=Buffer.from(pmsBase64,'base64'),map=parsePmsFull(bytes);
    map.mapName='My own title';
    map.props=[];
    const titled=serializePms(map);
    map.polygons=map.polygons.map((polygon,i)=>i?polygon:{...polygon,vertices:polygon.vertices.map(v=>({...v,x:v.x-20})) as typeof polygon.vertices});
    const changed=serializePms(map);
    const entries=[bytes,titled,changed].map((file,i)=>{ const {crc32,ground}=parsePmsSummary(file);return {id:'map-'+i,crc32,fileSize:file.length,ground}; });
    openStore(dir).close();
    const {excluded,drawn}=trainingLibrary(dir,entries);
    assert.deepEqual([entries.map(excluded),entries.map(drawn)],[[true,true,false],[true,true,false]]);
    // The same map again adds nothing.
    await post(base+'/drawings/request-1-0/map');
    assert.equal(drawnGrounds(dir).size,1);
  },scanner);
});
