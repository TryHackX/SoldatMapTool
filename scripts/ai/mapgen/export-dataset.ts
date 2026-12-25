/** Export the map library as the Map AI's training set.
 *
 *   node --import tsx scripts/ai/mapgen/export-dataset.ts [--out DIR] [--workers N] [--limit N]
 *
 * Reads the game folder and the owner's labels, measures new pictures in data/generator/visual-cache and
 * writes below DIR (default data/generator/mapgen/dataset): `maps.jsonl` (one map per line: labels, frame, objects),
 * `rasters-N.bin` (deflated planes, see src/shared/mapgen/datasetPlanes.ts) and `meta.json`.
 * Excluded maps and maps that the game would not load are left out. */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { fork, type ChildProcess } from 'node:child_process';
import { SoldatMapScanner } from '../../../src/server/soldatScanner';
import { UserDataStore } from '../../../src/server/userDataStore';
import { groupFamilies, auditKey, loadable } from '../../../src/server/climbCollections';
import { copiesOfExcluded, RemovedMaps } from '../../../src/server/leftOutMaps';
import { findSimilarPairs } from '../../../src/server/copySignature';
import { NearCopyStore } from '../../../src/server/nearCopies';
import { modeReader, sourceSuggestion } from '../../../src/server/trainingModes';
import { normalizeConfig } from '../../../src/server/appConfig';
import { labelledLibrary, trainingLibrary } from '../../../src/server/trainingStore';
import { corrections, type CorrectedDrawing } from '../../../src/server/correctedDrawings';
import { CopyDecisions } from '../../../src/server/copyDecisions';
import { endChild, TSX_ARGS } from '../../../src/server/platform';
import { lockForTraining } from '../pipeline';
import { pictureOpacity } from '../../../src/server/mapAiExample';
import { barredArtwork } from '../../../src/server/sceneryLabels';
import { trainingWeight } from '../../../src/shared/spatialSamples';
import { MAP_AI_PAIRS } from '../../../src/shared/mapgen/api';
import { RECOGNITION_MODES } from '../../../src/shared/trainingLabels';
import { CELL_PIXELS, KIND_COUNT, UNITS_PER_PIXEL } from '../../../src/shared/mapgen/raster';
import { DATASET_PLANES } from '../../../src/shared/mapgen/datasetPlanes';
import { pictureBoxes } from '../../../src/shared/mapgen/propPose';
import { visualAssets } from '../visual-assets';
import type { MapIndexEntry } from '../../../src/shared/apiTypes';
import type { Boxes, ExportJob, MapRecord } from './export-map';

export const DATASET_VERSION=4;
/** A drawing whose ground the owner changed much is a map he made, and he finished it: it weighs as much as one with these stars. */
const CORRECTED_STARS=4;
export type CorrectedPair=Omit<CorrectedDrawing<MapIndexEntry>,'mode'>&{mode:string};
export interface DatasetMeta {
  version:number; created:string; unitsPerPixel:number; cellPixels:number; planes:readonly string[]; kinds:number;
  modes:readonly string[]; maps:number; shards:number; skipped:Record<string,number>;
  /** Digest of the rows in order (key and raster size). Files made from the rows, such as the
   * latents, carry it, so they are never read against another export. */
  identity:string;
  byMode:Record<string,number>;
  /** Maps per mode that the owner rated four stars or more. */
  likedByMode:Record<string,number>;
  rated:number; heldOut:number;
  /** The same counts without the held-out families: what the networks really learn from. */
  train:{maps:number;rated:number;byMode:Record<string,number>;likedByMode:Record<string,number>};
  /** The opaque part of every scenery picture the catalogue knows (propPose.ts), as the props of
   * the rows were measured with. Absent in exports made before props were measured. */
  boxes?:Boxes;
}
export interface ExportOptions {
  out:string;
  /** Scenery pictures whose props are left out of the rows (sceneryLabels.ts: barredArtwork). */
  barred?:Iterable<string>;
  workers?:number;
  limit?:number;
  signal?:AbortSignal;
  progress?:(done:number,total:number)=>void;
}

