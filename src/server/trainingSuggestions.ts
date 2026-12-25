import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import type { MapIndexEntry } from '../shared/apiTypes';
import {
  LOW_TRAINING_CONFIDENCE, RECOGNITION_MODES, type SuggestedMode, type TrainingCategory,
  type TrainingSourceLabel, type TrainingSuggestion,
} from '../shared/trainingLabels';
import { auditKey } from './climbCollections';

// Output order of scripts/ai/recognize.py, independent of the order of categories in SQLite.
const MODES = RECOGNITION_MODES;
const DIM = 64;
const MIN_COSINE = 0.90;
const NEIGHBORS = 8;
interface Prediction { scores:number[]; vector:Float32Array }
interface Example { key:string; category:TrainingCategory; vector:Float32Array }
interface Snapshot {
  /** The categories and the files they are given to. Stars are no part of it: they change no suggestion. */
  taught:string;
  refs:Pick<MapIndexEntry,'id'|'crc32'|'fileSize'>[];
  result:Map<string,TrainingSuggestion>;
}
interface Model { path:string; stamp:string; fresh?:Buffer; items:Map<string,Prediction>; snapshot?:Snapshot }
// Keep only the active file. An atomic replacement has a new file identifier,
// even on volumes where the modification time alone is insufficient.
let current:Model|undefined;

function decode(item:unknown,classes:number):Prediction|undefined {
  if (!Array.isArray(item)||item.length!==2) return;
  const [scores,code]=item;
  if (!Array.isArray(scores)||scores.length!==classes||
      !scores.every(p=>Number.isFinite(p)&&p>=0&&p<=1)) return;
  const total=scores.reduce((a,b)=>a+b,0);
  if (Math.abs(total-1)>0.001||typeof code!=='string'||code.length!==88) return;
  const bytes=Buffer.from(code,'base64');
  if (bytes.length!==DIM||bytes.toString('base64')!==code) return;
  // Quantisation changes the length slightly. Read signed int8 before normalising.
  const vector=Float32Array.from(new Int8Array(bytes.buffer,bytes.byteOffset,DIM));
  const length=Math.sqrt(dot(vector,vector));
  if (!length) return;
  for (let i=0;i<DIM;i++) vector[i]/=length;
  // Human examples can already teach new classes to old embeddings.
  return {scores:MODES.map((_,i)=>(scores[i]??0)/total),vector};
}

