/** The gallery of drawings: orders for many maps, which the Map AI draws one after another while the owner is away, the
 * drawings that came of them, and his stars for them.
 *
 * `<dir>/drawings` holds the drawings as the worker made them, `<dir>/drawing-queue.json` what is still to be drawn and
 * `<dir>/drawing-ratings.json` the stars. The stars lie apart from the ratings of maps, and no training reads them: they
 * say how well the Map AI draws with some settings, not what a good map is. They outlive their drawings. */
import { randomBytes, randomInt } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { json, Router } from 'express';
import {
  GALLERY_MOST, GALLERY_ROOM, MAP_AI_TASTE_MIN, validDrawingId, validGalleryOrder,
  type GalleryDrawing, type GalleryDrawings, type GalleryHold, type GalleryOrder, type GalleryScore, type GalleryState, type MapAiDrawing,
  type MapAiMode, type MapAiModelInfo, type MapAiProgress, type MapAiRequest,
} from '../shared/mapgen/api';
import type { DrawnMap } from '../shared/mapgen/assemble';
import { drawingChecked, type CheckedDrawing } from '../shared/mapgen/drawingCheck';
import { plainReason, sendError } from './apiErrors';
import { t } from './i18n';
import { KeptDrawings } from './keptDrawings';
import { writeFileAtomic } from './safeFileWriter';

const GB=1024**3;
/** How often it looks whether the graphics card is free again, and after so many failures in a row it stops. */
const LOOK_MS=5000,FAILURES=3;
/** A drawing without any ground is tried again with another seed, this often in all. */
const TRIES=3;

interface Queue { paused:boolean; problem?:string; total:number; done:number; most:number; jobs:(MapAiRequest&{tries?:number})[] }
/** The stars for a drawing with what it was drawn by, so that they still say something when the drawing is gone. */
interface Rated extends Pick<MapAiDrawing,'layoutOf'|'model'> { stars:number; at:string; seed:number; request:MapAiRequest }

/** What the gallery needs of the Map AI (mapAi.ts). */
export interface GalleryHands {
  /** Why no map can be drawn now. `busy`: the New map window is drawing. */
  holds():Exclude<GalleryHold,'room'>|'busy'|undefined;
  /** Draws one map and gives it to `keep`. */
  draw(request:MapAiRequest):Promise<void>;
  progress(requestId:string):MapAiProgress|undefined;
  model():MapAiModelInfo|undefined;
  /** Finds out whether the map of a drawing can be played through (drawingCheck.ts). */
  check(drawing:MapAiDrawing):void;
  /** Nothing more is drawn for now: the graphics card is given back. */
  release():void;
}
/** The drawing was broken off for a training. It is drawn again later. */
export class GaveWay extends Error {}

export class DrawingGallery {
  readonly drawings:KeptDrawings;
  private hands?:GalleryHands;
  private readonly known=new Map<string,MapAiDrawing>();
  private sizes?:Map<string,number>;
  private queue:Queue;
  private change=0;
  private now?:MapAiRequest;
  private hold?:GalleryHold;
  private working?:Promise<void>;
  private ended=new AbortController();
  private readonly ratingsFile:string;

  constructor(private readonly dir:string,private readonly lookMs=LOOK_MS) {
    this.drawings=new KeptDrawings(path.join(dir,'drawings'),null);
    this.ratingsFile=path.join(dir,'drawing-ratings.json');
    this.queue=this.readQueue();
  }

  private get queueFile() { return path.join(this.dir,'drawing-queue.json'); }
  private readQueue():Queue {
    const empty:Queue={paused:false,total:0,done:0,most:GALLERY_ROOM*GB,jobs:[]};
    try { return {...empty,...JSON.parse(fs.readFileSync(this.queueFile,'utf8'))}; }
    catch(error) {
      if((error as NodeJS.ErrnoException).code!=='ENOENT')console.warn('[map-ai] The queue of the gallery cannot be read and starts empty:',(error as Error).message);
      return empty;
    }
  }
  private save() {
    fs.mkdirSync(this.dir,{recursive:true});
    writeFileAtomic(this.queueFile,Buffer.from(JSON.stringify(this.queue)));
  }
  /** The drawings are read once, on the first question for them. */
  private load() {
    if(this.sizes)return this.sizes;
    this.sizes=this.drawings.sizes();
    for(const drawing of this.drawings.list())this.known.set(drawing.id,drawing);
    return this.sizes;
  }
  private bytes() { let sum=0; for(const size of this.load().values())sum+=size; return sum; }

