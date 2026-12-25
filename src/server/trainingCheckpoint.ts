import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { RatingCount } from '../shared/trainingLabels';
import { writeFileAtomic } from './safeFileWriter';
import { auditKey } from './climbCollections';
import { recordResult, type Progress, type TrainingMeasurements } from './trainingResults';
import { inEnglish } from '../shared/i18n';

export type TrainingKind = 'maps' | 'scenery';
export type TrainingKeys = Record<string,string>;
type Snapshot = { trainedAt: number; keys: TrainingKeys; progress?:Progress;
  /** Scenery training: the maps it left out (excludedFiles). Older ones left out none and have no list. */
  excluded?:string[] };
const filename = (dir:string, kind:FailureKind) => join(dir,'trained-'+kind+'.json');

export function changedTrainingKeys(current:TrainingKeys, previous:TrainingKeys,kind:TrainingKind):number {
  // A training knows maps by their files. Renaming one changes nothing for it, and a bulk correction
  // cannot exhaust the training threshold with clones: a file counts when what is said of it is different.
  const fileOf=(id:string,value:string)=>kind==='scenery'?id:recordFile(value).key;
  const said=(keys:TrainingKeys)=>{
    const files=new Map<string,Set<string>>();
    for(const [id,value] of Object.entries(keys)){
      const file=fileOf(id,value);
      files.set(file,(files.get(file)??new Set()).add(value));
    }
    return files;
  };
  const now=said(current),then=said(previous),changes=new Set<string>();
  for(const file of new Set([...now.keys(),...then.keys()])){
    const a=now.get(file),b=then.get(file);
    if(a?.size!==b?.size||[...a??[]].some(value=>!b!.has(value)))changes.add(file);
  }
  // A map that was edited and saved in its place is another file, and one change.
  for(const [id,value] of Object.entries(previous))if(Object.hasOwn(current,id)){
    const before=fileOf(id,value),after=fileOf(id,current[id]);
    if(before!==after&&changes.has(after))changes.delete(before);
  }
  return changes.size;
}

/** One remembered map record, `[crc32, fileSize, rating, category, mode]`; `key` stands for the file. */
export function recordFile(value:string):{key:string;mode:string|null;rating:number|null;category:string|null} {
  const [crc32,fileSize,rating,category,mode]=JSON.parse(value);
  if(!Number.isSafeInteger(crc32)||!Number.isSafeInteger(fileSize))throw Error('Invalid map fingerprint');
  return {key:auditKey({crc32,fileSize}),mode:mode??null,rating:rating??null,category:category??null};
}

/** The files of the maps the owner excludes, copies once. */
export const excludedFiles=(keys:TrainingKeys):string[]=>
  [...new Set(Object.values(keys).map(recordFile).filter(row=>row.mode==='exclude').map(row=>row.key))];

/** Map records of `then` that are gone from `now`: neither the id nor the file itself has a record any
 * more. A renamed map keeps the file, a map saved again in place keeps the id. */
export function lostRecords(now:TrainingKeys,then:TrainingKeys):string[] {
  const gone=Object.keys(then).filter(id=>!Object.hasOwn(now,id));
  if(!gone.length)return gone;
  const files=new Set(Object.values(now).map(value=>recordFile(value).key));
  return gone.filter(id=>!files.has(recordFile(then[id]).key));
}
/** Map records of `then` that were excluded, and neither that id nor the file itself is excluded in `now`. */
export function lostExclusions(now:TrainingKeys,then:TrainingKeys):string[] {
  const excluded=(keys:TrainingKeys,id:string)=>Object.hasOwn(keys,id)&&recordFile(keys[id]).mode==='exclude';
  const files=new Set(Object.keys(now).filter(id=>excluded(now,id)).map(id=>recordFile(now[id]).key));
  return Object.keys(then).filter(id=>excluded(then,id)&&!excluded(now,id)&&!files.has(recordFile(then[id]).key));
}
export const countOf=(keys:TrainingKeys):RatingCount=>{
  const rows=Object.values(keys);
  return {records:rows.length,excluded:rows.filter(value=>recordFile(value).mode==='exclude').length};
};
/** So many records do not go by themselves: an older or a new file took the place of the store. */
export const manyLost=(lost:number,total:number)=>lost>20&&lost>total*.05;

/** Must run after publishing a validated model, still under training.sqlite.
 * Never re-read the labels here. New edits during training belong to the next pass. */
