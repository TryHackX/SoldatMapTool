/** The same maps drawn by the installed Map AI and by a new one, for the owner to compare before anything is
 * installed: the same seeds and the same layout maps, as the application asks for them. */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { mapAiPairFile, MAP_AI_LAYOUT_CELLS, MAP_AI_MIN_MAPS, type MapAiMode, type MapAiPair } from '../../../src/shared/mapgen/api';
import { CELL_PIXELS } from '../../../src/shared/mapgen/raster';
import { parsePmsFull } from '../../../src/shared/pmsParser';
import { pictureOpacity, writeExample } from '../../../src/server/mapAiExample';
import { chooseLayouts, LAYOUT_CELLS_MAX, LAYOUT_DONORS_MIN } from '../../../src/server/mapAiLayout';
import { endChild, PYTHON } from '../../../src/server/platform';
import { TrainingCancelled } from '../pipeline';
import type { ExportJob } from './export-map';
import { ArtLibrary, assembleDrawing, renderMapImage } from './render-map';

/** So many maps of each mode are drawn when there is time, from these seeds on. */
const PAIRS=6,FIRST_SEED=1;
/** All drawings together take at most this long, in a rehearsal two minutes. One of a hung worker lasts eight. */
const WHOLE_MS=process.env.SMS_REHEARSAL?120_000:45*60_000,DRAWING_MS=8*60_000;
/** The longer side of a picture. */
const PICTURE=1000;

/** What is drawn, in this order: one map of every mode, those with most maps first, then a second one and so on.
 * When the time is over there are fewer drawings of each mode and not fewer modes. */
export function pairsToDraw(maps:Partial<Record<string,number>>):MapAiPair[] {
  const modes=Object.keys(maps).filter(mode=>maps[mode]!>=MAP_AI_MIN_MAPS).sort((a,b)=>maps[b]!-maps[a]!) as MapAiMode[];
  return Array.from({length:PAIRS},(_,k)=>modes.map(mode=>({mode,seed:FIRST_SEED+k}))).flat();
}

/** A worker with the model in `models`, that draws one request after another. */
function drawer(models:string,device:string,signal:AbortSignal|undefined) {
  const child=spawn(PYTHON,['-B','-u',fileURLToPath(new URL('./worker.py',import.meta.url)),models],
    {windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,PYTHONIOENCODING:'utf-8',SMS_MAP_AI_DEVICE:device}});
  let answer:{resolve:(maps:Drawn[])=>void;reject:(error:Error)=>void}|undefined,ended:Error|undefined;
  const end=(error:Error)=>{ended??=error;answer?.reject(ended);};
  const stop=()=>{end(new TrainingCancelled());endChild(child);};
  signal?.addEventListener('abort',stop,{once:true});
  child.on('error',end).once('exit',()=>end(Error('The Map AI worker stopped')));
  child.stdin.on('error',end);
  createInterface({input:child.stderr}).on('line',line=>console.warn(line));
  createInterface({input:child.stdout}).on('line',line=>{
    let message:{maps?:Drawn[];error?:string};
    try { message=JSON.parse(line); } catch { return; }
    if(message.maps)answer?.resolve(message.maps);
    else if(message.error)answer?.reject(Error(message.error));
  });
  return {
    async draw(request:object) {
      if(signal?.aborted)throw new TrainingCancelled();
      if(ended)throw ended;
      const timer=setTimeout(()=>{end(Error('The Map AI took too long'));endChild(child);},DRAWING_MS);
      try {
        return await new Promise<Drawn[]>((resolve,reject)=>{
          answer={resolve,reject};
          child.stdin.write(JSON.stringify({cmd:'generate',...request})+'\n');
        });
      } finally { clearTimeout(timer);answer=undefined; }
    },
    /** Until it has left, it holds its part of the graphics card. */
    async close() {
      signal?.removeEventListener('abort',stop);
      if(child.exitCode!==null||child.signalCode!==null||child.pid===undefined)return;
      const gone=new Promise(done=>child.once('exit',done));
      if(!ended)child.stdin.end(JSON.stringify({cmd:'quit'})+'\n');
      const timer=setTimeout(()=>endChild(child),10_000);
      await gone;
      clearTimeout(timer);
    },
  };
}
type Drawn=Parameters<typeof assembleDrawing>[0]&{layout?:string};

