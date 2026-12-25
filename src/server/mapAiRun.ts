/** The work folder of a Map AI training (data/generator/mapgen/run) as the server sees it. */
import fs from 'node:fs';
import path from 'node:path';
import type { MapAiRefused, MapAiUnfinished } from '../shared/mapgen/api';
import { interrupted, restoreInterrupted } from '../../scripts/ai/mapgen/publish';
import { acquireTrainingLock, trainingLocked, type TrainingKeys } from './trainingCheckpoint';

export const refusedFile=(models:string)=>path.join(models,'run','refused.json');

/** The training that came out worse than the installed model and waits for the owner, with the
 * options it was started with. */
export function readRefused(models:string):MapAiRefused&{args:string[]}|undefined {
  try {
    const {version,at,stage,worse,compared,args}=JSON.parse(fs.readFileSync(refusedFile(models),'utf8'));
    if(version===1&&Number.isFinite(Date.parse(at))&&['autoencoder','publish'].includes(stage)&&
      [worse,args].every(list=>Array.isArray(list)&&list.every(item=>typeof item==='string'))&&compared&&typeof compared==='object')
      return {at,stage,worse,compared,args};
  } catch { /* Nothing waits. */ }
}

/** The library a training was started with, beside the export made from it. */
export const libraryFile=(models:string)=>path.join(models,'run','library.json');
/** The options a training can go on with: those that decide whether it starts at all are not among them. */
export function lastingOptions(args:readonly string[]) {
  const once=['--fresh','--accept','--resume','--stop-after'];
  return args.filter((arg,i)=>!once.includes(arg)&&args[i-1]!=='--stop-after');
}

/** The training that was stopped or cut short after its export and can go on, with the options it was started
 * with and the ratings it knows. One that waits for a decision (`readRefused`) is not among them. */
export function readUnfinished(models:string):Omit<MapAiUnfinished,'changed'|'bytes'>&{args:string[];labelKeys:TrainingKeys}|undefined {
  const run=path.join(models,'run');
  // A first network the owner took is worth going on with, also while the maps are exported again for it.
  const taken=fs.existsSync(path.join(run,'accepted.json'));
  if(readRefused(models)||!taken&&!fs.existsSync(path.join(run,'dataset','meta.json')))return;
  try {
    const {version,at,args,labelKeys}=JSON.parse(fs.readFileSync(libraryFile(models),'utf8'));
    const {stages,open}=JSON.parse(fs.readFileSync(path.join(run,'run.json'),'utf8'));
    if(version!==1||!Number.isFinite(Date.parse(at))||!Array.isArray(args)||!labelKeys||!taken&&!stages.export)return;
    const name=(['autoencoder','encode','flow','objects'] as const).find(stage=>!stages[stage]);
    // Only what is in the checkpoint counts.
    const saved=name&&open?.name===name&&open.total>0&&fs.existsSync(path.join(run,name+'.ckpt'));
    return {at,args,labelKeys,run:args.includes('--clean')?'clean':args.includes('--continue')?'continue':'full',
      ...(name?{step:{name,done:saved?open.done:0,total:saved?open.total:0}}:{})};
  } catch { /* Nothing to go on with. */ }
}

export function runBytes(models:string) {
  let bytes=0;
  for(const file of fs.readdirSync(path.join(models,'run'),{recursive:true,withFileTypes:true}))
    if(file.isFile())bytes+=fs.statSync(path.join(file.parentPath,file.name),{throwIfNoEntry:false})?.size??0;
  return bytes;
}

/** Remove the networks, checkpoints and data of the last training. Only under the training lock. */
export function discardRun(models:string) {
  // First what says that something waits: a removal that is cut short must not leave a decision without its networks.
  fs.rmSync(refusedFile(models),{force:true});
  fs.rmSync(path.join(models,'run'),{recursive:true,force:true});
}

/** When a power cut or a killed process stopped the installation of a model, the last complete one comes back. */
export function repairInstall(dir:string) {
  const models=path.join(dir,'mapgen');
  if(!interrupted(models)||trainingLocked(dir))return;
  const lock=acquireTrainingLock(dir);
  try { restoreInterrupted(models,line=>console.log('[map-ai] '+line)); }
  finally { lock.close(); }
}
