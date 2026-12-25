/** The server side of the Map AI: keeps the Python worker that draws maps, turns what it draws into
 * PMS files, keeps the last drawings (keptDrawings.ts) and answers the New map dialog.
 *
 * The worker loads three networks onto the graphics card on its first request and is shut down
 * after a few idle minutes, so the card is free again for the game. While a trainer holds the
 * training lock no map is drawn, and while a map is drawn the server holds that lock itself, so no
 * trainer starts: both would fight for the same memory. */
import { Router, json } from 'express';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { setTimeout as pause } from 'node:timers/promises';
import { parsePmsFull, serializePms, type PmsMapData } from '../shared/pmsParser';
import { assembleMap, type DrawnGlobals, type DrawnMap } from '../shared/mapgen/assemble';
import {
  defaultMapAiFileName, MAP_AI_LAYOUT_CELLS, MAP_AI_MODES, mapAiFineness, mapAiSizeFits, validMapAiDetail, validMapAiRequest,
  type MapAiAssembled, type MapAiDetail, type MapAiDrawings, type MapAiMap, type MapAiModelInfo, type MapAiProgress, type MapAiRequest,
  type MapAiResult, type MapAiSource, type MapAiSourceFacts, type MapAiStatus,
} from '../shared/mapgen/api';
import { DRAWN_PLANE_COUNT } from '../shared/mapgen/datasetPlanes';
import { mapObjects } from '../shared/mapgen/raster';
import { sendError } from './apiErrors';
import { loadable } from './climbCollections';
import { t } from './i18n';
import type { KeptDrawings } from './keptDrawings';
import type { SoldatMapScanner } from './soldatScanner';
import { acquireTrainingLock, trainingLocked } from './trainingCheckpoint';
import { endChild, PYTHON } from './platform';
import type { PythonCheck } from './pythonCheck';
import { MANIFEST, manifestOf, REQUIRED } from '../../scripts/ai/mapgen/publish';
import { artworkStem, barredArtwork } from './sceneryLabels';
import { modeReader } from './trainingModes';
import { labelledLibrary, type LabelledLibrary } from './trainingStore';
import { pictureOpacity, writeExample, type Opacity } from './mapAiExample';
import { checkDonorFile, chooseLayouts, requestDonors } from './mapAiLayout';
import type { MapIndexEntry } from '../shared/apiTypes';

const script=fileURLToPath(new URL('../../scripts/ai/mapgen/worker.py',import.meta.url));
const IDLE_MS=5*60_000,START_MS=120_000;
/** One variant may take this long, and the worker may stay silent this long: a large map with much
 * scenery is written token by token for minutes. */
const VARIANT_MS=8*60_000;
/** How long a stopped worker gets to leave before the graphics card counts as free again. */
const LEAVE_MS=15_000;
/** How long the New map window waits for the answer of Python before it goes on without. */
const LOOK_MS=8_000;

/** Width and height of a JPEG. They stand in its frame header, behind any number of other segments. */
function jpegSize(fd:number):[number,number]|undefined {
  const head=Buffer.alloc(9);
  for(let at=2;fs.readSync(fd,head,0,9,at)===9&&head[0]===0xff;){
    const marker=head[1];
    if(marker===0xff){at++;continue;}   // a fill byte
    // C4, C8 and CC are tables in the same range.
    if(marker>=0xc0&&marker<=0xcf&&![0xc4,0xc8,0xcc].includes(marker))return [head.readUInt16BE(7),head.readUInt16BE(5)];
    at+=2+head.readUInt16BE(2);
  }
}
/** Width and height of an image file from its header, without decoding it. */
export function imageSize(file:string):{width:number;height:number}|undefined {
  let fd:number|undefined;
  try {
    fd=fs.openSync(file,'r');
    const head=Buffer.alloc(32),read=fs.readSync(fd,head,0,32,0);
    if(read<26)return;
    let width=0,height=0;
    if(head.toString('ascii',0,2)==='BM'){width=head.readInt32LE(18);height=Math.abs(head.readInt32LE(22));}
    else if(head.readUInt32BE(0)===0x89504e47){width=head.readUInt32BE(16);height=head.readUInt32BE(20);}
    else if(head.toString('ascii',0,3)==='GIF'){width=head.readUInt16LE(6);height=head.readUInt16LE(8);}
    else if(head.readUInt16BE(0)===0xffd8)[width,height]=jpegSize(fd)??[0,0];
    else if(/\.tga$/i.test(file)){width=head.readUInt16LE(12);height=head.readUInt16LE(14);}
    else return;
    if(width>0&&height>0&&width<=8192&&height<=8192)return {width,height};
  } catch { /* A missing or unreadable picture is simply not used. */ }
  finally { if(fd!==undefined)fs.closeSync(fd); }
}