export interface SideBySide {
  home:string; device:string;
  /** The folders with the two models. */
  old:string; fresh:string;
  /** The pictures come here (`mapAiPairFile`). Those that are there already are kept. */
  out:string;
  /** The library of the training, and what the owner excluded since. */
  jobs:readonly ExportJob[]; excluded:ReadonlySet<string>; barred:ReadonlySet<string>;
  /** Maps the new model learned from, by mode. */
  maps:Partial<Record<string,number>>;
  signal?:AbortSignal;
  progress?:(done:number,total:number)=>void;
  limitMs?:number;
}
/** Draws the pairs and returns those that both models have drawn. */
export async function drawSideBySide({home,device,old,fresh,out,jobs,excluded,barred,maps,signal,progress,limitMs=WHOLE_MS}:SideBySide):Promise<MapAiPair[]> {
  const wanted=pairsToDraw(maps),art=new ArtLibrary(),opacity=pictureOpacity(home),scratch=path.join(out,'scratch');
  fs.mkdirSync(scratch,{recursive:true});
  const layouts=new Map<string,ReturnType<typeof layoutsOf>>();
  /** The layout maps of a mode, one per seed, chosen as the application does it. */
  function layoutsOf(mode:MapAiMode) {
    const rated=(stars:number)=>[...new Map(jobs.filter(job=>job.mode===mode&&job.stars>=stars&&!excluded.has(job.key)).map(job=>[job.key,job])).values()];
    const great=rated(4),good=great.length>=LAYOUT_DONORS_MIN?great:rated(3);
    const donors=(good.length>=LAYOUT_DONORS_MIN?good:[]).map(job=>({...job,id:job.key,polyWidth:0,polyHeight:0}));
    return chooseLayouts(donors,undefined,FIRST_SEED,PAIRS,(donor,k)=>{
      const made=writeExample(parsePmsFull(fs.readFileSync(donor.path)),opacity,path.join(scratch,mode+'-'+k+'.planes'));
      if(!made||made.width*made.height>LAYOUT_CELLS_MAX*CELL_PIXELS**2)throw Error('too large');
      return {...made,name:donor.name,coarse:MAP_AI_LAYOUT_CELLS.normal};
    });
  }
  const layoutOf=({mode,seed}:MapAiPair)=>(layouts.get(mode)??layouts.set(mode,layoutsOf(mode)).get(mode)!)[seed-FIRST_SEED];
  async function picture(item:Drawn,file:string) {
    const {map}=assembleDrawing(item,art,barred),{width,height}=map.polyBounds;
    const {pixels,width:w,height:h}=await renderMapImage(map,art,{width:Math.max(64,Math.round(PICTURE*Math.min(1,width/height||1)))});
    await sharp(Buffer.from(pixels.buffer,pixels.byteOffset,pixels.length),{raw:{width:w,height:h,channels:4}}).jpeg({quality:82}).toFile(file+'.tmp');
    fs.renameSync(file+'.tmp',file);
  }
  let spent=0,made=0;
  /** How long the last drawing of each mode took: a large map takes several times as long as a small one. */
  const took=new Map<MapAiMode,number>();
  /** Draws until the time in `until` is over: never one that would end after it, going by those before. */
  async function side(which:'old'|'new',models:string,pairs:readonly MapAiPair[],until:number,report:(done:number)=>void) {
    const drawn:MapAiPair[]=[];
    let worker:ReturnType<typeof drawer>|undefined,failed=0;
    try {
      for(const pair of pairs){
        const file=path.join(out,mapAiPairFile(pair,which)),layout=layoutOf(pair);
        if(!fs.existsSync(file)){
          if(made&&spent+(took.get(pair.mode)??spent/made)>until)break;
          const started=Date.now();
          try {
            worker??=drawer(models,device,signal);
            const [item]=await worker.draw({id:'pair',out:scratch,mode:pair.mode,seed:pair.seed,count:1,taste:3,size:'auto',symmetric:'auto',guidance:3,scenery:'auto',layout:[layout]});
            await picture(item,file);
            made++;
            took.set(pair.mode,Date.now()-started);
            failed=0;
          } catch(error) {
            if(error instanceof TrainingCancelled)throw error;
            console.warn('The '+which+' Map AI could not draw '+pair.mode+' '+pair.seed+':',(error as Error).message);
            await worker?.close();
            worker=undefined;
            if(++failed===3)break;
            continue;
          } finally { spent+=Math.min(Date.now()-started,DRAWING_MS); } // A computer that slept in between must not cost the rest.
        }
        drawn.push({...pair,...(layout?{layoutOf:layout.name}:{})});
        report(drawn.length);
      }
    } finally { await worker?.close(); }
    return drawn;
  }
  const before=await side('old',old,wanted,limitMs/2,done=>progress?.(done,2*wanted.length));
  const both=await side('new',fresh,before,limitMs,done=>progress?.(before.length+done,2*before.length));
  fs.rmSync(scratch,{recursive:true,force:true});
  return both;
}