/** From this similarity on (copySignature.ts) two maps are never on both sides of the split. */
const SIMILAR=.8;
/** Pairs of usable maps that are remixes of one another, as indices into `entries`. */
async function similarMaps(entries:readonly MapIndexEntry[],usable:(entry:MapIndexEntry)=>boolean,cache:string) {
  const index=entries.flatMap((entry,i)=>usable(entry)?[i]:[]);
  const store=new NearCopyStore(cache);
  try {
    const signatures=await store.signatures(index.map(i=>{
      const {id,baseName,fullPath,fileSize,mtimeMs}=entries[i];
      return {id,name:baseName,file:fullPath,size:fileSize,mtimeMs};
    }));
    const read=index.filter((_,k)=>signatures[k]);
    return (await findSimilarPairs(signatures.filter(s=>s!==null),SIMILAR)).map(({a,b})=>[read[a],read[b]] as const);
  } finally { store.close(); }
}

/** The maps that training may use, with the owner's category, stars and family split. */
export async function libraryJobs(home=path.resolve('data/generator')) {
  const config=normalizeConfig(fs.existsSync('data/config.json')?
    JSON.parse(fs.readFileSync('data/config.json','utf8').replace(/^\uFEFF/,'')):{});
  const cache=path.join(home,'cache');
  fs.mkdirSync(cache,{recursive:true});
  const users=new UserDataStore(path.resolve('data/user-data.json'));
  const scanner=new SoldatMapScanner(config.soldatPath,config.extraSources,config.customRules,
    cache,path.join(cache,'thumbnails'),config.builtinPrefixOverrides);
  await scanner.scanAsync(true);
  const entries=scanner.getAllEntries().map(e=>({...e,...users.get(e.id)}));
  const {labels:manual,keys,excluded,drawn}=trainingLibrary(home,entries);
  const usable=(entry:MapIndexEntry)=>!excluded(entry)&&loadable(entry);
  const {own,pairs}=corrections(home,entries.filter(loadable),labelledLibrary(home).excluded);
  const families=groupFamilies(entries,await similarMaps(entries,usable,cache));
  const modeOf=modeReader(home);
  const notes:string[]=[];
  // The deleted maps only serve the hint below: a backup that cannot be read must not end a training.
  const removed=await new RemovedMaps(path.resolve('data/removed-maps.json'),path.resolve('data/backups')).list().catch(error=>{
    notes.push('The deleted maps cannot be read, so copies of excluded ones among them are not named: '+error.message);
    return [];
  });
  const kept=new CopyDecisions(path.resolve('data/copy-decisions.json')).made('trains');
  const copies=copiesOfExcluded(entries,manual,excluded,removed,{like:()=>[],kept:()=>kept});
  if(copies.length)notes.push(copies.length+' maps without stars or category have the ground of a map you excluded and are learned from. "Rate and sort" lists them under "Copies of excluded maps": '+
    copies.map(({map})=>map.baseName).join(', '));
  let recognised=0;
  const jobs:ExportJob[]=[];
  const skipped:Record<string,number>={};
  const skip=(reason:string)=>{skipped[reason]=(skipped[reason]??0)+1;};
  families.forEach((family,index)=>{
    for(const entry of family.entries)if(!usable(entry))skip(drawn(entry)?'drawn by the Map AI':excluded(entry)?'excluded by the owner':'not loadable by the game');
    const members=family.entries.filter(usable);
    // His stars are for the ground: a copy he did not rate weighs as much as the one he did.
    const stars=new Map<string|undefined,number>();
    for(const {id,ground} of members)if(ground)stars.set(ground,Math.max(stars.get(ground)??0,manual.get(id)?.rating??0));
    for(const ground of stars.keys())if(own.has(ground!)&&!stars.get(ground))stars.set(ground,CORRECTED_STARS);
    for(const entry of members){
      const label=manual.get(entry.id);
      const mode=modeOf(entry,label);
      if(!label?.mode&&mode!==(sourceSuggestion(entry)??'other'))recognised++;
      jobs.push({path:entry.fullPath,key:auditKey(entry),name:entry.baseName,crc32:entry.crc32,fileSize:entry.fileSize,
        mode,stars:label?.rating??0,
        // Copies and remixes of one map share its weight.
        weight:trainingWeight(label?.rating??stars.get(entry.ground))/members.length,family:index,kin:family.kin,holdout:family.holdout,
        ...(entry.ground&&own.has(entry.ground)?{corrected:true as const}:{})});
    }
  });
  notes.push(jobs.length+' maps to learn from in '+new Set(jobs.map(job=>job.family)).size+' families, '+new Set(jobs.map(job=>job.kin)).size+' with the similar ones joined. '+
    recognised+' maps without your category are called something else but look like Climb to the map recognition: they count as Climb, or as no mode when it is unsure.');
  if(own.size)notes.push(own.size+' drawings of the Map AI whose ground you changed much are among them. Without stars from you each weighs as much as a map with '+CORRECTED_STARS+'.');
  if(pairs.length)notes.push(pairs.length+' drawings that you corrected a little are not learned from as maps of their own. They are kept for a lesson from corrections, which takes '+MAP_AI_PAIRS+'.');
  return {jobs,skipped,labelKeys:keys,scanned:entries.length,resolver:scanner.getResolver(),
    /** Drawings of the Map AI somebody corrected a little, with the mode of the map. */
    corrected:pairs.map((pair):CorrectedPair=>{
      const label=manual.get(pair.map.id);
      return {...pair,mode:label?.mode||!pair.mode?modeOf(pair.map,label):pair.mode};
    }),
    /** Lines for the log of a training. */
    notes};
}