  /** The stars by drawing. A file that cannot be read is an error: writing would replace it. */
  private ratings():Record<string,Rated> {
    try { return JSON.parse(fs.readFileSync(this.ratingsFile,'utf8')); }
    catch(error) {
      if((error as NodeJS.ErrnoException).code==='ENOENT')return {};
      throw error;
    }
  }

  has(id:unknown):id is string { return validDrawingId(id)&&(this.load(),this.known.has(id)); }
  private drawing(id:unknown) {
    if(!this.has(id))throw Object.assign(Error(t('This drawing is not in the gallery any more.')),{status:404});
    return this.known.get(id)!;
  }
  /** What was found out about the map of a drawing is shown with it at once. */
  get shelf() {
    const {drawings}=this;
    return {folder:drawings.folder,has:(id:string)=>this.has(id),checked:(id:string)=>drawings.checked(id),setChecked:(id:string,found:CheckedDrawing)=>{
      const known=this.drawing(id);
      drawings.setChecked(id,found);
      this.known.set(id,{...known,check:found.check});
      this.sizes=this.drawings.sizes();
      this.change++;
    }};
  }
  /** Those not looked over yet, the newest first. */
  unchecked() {
    this.load();
    return [...this.known.values()].filter(({deleted,check,detail,request})=>!deleted&&check?.detail!==detail&&drawingChecked(request.mode))
      .sort((a,b)=>a.at>b.at?-1:1);
  }
  patch(id:string,patch:Parameters<KeptDrawings['change']>[1]) {
    this.drawing(id);
    this.drawings.change(id,patch);
    this.known.set(id,{...this.known.get(id)!,...patch});
    this.change++;
  }
  async keep(drawing:MapAiDrawing,drawn:Omit<DrawnMap,'planes'>,planes:Uint8Array,picture?:Uint8Array) {
    this.load();
    await this.drawings.keep(drawing,drawn,planes,picture);
    this.known.set(drawing.id,{...drawing,...(picture?{picture:true}:{})});
    this.sizes=this.drawings.sizes();
    this.change++;
    if(drawingChecked(drawing.request.mode))this.hands?.check(drawing);
  }

  // The queue

  /** The Map AI is there. What was running when the program ended goes on. */
  begin(hands:GalleryHands) { this.hands=hands; this.wake(); }
  /** For the end of a test: nothing is drawn any more. */
  async end() { this.ended.abort(); await this.working; }

  private wake() {
    if(!this.hands||this.working||this.queue.paused||!this.queue.jobs.length)return;
    const {signal}=this.ended;
    // A file that another program holds for a moment must not end the night.
    this.working=this.work(this.hands).catch(error=>{
      console.error('[map-ai] The gallery was interrupted and goes on:',error);
      return pause(this.lookMs,undefined,{ref:false,signal}).catch(()=>undefined);
    }).finally(()=>{
      this.working=undefined;this.hold=undefined;
      if(signal.aborted)return;
      this.hands!.release();
      this.wake();
    });
  }
  private async work(hands:GalleryHands) {
    let failures=0;
    const {signal}=this.ended;
    while(!signal.aborted&&!this.queue.paused&&this.queue.jobs.length){
      const holds=hands.holds()??(this.bytes()>=this.queue.most?'room':undefined);
      if(holds==='room')hands.release();
      this.hold=holds==='busy'?undefined:holds;
      if(holds){await pause(this.lookMs,undefined,{ref:false,signal}).catch(()=>undefined);continue;}
      const {tries=1,...job}=this.now=this.queue.jobs[0];
      let left=false;
      try { await hands.draw(job);failures=0; }
      catch(error) {
        const status=(error as {status?:number}).status;
        if(signal.aborted||error instanceof GaveWay)continue;
        // Nothing was drawn, and another seed may do better.
        if(status===422&&tries<TRIES&&this.queue.jobs[0]===this.now){this.queue.jobs[0]={...job,seed:randomInt(1_000_000),requestId:newId(),tries:tries+1};this.save();continue;}
        // A drawing this one was to follow is gone, or nothing comes of it: the others can still be drawn.
        left=status===404||status===422;
        if(!left){
          console.warn('[map-ai] A map of the gallery could not be drawn:',(error as Error).message);
          // One map that never comes out must not keep the others from being drawn.
          const at=this.queue.jobs.findIndex(one=>one.requestId===job.requestId);
          if(at>=0)this.queue.jobs.push(...this.queue.jobs.splice(at,1));
          if(++failures>=FAILURES){this.queue.paused=true;this.queue.problem=plainReason(error)??t('The Map AI could not draw this map. Details are in the server log.');this.save();}
          else await pause(this.lookMs,undefined,{ref:false,signal}).catch(()=>undefined);
          continue;
        }
      } finally { this.now=undefined; }
      // The rest may have been taken out of the queue meanwhile.
      const at=this.queue.jobs.findIndex(one=>one.requestId===job.requestId);
      if(at>=0){
        this.queue.jobs.splice(at,1);
        if(left)this.queue.total--;else this.queue.done++;
      }
      this.save();
    }
  }