export function saveTrainingCheckpoint(dir:string, kind:TrainingKind, keys:TrainingKeys, trainedAt=Date.now(), measurements?:TrainingMeasurements, excluded?:string[]) {
  mkdirSync(dir,{recursive:true});
  const previous=readTrainingCheckpoint(dir,kind);
  const progress=measurements?recordResult(kind,measurements,trainedAt,
    changedTrainingKeys(keys,previous.keys,kind),previous.progress):undefined;
  // The last file that knew a large number of lost ratings or exclusions is kept, also when the owner agreed to train without them.
  const known=countOf(kind==='maps'?previous.keys:{});
  if(known.records&&(manyLost(lostRecords(keys,previous.keys).length,known.records)||
      manyLost(lostExclusions(keys,previous.keys).length,known.excluded))){
    writeFileAtomic(join(dir,'trained-maps.previous.json'),readFileSync(filename(dir,kind)));
  }
  // Counts, evaluation and summaries advance as a unit, including for CLI training.
  writeFileAtomic(filename(dir,kind),Buffer.from(JSON.stringify({trainedAt,keys,progress,excluded})));
}

export function readTrainingCheckpoint(dir:string,kind:FailureKind):Snapshot {
  const file=filename(dir,kind);
  if(!existsSync(file))return {trainedAt:0,keys:{}};
  const data=JSON.parse(readFileSync(file,'utf8'));
  if(!Number.isSafeInteger(data?.trainedAt)||data.trainedAt<=0||!data.keys||Array.isArray(data.keys)||
    typeof data.keys!=='object'||!Object.values(data.keys).every(v=>typeof v==='string')) {
    throw Error('Invalid training checkpoint');
  }
  return data;
}

export interface TrainingFailure { at:number; message:string }
/** The Map AI has its own long training and its own note. */
export type FailureKind=TrainingKind|'mapai';
const failureFile=(dir:string,kind:FailureKind)=>join(dir,'failed-'+kind+'.json');
/** Remember why a run ended without publishing, in one line, for the administration panel.
 * The full output is in data/logs/training-<date>.log. */
export function saveTrainingFailure(dir:string,kind:FailureKind,error:unknown,at=Date.now()) {
  const text=error instanceof Error?error.message:String(error);
  const message=text.split(/\r?\n/).find(line=>line.trim())?.trim().slice(0,400)||inEnglish('unknown_error');
  try {
    mkdirSync(dir,{recursive:true});
    writeFileAtomic(failureFile(dir,kind),Buffer.from(JSON.stringify({at,message})));
  } catch { /* The log still has the reason. */ }
}
export function clearTrainingFailure(dir:string,kind:FailureKind) {
  try { rmSync(failureFile(dir,kind),{force:true}); } catch { /* A stale note is replaced by the next run. */ }
}
/** The reason of the last failed run, unless a later run published a model. */
export function readTrainingFailure(dir:string,kind:FailureKind,trainedAt=0):TrainingFailure|undefined {
  try {
    const data=JSON.parse(readFileSync(failureFile(dir,kind),'utf8'));
    if(Number.isSafeInteger(data?.at)&&data.at>trainedAt&&typeof data.message==='string'&&data.message){
      return {at:data.at,message:data.message.slice(0,400)};
    }
  } catch { /* No note, or an unreadable one. */ }
}

/** Locks that this server holds for a drawing of the gallery. Whoever wants the lock gets it at once: the drawing is
 * broken off and made again later. */
const lent=new Map<string,()=>void>();
/** Answers a function for the moment when the drawing is done. */
export function lendTrainingLock(dir:string,giveBack:()=>void) {
  const key=resolve(dir);
  lent.set(key,giveBack);
  return ()=>{ if(lent.get(key)===giveBack)lent.delete(key); };
}
export function takeBackLock(dir:string) {
  const giveBack=lent.get(resolve(dir));
  lent.delete(resolve(dir));
  giveBack?.();
}

/** Take the training mutex for a CLI trainer. The administration panel probes the same file for a
 * few milliseconds, so wait briefly instead of failing on that probe. A real trainer still fails
 * after the timeout. Close the returned handle to release the lock. */
export function acquireTrainingLock(dir:string) {
  takeBackLock(dir);
  const db=new DatabaseSync(join(dir,'training.sqlite'));
  try {
    db.exec('PRAGMA busy_timeout=3000');
    db.exec('BEGIN EXCLUSIVE');
    return db;
  } catch(e) { db.close(); throw e; }
}

/** Probe the same SQLite mutex as both CLI trainers. A crash automatically
 * releases the real lock. A lost race after this probe is handled by the CLI. */
export function trainingLocked(dir:string) {
  const file=join(dir,'training.sqlite');
  if(!existsSync(file)||lent.has(resolve(dir)))return false;
  const db=new DatabaseSync(file);
  try {
    db.exec('BEGIN EXCLUSIVE');
    return false;
  } catch(e) {
    if((e as {errcode?:number}).errcode===5)return true;
    throw e;
  } finally { db.close(); }
}