export function readMapAiModel(models:string):MapAiModelInfo|undefined {
  const info=manifestOf(models);
  if(!info)return;
  // The file also keeps the digests and the full training reports. Status polls do not need them.
  const {created,modes,maps,rated,hardware,hours,pictures,textures,scores,compared}=info;
  return {created,modes,maps,rated,hardware,hours,pictures,textures,scores,compared};
}
export function mapAiInstalled(models:string) {
  // The objects network is optional: without it maps come without scenery. The description is
  // written last when a model is installed and removed first when it is replaced, so without it
  // the three files may not belong together.
  return [MANIFEST,...REQUIRED].every(name=>fs.existsSync(path.join(models,name)));
}

/** Every router's way to end its worker. A trainer needs the whole graphics card. */
const release=new Set<()=>void>();
/** Stop all Map AI workers of this server, for a training that is about to start. A drawing in
 * progress ends with an error. */
export function releaseMapAiWorkers() { for(const stop of release)stop(); }

interface Waiting {
  resolve:(maps:unknown[])=>void; reject:(error:Error)=>void; progress:MapAiProgress;
  /** Called whenever the worker reports on this request. */
  alive?:()=>void;
  /** The worker that draws for this request, once it is known. */
  worker?:ChildProcessWithoutNullStreams;
}

