/** What an installed Map AI learned from, and how its networks read the latents.
 *
 * The owner keeps adding, deleting and rating maps between trainings. For the installed networks
 * to be kept or trained on, three things have to survive that:
 *  - no map a network learned from is later used to test it. The split of the library into
 *    training maps and held-out maps is worked out again whenever the library changes, and a few
 *    families change sides each time;
 *  - the latents keep the scale the networks learned to read. Their statistics are measured over
 *    the training maps, so they move with the library;
 *  - the autoencoder still knows the kind of maps there are.
 * The driver writes this record next to the model when it publishes, and reads it before the next
 * training. */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { DATASET_VERSION } from './export-dataset';
import { learnedKeys, LINEAGE_FILE } from './publish';

export interface Lineage {
  version:1;
  /** Keys of the training maps the installed autoencoder learned from. */
  encoder:string[];
  /** Keys of every map the installed map network and objects network learned from, over all the
   * runs that trained them on. */
  networks:string[];
  /** Keys that only the extra lessons in a mode learned from. They go with the lessons. */
  lessons?:Record<string,string[]>;
  /** Keys that were held out when the model was published. */
  held:string[];
  /** Mean and spread of every latent channel and the latent of empty sky: the scale of the latents. */
  mean:number[]; std:number[]; empty:number[];
}

/** Raise this when a trained autoencoder no longer reads or gives back the same thing: another
 * coding of the planes into its channels (`featurise` and `defeaturise` in data.py) or another
 * architecture (autoencoder.py). A change of what the planes mean raises DATASET_VERSION instead.
 * Losing a trained autoencoder costs a full training, so nothing else counts: not the text of the
 * code, not how it is trained and not for how long. tests/mapAiLineage.test.ts and
 * tests/test_mapgen.py fail when one of the two numbers has to go up. */
export const AUTOENCODER_VERSION=1;
/** What a trained autoencoder is. `model.json` keeps it, and an installed autoencoder is only
 * kept while it is the same. */
export function autoencoderRecipe():string {
  return 'dataset '+DATASET_VERSION+', autoencoder '+AUTOENCODER_VERSION;
}
/** Whether the autoencoder that `model.json` describes with `stored` is the one of this code. The
 * first model was described by a digest of source files; that digest is dataset 4, autoencoder 1. */
export function sameAutoencoder(stored:string|undefined):boolean {
  return (stored==='bfd8a01c76101dbc76ebd9ed1f0335cec63bd8dfd9f4d030e1d14a6cfaae0321'?'dataset 4, autoencoder 1':stored)===autoencoderRecipe();
}

export function readLineage(install:string):Lineage|undefined {
  try {
    const data=JSON.parse(fs.readFileSync(path.join(install,LINEAGE_FILE),'utf8')) as Lineage;
    const keys=[data.encoder,data.networks,data.held],numbers=[data.mean,data.std,data.empty];
    if(data.version!==1||!keys.every(list=>Array.isArray(list)&&list.every(key=>typeof key==='string'))||!data.encoder.length||
      !numbers.every(row=>Array.isArray(row)&&row.length===data.mean.length&&row.every(Number.isFinite))||!data.mean.length)return;
    return data;
  } catch { return; }
}

/** The split of a model that is kept: a family with a map that an installed network learned from
 * stays among the training maps, and a family that was held out stays held out. Here and below
 * families of similar maps count as one (ExportJob.kin). Families the model
 * has never seen keep the side today's library gives them. Returns the jobs and how many of them
 * changed sides. */
export function keepSplit<T extends {key:string;kin:number;holdout:boolean}>(jobs:readonly T[],lineage:Lineage):{jobs:T[];moved:number} {
  const learned=learnedKeys(lineage),held=new Set(lineage.held);
  // Per family the strongest tie of its members: 2 learned from, 1 held out, 0 unknown.
  const tie=new Map<number,number>();
  for(const job of jobs){
    const known=learned.has(job.key)?2:held.has(job.key)?1:0;
    if(known>(tie.get(job.kin)??0))tie.set(job.kin,known);
  }
  let moved=0;
  const kept=jobs.map(job=>{
    const known=tie.get(job.kin)??0,holdout=known===2?false:known===1?true:job.holdout;
    if(holdout===job.holdout)return job;
    moved++;
    return {...job,holdout};
  });
  return {jobs:kept,moved};
}

/** The library's own split sets a fifth of the map families aside (climbCollections). The Map AI
 * is tested on one in HELD_OUT_PART of those and learns from the rest: one map in twenty is plenty
 * to see whether a network learns or only memorises, and every map it may learn from shows in what
 * it draws, most of all in the modes with a hundred or two hundred maps. */
export const HELD_OUT_PART=4;
/** Whether a held-out family stays held out. Read off the content of the family's first map, so
 * the answer is the same in every run and on every computer. */
export function staysHeldOut(key:string):boolean {
  let h=0x811c9dc5;
  for(let i=0;i<key.length;i++)h=Math.imul(h^key.charCodeAt(i),0x01000193);
  return (h>>>0)%HELD_OUT_PART===0;
}
/** Move the held-out families that do not stay held out to the training maps. Run after
 * `keepSplit`: a map that a network learned from is a training map by then, and a held-out map
 * that is let go here was never learned from, so nothing a network is tested on has been seen. */
export function testOnFewer<T extends {key:string;kin:number;holdout:boolean}>(jobs:readonly T[]):{jobs:T[];released:number} {
  const first=new Map<number,string>();
  for(const job of jobs){
    const known=first.get(job.kin);
    if(job.holdout&&(known===undefined||job.key<known))first.set(job.kin,job.key);
  }
  let released=0;
  const kept=jobs.map(job=>{
    if(!job.holdout||staysHeldOut(first.get(job.kin)!))return job;
    released++;
    return {...job,holdout:false};
  });
  return {jobs:kept,released};
}

/** When it was trained, the autoencoder learned from four fifths of the library. It is kept while
 * it still knows four fifths of that share of today's library (0.64 of all its maps, held out or
 * not) and four in five of the maps it learned from are still there. Distinct maps count, not
 * copies of one map. The split is left out of it on purpose: letting held-out maps be learned from
 * (`testOnFewer`) changes what the other two networks see, not what the autoencoder knows. */
export const ENCODER_KNOWS=.64;
export function encoderFits(jobs:readonly {key:string}[],lineage:Lineage):boolean {
  const learned=new Set(lineage.encoder),all=new Set<string>();
  for(const job of jobs)all.add(job.key);
  let known=0;
  for(const key of all)if(learned.has(key))known++;
  return all.size>0&&known>=ENCODER_KNOWS*all.size&&known>=.8*learned.size;
}

/** Distinct keys of the training rows and of the held-out rows of an export. */
export async function exportedKeys(dataset:string):Promise<{training:string[];held:string[]}> {
  const training=new Set<string>(),held=new Set<string>();
  const lines=readline.createInterface({input:fs.createReadStream(path.join(dataset,'maps.jsonl')),crlfDelay:Infinity});
  for await(const line of lines){
    if(!line)continue;
    const row=JSON.parse(line) as {key:string;holdout:boolean};
    (row.holdout?held:training).add(row.key);
  }
  // Copies of one map share a key and a family, so a key is on one side only. Were it ever on
  // both, it counts as learned from.
  return {training:[...training],held:[...held].filter(key=>!training.has(key))};
}