export function recognitionStamp(dir:string) {
  const stat=statSync(resolve(dir,'recognition.json'),{bigint:true,throwIfNoEntry:false});
  return stat ? [stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join('/') : '';
}

function readModel(dir:string) {
  const path=resolve(dir,'recognition.json');
  const stat=statSync(path,{bigint:true,throwIfNoEntry:false});
  if (!stat) { current=undefined; return; }
  const stamp=[stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join('/');
  const cached=current?.path===path&&current.stamp===stamp?current:undefined;
  if (cached&&!cached.fresh) return cached;
  // Two in-place writes on Windows can share a timestamp and size. Compare
  // bytes until the timestamp settles, then use metadata alone on hot reads.
  const bytes=readFileSync(path);
  const fresh=Math.abs(Date.now()-Number(stat.mtimeMs))<1000;
  if (cached?.fresh?.equals(bytes)) {
    if (!fresh) cached.fresh=undefined;
    return cached;
  }
  const data=JSON.parse(bytes.toString('utf8'));
  // Categories are append-only, so a file from before a later category was added
  // still matches on its prefix. The missing classes score zero until the next training run.
  const classes=data?.version===3&&Array.isArray(data.modes)?data.modes.length:0;
  const supported=classes>=5&&classes<=MODES.length&&data.modes.every((m:string,i:number)=>m===MODES[i]);
  if (!supported||!data.items||typeof data.items!=='object'||Array.isArray(data.items)) {
    throw new Error('Unsupported map recognition file');
  }
  const items=new Map<string,Prediction>();
  for (const [key,item] of Object.entries(data.items)) {
    const prediction=decode(item,classes);
    if (prediction) items.set(key,prediction);
  }
  current={path,stamp,items,fresh:fresh?bytes:undefined};
  return current;
}

/** What the network alone says about a map file, without the votes of the owner's corrections. */
export function recogniser(dir:string):(map:Pick<MapIndexEntry,'crc32'|'fileSize'>)=>{mode:SuggestedMode;confidence:number}|undefined {
  const items=readModel(dir)?.items;
  return map=>{
    const scores=items?.get(auditKey(map))?.scores;
    if (!scores) return;
    const best=scores.indexOf(Math.max(...scores));
    return {mode:MODES[best],confidence:scores[best]};
  };
}

function dot(a:Float32Array,b:Float32Array) {
  let d=0;
  for (let i=0;i<DIM;i++) d+=a[i]*b[i];
  return d;
}

type Index = Example[] | {axis:Float32Array; split:number; left:Index; right:Index};
/** Split a large collection along the direction between distant examples.
 * The median keeps batches balanced even when many maps have similar features. */
function buildIndex(items:Example[]):Index {
  if (items.length<=48) return items;
  const far=(p:Float32Array)=>{
    let min=Infinity, result=items[0].vector;
    for (const item of items) {
      const score=dot(p,item.vector);
      if (score<min) { min=score; result=item.vector; }
    }
    return result;
  };
  const a=far(items[0].vector),b=far(a);
  const axis=a.map((v,i)=>v-b[i]);
  const length=Math.hypot(...axis)||1;
  for (let i=0;i<DIM;i++) axis[i]/=length;
  const projections=items.map(e=>({e,d:dot(axis,e.vector)})).sort((a,b)=>a.d-b.d);
  const half=Math.floor(items.length/2),split=projections[half].d;
  const sorted=projections.map(p=>p.e);
  return {axis,split,left:buildIndex(sorted.slice(0,half)),right:buildIndex(sorted.slice(half))};
}

function nearest(index:Index,vector:Float32Array) {
  const votes:{category:TrainingCategory;similarity:number}[]=[];
  let leaves=0;
  // Exact for small feedback sets. Cap work per query on a bulk-labelled library.
  function visit(node:Index) {
    if (leaves>=4) return;
    if (Array.isArray(node)) {
      leaves++;
      for (const example of node) {
        const similarity=Math.min(1,dot(vector,example.vector));
        if (similarity<=MIN_COSINE||(votes.length===NEIGHBORS&&similarity<=votes.at(-1)!.similarity)) continue;
        const i=votes.findIndex(v=>v.similarity<similarity);
        votes.splice(i<0?votes.length:i,0,{category:example.category,similarity});
        if (votes.length>NEIGHBORS) votes.pop();
      }
      return;
    }
    const delta=dot(vector,node.axis)-node.split;
    visit(delta<0?node.left:node.right);
    // On the unit sphere, squared distance equals 2 - 2*cosine.
    const cutoff=votes.length===NEIGHBORS?votes.at(-1)!.similarity:MIN_COSINE;
    if (delta*delta<=2*(1-cutoff)) visit(delta<0?node.right:node.left);
  }
  visit(index);
  return votes;
}

function suggest(item:Prediction,examples:Index|undefined,defaults:Map<string,number>):TrainingSuggestion {
  const scores=item.scores.slice();
  const votes=examples?nearest(examples,item.vector):[];
  const support=new Map<number,number>();
  let total=1;
  for (const {category,similarity} of votes) {
    // The network contributes one prior vote. Near-identical corrections can
    // overrule it, while marginal neighbours have little effect.
    const weight=2.65*((similarity-MIN_COSINE)/(1-MIN_COSINE))**3;
    scores[MODES.indexOf(category.mode as SuggestedMode)]+=weight;
    if (!category.builtIn) support.set(category.id,(support.get(category.id)??0)+weight);
    total+=weight;
  }
  const best=scores.indexOf(Math.max(...scores));
  const mode=MODES[best];
  // Rank after applying human corrections. The second choice must come from
  // the same votes and denominator as the first, including ties.
  const second=scores.reduce((top,v,i)=>i!==best&&v>scores[top]?i:top,best===0?1:0);
  let confidence=scores[best]/total,categoryId=defaults.get(mode);
  // A strong mode prediction alone says nothing about a particular custom
  // subcategory. Only manual evidence can propose one.
  for (const [id,score] of support) if (score/total>=LOW_TRAINING_CONFIDENCE) {
    categoryId=id;
    confidence=score/total;
  }
  const original=MODES[item.scores.indexOf(Math.max(...item.scores))];
  return {mode,confidence,examples:votes.length,...(categoryId===undefined?{}:{categoryId}),
    ...(categoryId===defaults.get(mode)?{alternative:{mode:MODES[second],confidence:scores[second]/total}}:{}),
    ...(original!==mode || categoryId!==defaults.get(mode) ? {originalMode:original} : {})};
}

/** Predictions and manual labels use scanner IDs. Only the immutable network
 * output uses a content key. Never persist predictions as training labels. */
export function getTrainingSuggestions(dir:string,entries:MapIndexEntry[],
  labels:ReadonlyMap<string,TrainingSourceLabel>,categories:ReadonlyMap<number,TrainingCategory>):Map<string,TrainingSuggestion> {
  const model=readModel(dir);
  if (!model) return new Map();
  const defaults=new Map<string,number>();
  for (const c of categories.values()) if (c.builtIn) defaults.set(c.mode,c.id);
  const assigned=new Map<string,TrainingCategory|null>();
  for (const e of entries) {
    const label=labels.get(e.id);
    const id=label?.categoryId??(label?.mode&&defaults.get(label.mode));
    if (!id) continue; // A star rating alone is not a classification.
    const category=categories.get(id);
    if (!category) continue;
    const key=auditKey(e),previous=assigned.get(key);
    // Count duplicate files once. Exclusions and contradictory labels on
    // copies of the same bytes are not evidence for a neighbouring map.
    assigned.set(key,category.mode==='exclude'||(previous!==undefined&&previous?.id!==id)?null:category);
  }
  const taught=JSON.stringify([[...categories.values()].map(c=>[c.id,c.mode,c.builtIn]),[...assigned].map(([key,c])=>[key,c?.id])]);
  const cached=model.snapshot;
  if (cached?.taught===taught && cached.refs.length===entries.length && entries.every((e,i)=>{
    const prev=cached.refs[i];
    return e.id===prev.id&&e.crc32===prev.crc32&&e.fileSize===prev.fileSize;
  })) return cached.result;

  const examples:Example[]=[];
  for (const [key,category] of assigned) {
    const item=model.items.get(key);
    if (category&&item) examples.push({key,category,vector:item.vector});
  }
  examples.sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:0);
  const index=examples.length?buildIndex(examples):undefined;
  const result=new Map<string,TrainingSuggestion>();
  for (const e of entries) {
    const key=auditKey(e),item=model.items.get(key);
    if (!item) continue;
    // On confirmed maps keep the network's own prediction visible, never
    // classify them from their own correction or from a duplicate copy.
    result.set(e.id,suggest(item,assigned.has(key)?undefined:index,defaults));
  }
  model.snapshot={taught,refs:entries.map(({id,crc32,fileSize})=>({id,crc32,fileSize})),result};
  return result;
}