  private add(requests:MapAiRequest[]) {
    const waiting=this.queue.jobs.length;
    if(waiting+requests.length>GALLERY_MOST)throw Object.assign(Error(t('At most {n} maps can wait to be drawn. {k} are waiting now.',{n:GALLERY_MOST,k:waiting})),{status:409});
    if(!waiting)this.queue={...this.queue,total:0,done:0};
    this.queue={...this.queue,total:this.queue.total+requests.length,jobs:[...this.queue.jobs,...requests],paused:false,problem:undefined};
    this.save();
    this.wake();
  }
  order({modes,count,layout='library',layoutDetail='normal',detail='normal',scenery='auto'}:GalleryOrder) {
    const model=this.hands?.model();
    this.add(Array.from({length:count},(_,i)=>{
      const mode=modes[i%modes.length];
      return {requestId:newId(),mode,seed:randomInt(1_000_000),count:1,size:'auto',scenery,detail,guidance:3,
        taste:(model?.modes[mode]?.liked??0)>=MAP_AI_TASTE_MIN?'liked':'any',layout,...(layout==='library'?{layoutDetail}:{})};
    }));
  }
  /** New maps on the plan of a drawing and in its style, or that map with small changes. */
  more(id:unknown,use:'plan'|'near',count:number) {
    const {id:drawing,request:{mode,scenery='auto',guidance=3,taste='any',layoutDetail='normal'},detail}=this.drawing(id);
    this.add(Array.from({length:count},()=>({requestId:newId(),mode,seed:randomInt(1_000_000),count:1,scenery,guidance,taste,detail,
      ...(use==='near'?{like:{drawing,strength:.3}}:{plan:{drawing,style:true},layoutDetail})})));
  }
  setPaused(paused:boolean) {
    this.queue={...this.queue,paused,problem:undefined};
    this.save();
    this.wake();
  }
  /** Takes everything that waits out of the queue. */
  clear() { this.queue={...this.queue,jobs:[],total:0,done:0,paused:false,problem:undefined};this.save(); }
  setMost(most:number) { this.queue.most=most;this.save(); }

  private counted?:{change:number;drawings:number;unrated:number};
  private counts():{drawings:number;unrated:number} {
    if(this.counted?.change!==this.change){
      const ratings=this.ratings(),here=[...this.known.values()].filter(drawing=>!drawing.deleted);
      this.counted={change:this.change,drawings:here.length,unrated:here.filter(({id})=>!ratings[id]).length};
    }
    const {drawings,unrated}=this.counted;
    return {drawings,unrated};
  }
  state():GalleryState {
    const {total,done,paused,problem,most,jobs}=this.queue,now=this.now;
    return {total:jobs.length||now?total:0,done:jobs.length||now?done:0,paused:paused&&jobs.length>0,...(problem?{problem}:{}),...(!paused&&this.hold?{hold:this.hold}:{}),
      ...(now?{now:{mode:now.mode,progress:this.hands?.progress(now.requestId)}}:{}),
      bytes:this.bytes(),most,...this.counts(),change:this.change};
  }

  // Stars and the bin