export function mapAiRouter(dir:string,scanner:SoldatMapScanner,runtime:string,kept:KeptDrawings,python?:PythonCheck) {
  const router=Router(),models=path.join(dir,'mapgen');
  let child:ChildProcessWithoutNullStreams|undefined;
  let ready:Promise<ChildProcessWithoutNullStreams>|undefined;
  /** The training lock, held for the length of one drawing. */
  let drawing:ReturnType<typeof acquireTrainingLock>|undefined;
  let device='';
  let idle:ReturnType<typeof setTimeout>|undefined;
  let failed=false;
  /** Workers that were told to stop and may not have left yet. */
  const leaving=new WeakSet<ChildProcessWithoutNullStreams>();
  const waiting=new Map<string,Waiting>();
  const sizes=new Map<string,{width:number;height:number}|undefined>();
  let opacity:Opacity|undefined;

  /** End the requests that wait for `worker`. With no worker given: those that have none yet. */
  function abandon(worker:ChildProcessWithoutNullStreams|undefined) {
    for(const [id,entry] of waiting){
      if(entry.worker!==worker)continue;
      waiting.delete(id);
      entry.reject(Error('The Map AI worker stopped'));
    }
  }
  /** End a worker and the requests it draws for. Without an argument: the current one. A worker
   * that has been replaced meanwhile is ended without touching its successor. */
  function stop(only?:ChildProcessWithoutNullStreams) {
    const worker=only??child;
    if(!only||only===child){
      clearTimeout(idle);
      child=undefined;
      ready=undefined;
      abandon(undefined);
    }
    if(worker)leaving.add(worker);
    try { worker?.stdin.end(JSON.stringify({cmd:'quit'})+'\n'); } catch { /* Already gone. */ }
    setTimeout(()=>endChild(worker),3000).unref();
    if(worker)abandon(worker);
  }
  release.add(()=>stop());
  function start() {
    if(child&&ready)return ready;
    let wanted='auto';
    try { if(JSON.parse(fs.readFileSync(path.join(dir,'settings.json'),'utf8')).device==='cpu')wanted='cpu'; } catch { /* Auto */ }
    const worker=spawn(PYTHON,['-B','-u',script,models],
      {windowsHide:true,env:{...process.env,PYTHONIOENCODING:'utf-8',SMS_MAP_AI_DEVICE:wanted}});
    child=worker;
    ready=new Promise<ChildProcessWithoutNullStreams>((resolve,reject)=>{
      // A worker that is still not ready is ended, so the next request starts a fresh one instead
      // of waiting for this promise for ever.
      const timer=setTimeout(()=>{failed=true;reject(Error('The Map AI worker did not start'));stop(worker);},START_MS);
      const gone=()=>{
        clearTimeout(timer);
        if(child===worker){child=undefined;ready=undefined;}
        reject(Error('The Map AI worker stopped'));
        // Only its own requests end with it: a newer worker may already be drawing for others.
        abandon(worker);
      };
      worker.on('error',gone).once('exit',gone);
      worker.stdin.on('error',gone);
      worker.stderr.on('data',text=>console.warn('[map-ai]',String(text).trimEnd().slice(0,600)));
      createInterface({input:worker.stdout}).on('line',line=>{
        let message:Record<string,unknown>;
        try { message=JSON.parse(line); } catch { return; }
        if(message.ready){
          clearTimeout(timer);
          device=String(message.device??'');
          failed=false;
          resolve(worker);
          return;
        }
        const entry=typeof message.id==='string'?waiting.get(message.id):undefined;
        if(!entry||entry.worker!==worker)return;
        entry.alive?.();
        if(Array.isArray(message.progress)){
          entry.progress={stage:String(message.stage??''),done:Number(message.progress[0])||0,total:Number(message.progress[1])||1};
        }else if(Array.isArray(message.maps)){waiting.delete(message.id as string);entry.resolve(message.maps);}
        else if(message.error){waiting.delete(message.id as string);entry.reject(Error(String(message.error)));}
      });
    });
    // One that was told to stop (the dialog was closed, a training began) says nothing about Python.
    ready.catch(()=>{
      if(leaving.has(worker))return;
      failed=true;
      void python?.check(true);
    });
    return ready;
  }

  function status():MapAiStatus {
    const model=readMapAiModel(models);
    let training=false;
    // While a map is drawn the lock is the server's own.
    try { training=!drawing&&trainingLocked(dir); } catch { /* Treat an unreadable lock as free. */ }
    const state=!mapAiInstalled(models)?'no-model':training?'training':failed||python?.missing?'python':'ready';
    // A trainer started from a terminal does not tell the server. An idle worker must not keep
    // part of the graphics card from it.
    if(training&&child&&!waiting.size)stop();
    return {state,model,noPython:python?.missing||undefined};
  }
  /** The New map window says at once what is missing. Where something was, it looks again: it may be installed by now. */
  async function lookForPython() {
    if(python&&(!python.known||python.missing))await Promise.race([python.check(true),pause(LOOK_MS)]);
  }

  function pictureSize(file:string) {
    const key=file.toLowerCase(),known=sizes.get(key);
    if(known)return known;
    // A picture that is missing today may be installed tomorrow: only what was found is remembered.
    const entry=scanner.getResolver().findBestRenderFile('scenery-gfx',file);
    const size=entry?imageSize(entry.fullPath):undefined;
    if(size)sizes.set(key,size);
    return size;
  }
  /** The resolver answers a missing texture with the default one, which is not the texture asked for. */
  function hasTexture(name:string) {
    const hit=scanner.getResolver().findBestRenderFile('textures',name);
    return !!hit&&path.parse(hit.diskName).name.toLowerCase()===path.parse(name).name.toLowerCase();
  }

  /** The map of a drawing, with the pictures that are on this computer and not barred now. */
  const assembled=(drawn:DrawnMap,detail:MapAiDetail|undefined,barred:ReadonlySet<string>)=>assembleMap(drawn,
    {...mapAiFineness(detail),pictureSize,hasTexture,barred:file=>barred.has(artworkStem(file))});

  /** Why no new map can follow this one. */
  function problemWith(entry:MapIndexEntry,{excluded}:Pick<LabelledLibrary,'excluded'>,near:boolean):string|undefined {
    if(excluded(entry))return t('You excluded this map, so new maps do not follow it either.');
    if(!loadable(entry))return t('This map is damaged or over the limits of the game.');
    if(!mapAiSizeFits(entry.polyWidth,entry.polyHeight,near))return t('This map is too large for the Map AI.');
  }
  /** The map a request names, and what to call it. */
  function sourceMap(source:MapAiSource,near=false) {
    if(source.drawing!==undefined){
      const {drawing,drawn}=kept.open(source.drawing);
      return {name:defaultMapAiFileName(drawing.request.mode,drawing.seed),map:assembled(drawn,'normal',barredArtwork(dir)).map};
    }
    const file=scanner.getMapFilePath(source.mapId),entry=scanner.getMapEntry(source.mapId);
    if(!file||!entry)throw Object.assign(Error(t('The example map is no longer in the library.')),{status:404});
    const problem=problemWith(entry,labelledLibrary(dir,[entry]),near);
    if(problem)throw Object.assign(Error(problem),{status:422});
    return {name:entry.baseName,map:parsePmsFull(fs.readFileSync(file))};
  }
  /** A map as the planes the worker encodes. */
  function planesOf(map:PmsMapData,folder:string,name:string) {
    const made=writeExample(map,opacity??=pictureOpacity(dir),path.join(folder,name+'.planes'));
    if(!made)throw Object.assign(Error(t('The example map is too large for the Map AI.')),{status:422});
    return made;
  }
  /** What the objects network would choose anew for a map that is to look like another one. */
  function looksOf(map:PmsMapData):Partial<DrawnGlobals> {
    const {texture,uvScaleX,uvScaleY,skyTop,skyBottom,weather,steps}=mapObjects(map).globals;
    return {texture,uvScaleX,uvScaleY,skyTop,skyBottom,weather,steps};
  }
  const coarseOf=(request:MapAiRequest)=>MAP_AI_LAYOUT_CELLS[request.layoutDetail??'normal'];
  /** One rated layout map per variant (MapAiRequest.layout), or nothing where the mode has too few rated
   * maps or the map chosen cannot be read: that variant is then drawn from nothing. The layout
   * always comes from the maps the owner rated, whatever the style option of the request says:
   * that option is about the style, and is off on its own while few maps are rated. */
  function layouts(request:MapAiRequest,folder:string,starsOf:Map<string,number>) {
    let labels:ReadonlyMap<string,{rating?:number}>=new Map();
    const donors=requestDonors(scanner,entries=>{
      const library=labelledLibrary(dir,entries);
      labels=library.labels;
      return library;
    },modeReader(dir),request.mode);
    // The dialog says when a layout came from a three-star map (too few with four stars) or from none
    for(const donor of donors){
      const stars=labels.get(donor.id)?.rating??0;
      starsOf.set(donor.baseName,Math.min(stars,starsOf.get(donor.baseName)??stars));
    }
    return chooseLayouts(donors,request.size,request.seed,request.count??1,(donor,k)=>{
      const bytes=fs.readFileSync(scanner.getMapFilePath(donor.id)!),map=parsePmsFull(bytes);
      checkDonorFile(donor,bytes,map);
      return {...planesOf(map,folder,'layout-'+k),name:donor.baseName,coarse:coarseOf(request)};
    });
  }

  router.get('/',async (_req,res)=>{
    await lookForPython();
    res.set('Cache-Control','no-store').json(status());
  });
  router.get('/progress',(req,res)=>{
    const entry=waiting.get(String(req.query.requestId??''));
    res.set('Cache-Control','no-store').json(entry?.progress??null);
  });
  const idleSoon=()=>{
    clearTimeout(idle);
    idle=setTimeout(()=>{ if(!waiting.size)stop(); },IDLE_MS);
    idle.unref();
  };
  router.post('/generate',json({limit:'8kb'}),async (req,res)=>{
    const request:unknown=req.body;
    if(!validMapAiRequest(request)){res.status(400).json({error:t('Invalid Map AI request.')});return;}
    const now=status();
    if(now.state==='no-model'){res.status(503).json({error:t('The Map AI is not trained yet. Train it under Settings → AI training.')});return;}
    if(now.state==='training'){res.status(409).json({error:t('A training run is using the graphics card. Try again when it has finished.')});return;}
    if(waiting.size||drawing){res.status(429).json({error:t('The Map AI is still drawing the previous map.')});return;}
    // No trainer may start while this map is drawn. One that started a moment ago wins.
    try { drawing=acquireTrainingLock(dir); }
    catch { res.status(409).json({error:t('A training run is using the graphics card. Try again when it has finished.')});return; }
    const started=Date.now();
    let folder:string|undefined;
    let answered=false;
    const entry:Waiting={resolve:()=>undefined,reject:()=>undefined,progress:{stage:'starting',done:0,total:3}};
    // The worker cannot be interrupted in the middle of a drawing. When the dialog gives up, it is
    // stopped, and the next request starts a fresh one in a few seconds.
    res.on('close',()=>{ if(!answered&&waiting.get(request.requestId)===entry)stop(entry.worker); });
    // Reserve the slot before the first await, so two requests cannot both pass the check above.
    waiting.set(request.requestId,entry);
    try {
      // A folder of its own, so that the clean-up of an earlier request with the same id cannot touch it.
      fs.mkdirSync(runtime,{recursive:true});
      const scratch=folder=fs.mkdtempSync(path.join(runtime,request.requestId+'-'));
      clearTimeout(idle);
      // Measured anew by every training of the scenery or of the Map AI.
      opacity=undefined;
      const count=request.count??1;
      const example=request.like&&sourceMap(request.like,true).map;
      const like=example&&{...planesOf(example,scratch,'example'),strength:request.like!.strength};
      // The colours of the ground go with the texture they lie on, and both with the sky.
      let looks=example&&looksOf(example);
      const starsOf=new Map<string,number>();
      let layout:unknown[]|undefined;
      if(request.plan&&!like){
        // Every variant keeps the layout of the one map that was named.
        const {name,map}=sourceMap(request.plan);
        if(request.plan.style)looks=looksOf(map);
        layout=Array(count).fill({...planesOf(map,scratch,'layout'),name,coarse:coarseOf(request),style:!!request.plan.style});
      }
      // A size in units and an example both say what the map is to be like: no layout map then.
      else if(!like&&request.layout!=='free'&&!Array.isArray(request.size))layout=layouts(request,scratch,starsOf);
      const worker=await start();
      // The dialog may have given up while the worker was starting.
      if(waiting.get(request.requestId)!==entry)throw Error('The request was cancelled');
      entry.worker=worker;
      const drawn=await new Promise<unknown[]>((resolve,reject)=>{
        // Two limits: the whole request by the number of variants, and silence. The worker reports
        // at every step of a variant, so a worker that hangs is noticed without waiting for the first.
        const late=()=>{reject(Error('The Map AI took too long'));stop(worker);};
        const whole=setTimeout(late,VARIANT_MS*count);
        let quiet=setTimeout(late,VARIANT_MS);
        const done=()=>{clearTimeout(whole);clearTimeout(quiet);};
        entry.alive=()=>{clearTimeout(quiet);quiet=setTimeout(late,VARIANT_MS);};
        entry.resolve=maps=>{done();resolve(maps);};
        entry.reject=error=>{done();reject(error);};
        worker.stdin.write(JSON.stringify({cmd:'generate',id:request.requestId,out:scratch,mode:request.mode,seed:request.seed,
          count,taste:request.taste==='any'?0:3,size:request.size??'auto',symmetric:request.symmetric??'auto',
          guidance:request.guidance??3,scenery:request.scenery??'auto',like,layout})+'\n');
      });
      const maps:MapAiMap[]=[];
      // Read for every request: the owner may have reviewed a picture a minute ago.
      const barred=barredArtwork(dir),seconds=Math.round((Date.now()-started)/100)/10,at=new Date().toISOString();
      for(const raw of drawn){
        const item=raw as Omit<DrawnMap,'planes'>&{planes:string;seed:number;index:number;nearest?:number;layout?:string};
        if(item.globals)item.globals={...item.globals,...looks};
        const bytes=fs.readFileSync(item.planes);
        if(bytes.length!==DRAWN_PLANE_COUNT*item.width*item.height)throw Error('The Map AI returned incomplete planes');
        const {map,report}=assembled({...item,planes:new Uint8Array(bytes)},request.detail,barred);
        // A drawing without any ground is no map: the game would not load it.
        if(!report.polygons){console.warn('[map-ai] seed',item.seed,'drew no ground and is left out');continue;}
        // The worker gives every variant its own seed: asking for that seed alone draws the same map.
        const about={seed:item.seed,
          ...(typeof item.nearest==='number'?{nearest:item.nearest}:{}),
          // The worker says which layout map it really followed.
          ...(typeof item.layout==='string'&&item.layout?{layoutOf:item.layout,
            ...(starsOf.has(item.layout)?{layoutStars:starsOf.get(item.layout)}:{})}:{})};
        const id=request.requestId+'-'+item.index,{planes:_file,...lists}=item;
        const stays=await kept.keep({id,at,request,detail:request.detail??'normal',seconds,device,...about},lists,bytes).then(()=>true,(error:Error)=>{
          console.warn('[map-ai] The drawing could not be kept:',error.message);
          return false;
        });
        maps.push({...(stays?{id}:{}),pmsBase64:Buffer.from(serializePms(map)).toString('base64'),report,...about});
      }
      if(!maps.length)throw Object.assign(Error(t('The Map AI drew no ground this time. Try another seed.')),{status:422});
      const result:MapAiResult={maps,seconds,device};
      answered=true;
      res.set('Cache-Control','no-store').json(result);
    } catch(error) {
      answered=true;
      if(res.destroyed||res.writableEnded)return;
      const known=error as Error&{status?:number};
      console.warn('[map-ai]',known.message);
      res.status(known.status??500).json({error:known.status?known.message:t('The Map AI could not draw this map. Details are in the server log.')});
    } finally {
      if(waiting.get(request.requestId)===entry)waiting.delete(request.requestId);
      // A worker that was stopped in the middle of a drawing still holds the graphics card until it
      // has left. The lock is kept that long, so that no trainer and no new worker starts beside it.
      const lock=drawing,worker=entry.worker;
      const free=()=>{
        try { lock?.close(); } catch { /* The lock goes with the connection either way. */ }
        if(drawing===lock)drawing=undefined;
      };
      if(worker&&leaving.has(worker)&&worker.exitCode===null&&worker.signalCode===null){
        const timer=setTimeout(free,LEAVE_MS);
        worker.once('exit',()=>{clearTimeout(timer);free();});
      }else free();
      // A worker that was stopped may still hold a file open for a moment: try again for a while.
      const scratch=folder;
      if(scratch)fs.rm(scratch,{recursive:true,force:true,maxRetries:10,retryDelay:500},error=>{
        if(error)console.warn('[map-ai] could not remove',scratch,error.message);
      });
      idleSoon();
    }
  });

  // The kept drawings need neither the worker nor the graphics card: all of this also works during a training.
  router.get('/drawings',(_req,res)=>{res.set('Cache-Control','no-store').json({drawings:kept.list()} satisfies MapAiDrawings);});
  router.post('/drawings/:id/map',json({limit:'1kb'}),(req,res)=>{
    try {
      const wanted:unknown=req.body?.detail;
      if(wanted!==undefined&&!validMapAiDetail(wanted)){res.status(400).json({error:t('Invalid Map AI request.')});return;}
      const {drawing,drawn}=kept.open(req.params.id),detail=wanted??drawing.detail;
      const {map,report}=assembled(drawn,detail,barredArtwork(dir));
      if(detail!==drawing.detail)kept.change(drawing.id,{detail});
      res.set('Cache-Control','no-store').json({pmsBase64:Buffer.from(serializePms(map)).toString('base64'),report,detail} satisfies MapAiAssembled);
    } catch(error) { sendError(res,error); }
  });
  router.post('/drawings/:id/opened',(req,res)=>{
    try { kept.change(req.params.id,{opened:true});res.sendStatus(204); }
    catch(error) { sendError(res,error); }
  });
  router.get('/drawings/:id/picture',(req,res)=>{
    const picture=kept.picture(req.params.id);
    if(picture)res.set('Cache-Control','no-store').type('jpeg').send(picture);
    else res.sendStatus(404);
  });
  router.post('/drawings/:id/picture',json({limit:'200kb'}),(req,res)=>{
    try {
      const jpeg=Buffer.from(/^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(req.body?.picture))?.[1]??'','base64');
      if(jpeg.length<100||jpeg.readUInt16BE(0)!==0xffd8){res.sendStatus(400);return;}
      kept.setPicture(req.params.id,jpeg);
      res.sendStatus(204);
    } catch(error) { sendError(res,error); }
  });
  router.post('/sources',json({limit:'32kb'}),(req,res)=>{
    const ids:unknown=req.body?.ids;
    if(!Array.isArray(ids)||ids.length>100||ids.some(id=>typeof id!=='string')){res.status(400).json({error:t('Invalid Map AI request.')});return;}
    try {
      const entries=ids.flatMap(id=>scanner.getMapEntry(id)??[]),library=labelledLibrary(dir,entries),modeOf=modeReader(dir);
      const sources:MapAiSourceFacts[]=entries.map(entry=>{
        const mode=modeOf(entry,library.labels.get(entry.id)),problem=problemWith(entry,library,req.body.near===true);
        return {mapId:entry.id,mode:MAP_AI_MODES.find(known=>known===mode)??'other',...(problem?{problem}:{})};
      });
      res.set('Cache-Control','no-store').json({sources});
    } catch(error) { sendError(res,error); }
  });
  return router;
}