/** Measures what the maps of a training draw (coverage and visible box of every picture) before the maps themselves.
 * Unchanged pictures are not read again. Only under the training lock: the scenery training writes the same files. */
export async function measurePictures(home:string,{resolver}:Pick<Awaited<ReturnType<typeof libraryJobs>>,'resolver'>,progress:(done:number,total:number)=>void) {
  await visualAssets(path.join(home,'visual-cache'),resolver,progress);
}

/** The opaque part of each picture, from the thumbnails `measurePictures` made. */
export function scannedBoxes():Boxes {
  const cache=path.resolve('data/generator/visual-cache');
  return pictureBoxes(JSON.parse(fs.readFileSync(path.join(cache,'assets.json'),'utf8')),fs.readFileSync(path.join(cache,'images.bin')));
}

export async function exportDataset(options:ExportOptions&{library:Pick<Awaited<ReturnType<typeof libraryJobs>>,'jobs'|'skipped'>}):Promise<DatasetMeta> {
  const {out,signal,progress}=options;
  fs.mkdirSync(out,{recursive:true});
  for(const name of fs.readdirSync(out))if(/^(rasters-\d+\.bin|maps\.jsonl|meta\.json)$/.test(name))fs.rmSync(path.join(out,name));
  const {jobs:all,skipped:before}=options.library;
  const skipped={...before};
  // One fixed order, whatever order the folders were scanned in.
  const sorted=[...all].sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:a.name<b.name?-1:a.name>b.name?1:0);
  const jobs=options.limit?sorted.slice(0,options.limit):sorted;
  const count=Math.max(1,Math.min(options.workers??Math.max(1,availableParallelism()-2),8,jobs.length));
  const opacity=pictureOpacity(path.resolve('data/generator')),boxes=scannedBoxes();
  // The workers finish in any order. The rows are written in the order of the jobs, so two
  // exports of one library give the same rows and files made from them stay valid.
  const records:(string|undefined)[]=Array.from({length:jobs.length});
  const byMode:Record<string,number>={},likedByMode:Record<string,number>={};
  const train={maps:0,rated:0,byMode:{} as Record<string,number>,likedByMode:{} as Record<string,number>};
  const identity=createHash('sha256').update(String(DATASET_VERSION));
  const rowIdentity:(string|undefined)[]=Array.from({length:jobs.length});
  let cursor=0,done=0,exported=0,rated=0,heldOut=0;
  // Programs, not threads: Node now and then crashes as a whole when a thread is ended from outside
  const pool:ChildProcess[]=[];
  try {
    await Promise.all(Array.from({length:count},(_,shard)=>new Promise<void>((resolve,reject)=>{
      const worker=fork(fileURLToPath(new URL('./export-worker.ts',import.meta.url)),[],{execArgv:TSX_ARGS,serialization:'advanced',stdio:['ignore','ignore','inherit','ipc']});
      worker.send({start:{file:path.join(out,'rasters-'+shard+'.bin'),shard,opacity,boxes,barred:[...options.barred??[]]}});
      pool.push(worker);
      // A worker holds one job at a time: this is the one its next answer belongs to.
      let current=-1;
      const next=()=>{
        if(signal?.aborted){reject(Error('Export cancelled'));return;}
        current=cursor<jobs.length?cursor++:-1;
        worker.send(current>=0?{job:jobs[current]}:null!,error=>{if(error)reject(error);});
      };
      worker.on('error',reject)
        .on('exit',()=>{if(current<0)resolve();else reject(Error('A program of the export ended before its work was done'));});
      worker.on('message',(message:{record:MapRecord}|{name:string;skipped:string})=>{
        done++;
        if('skipped' in message){skipped[message.skipped]=(skipped[message.skipped]??0)+1;}
        else{
          const r=message.record;
          records[current]=JSON.stringify(r);
          rowIdentity[current]=r.key+'|'+r.width+'|'+r.height;
          exported++;
          byMode[r.mode]=(byMode[r.mode]??0)+1;
          if(r.stars>=4)likedByMode[r.mode]=(likedByMode[r.mode]??0)+1;
          if(r.stars)rated++;
          if(r.holdout)heldOut++;
          else{
            train.maps++;
            if(r.stars)train.rated++;
            train.byMode[r.mode]=(train.byMode[r.mode]??0)+1;
            if(r.stars>=4)train.likedByMode[r.mode]=(train.likedByMode[r.mode]??0)+1;
          }
        }
        if(done%100===0||done===jobs.length)progress?.(done,jobs.length);
        next();
      });
      next();
    })));
  } finally {
    await Promise.all(pool.map(worker=>worker.pid===undefined||worker.exitCode!==null||worker.signalCode!==null?undefined:
      new Promise(done=>{worker.once('exit',done);endChild(worker);})));
  }
  const lines=fs.openSync(path.join(out,'maps.jsonl'),'w');
  try {
    for(let i=0;i<records.length;i++){
      if(records[i]===undefined)continue;
      fs.writeSync(lines,records[i]+'\n');
      identity.update('\n'+rowIdentity[i]);
    }
  } finally { fs.closeSync(lines); }
  const meta:DatasetMeta={version:DATASET_VERSION,created:new Date().toISOString(),unitsPerPixel:UNITS_PER_PIXEL,
    cellPixels:CELL_PIXELS,planes:DATASET_PLANES,kinds:KIND_COUNT,modes:RECOGNITION_MODES,maps:exported,shards:count,
    skipped,identity:identity.digest('hex').slice(0,32),byMode,likedByMode,rated,heldOut,train,boxes};
  fs.writeFileSync(path.join(out,'meta.json'),JSON.stringify(meta,null,1));
  return meta;
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const args=process.argv.slice(2);
  const flag=(name:string)=>{const i=args.indexOf(name);return i>=0?args[i+1]:undefined;};
  const started=Date.now(),home=path.resolve('data/generator');
  const lock=lockForTraining(home);
  const library=await libraryJobs(home);
  for(const note of library.notes)console.log(note);
  await measurePictures(home,library,(done,total)=>{if(done%1024===0||done===total)console.log('pictures',done,total);});
  lock.close();
  const meta=await exportDataset({library,out:path.resolve(flag('--out')??'data/generator/mapgen/dataset'),
    // As in training: props of pictures that stay out of generated maps are left out.
    barred:barredArtwork(home),
    workers:flag('--workers')?Number(flag('--workers')):undefined,limit:flag('--limit')?Number(flag('--limit')):undefined,
    progress:(done,total)=>{if(done%1000===0||done===total)console.log('export',done,total);}});
  console.log('Dataset',JSON.stringify(meta,null,1),Math.round((Date.now()-started)/1000)+' s');
  process.exit(0);
}