  list():GalleryDrawings {
    for(const drawing of this.unchecked())this.hands?.check(drawing);
    const ratings=this.ratings();
    return {change:this.change,scores:scoresOf(Object.values(ratings)),
      drawings:[...this.known.values()].map((drawing):GalleryDrawing=>({...drawing,...(ratings[drawing.id]?{stars:ratings[drawing.id].stars}:{})}))
        .sort((a,b)=>a.at>b.at?-1:a.at<b.at?1:a.id<b.id?-1:1)};
  }
  rate(id:unknown,stars:number) {
    const {id:of,seed,request,layoutOf,model}=this.drawing(id),ratings=this.ratings();
    if(stars)ratings[of]={stars,at:new Date().toISOString(),seed,request,...(layoutOf?{layoutOf}:{}),...(model?{model}:{})};
    else delete ratings[of];
    writeFileAtomic(this.ratingsFile,Buffer.from(JSON.stringify(ratings)));
    this.change++;
  }
  /** Into the bin of the gallery, or out of it. */
  setDeleted(ids:string[],deleted:boolean) {
    const at=new Date().toISOString();
    for(const id of ids)if(this.has(id)&&!!this.known.get(id)!.deleted!==deleted)this.patch(id,{deleted:deleted?at:undefined});
  }
  /** Removes what lies in the bin for good. */
  emptyBin() {
    for(const {id,deleted} of [...this.known.values()])if(deleted){this.drawings.remove(id);this.known.delete(id);}
    this.sizes=this.drawings.sizes();
    this.change++;
  }

  router():Router {
    const router=Router(),body=json({limit:'1mb'});
    const route=(url:string,valid:(value:Record<string,unknown>)=>boolean,work:(value:Record<string,any>)=>void)=>router.post(url,body,(req,res)=>{
      try {
        if(!req.body||!valid(req.body)){res.status(400).json({error:t('The Map AI cannot do this: the settings are not valid.')});return;}
        work(req.body);
        res.json(this.state());
      } catch(error) { sendError(res,error); }
    });
    router.use((_req,res,next)=>{res.set('Cache-Control','no-store');next();});
    router.get('/',(_req,res)=>{ try { res.json(this.state()); } catch(error) { sendError(res,error); } });
    router.get('/drawings',(_req,res)=>{ try { res.json(this.list()); } catch(error) { sendError(res,error); } });
    route('/order',validGalleryOrder,order=>this.order(order as GalleryOrder));
    route('/more',({id,use,count})=>validDrawingId(id)&&(use==='plan'||use==='near')&&Number.isInteger(count)&&Number(count)>=1&&Number(count)<=20,
      ({id,use,count})=>this.more(id,use,count));
    route('/pause',({paused})=>typeof paused==='boolean',({paused})=>this.setPaused(paused));
    route('/clear',()=>true,()=>this.clear());
    route('/room',({gb})=>Number.isFinite(gb)&&Number(gb)>=.1&&Number(gb)<=1000,({gb})=>this.setMost(gb*GB));
    route('/rate',({id,stars})=>validDrawingId(id)&&Number.isInteger(Number(stars)*2)&&Number(stars)>=0&&Number(stars)<=5,({id,stars})=>this.rate(id,Number(stars)));
    route('/delete',({ids,deleted})=>Array.isArray(ids)&&ids.every(validDrawingId)&&typeof deleted==='boolean',({ids,deleted})=>this.setDeleted(ids,deleted));
    route('/empty',()=>true,()=>this.emptyBin());
    return router;
  }
}
const newId=()=>'gallery-'+randomBytes(9).toString('hex');

/** How the drawings came out by mode, by layout map, by how closely it was followed and by the model that drew them. */
export function scoresOf(ratings:readonly Rated[]):GalleryScore[] {
  const groups=new Map<string,{of:GalleryScore['of'];name:string;mode?:MapAiMode;stars:number[]}>();
  const add=(of:GalleryScore['of'],name:string|undefined,stars:number,mode?:MapAiMode)=>{
    if(!name)return;
    const key=[of,name,mode].join('|'),group=groups.get(key)??{of,name,mode,stars:[]};
    group.stars.push(stars);
    groups.set(key,group);
  };
  for(const {stars,request,layoutOf,model} of ratings){
    add('mode',request.mode,stars);
    // The plan of a drawing is no map he could look for.
    if(!request.plan&&!request.like)add('layout',layoutOf,stars,request.mode);
    add('closeness',request.like?'near':request.plan?'plan':layoutOf?request.layoutDetail??'normal':'free',stars);
    add('model',model,stars);
  }
  return [...groups.values()].map(({stars,...group})=>({...group,rated:stars.length,
    average:stars.reduce((sum,n)=>sum+n,0)/stars.length,good:stars.filter(n=>n>=4).length}))
    .sort((a,b)=>b.average-a.average||b.rated-a.rated||(a.name<b.name?-1:1));
}
