/** What a Map AI training left behind (data/generator/mapgen/run, the finished model in waiting) as the server sees it. */
import fs from 'node:fs';
import path from 'node:path';
import { MAP_AI_MODES, type MapAiOther, type MapAiRefused, type MapAiUnfinished, type MapAiWaiting } from '../shared/mapgen/api';
import { completeSet, halfInstalled, installFrom, interrupted, manifestOf, otherModel, questionDir, restoreInterrupted, waitingDir } from '../../scripts/ai/mapgen/publish';
import { acquireTrainingLock, trainingLocked, type TrainingKeys } from './trainingCheckpoint';

export const refusedFile=(models:string)=>path.join(models,'run','refused.json');

/** The training that stopped after its first network, because that came out worse than the installed one, with the
 * options it was started with. */
export function readRefused(models:string):MapAiRefused&{args:string[]}|undefined {
  try {
    const {version,at,worse,compared,args}=JSON.parse(fs.readFileSync(refusedFile(models),'utf8'));
    if(version===1&&Number.isFinite(Date.parse(at))&&
      [worse,args].every(list=>Array.isArray(list)&&list.every(item=>typeof item==='string'))&&compared&&typeof compared==='object')
      return {at,worse,compared,args};
  } catch { /* Nothing waits. */ }
}

/** What the owner decides by, beside the pictures of the pairs. */
export const DECISION='decision.json';
/** The finished model that waits for the owner. */
export function readWaiting(models:string):MapAiWaiting|undefined {
  const dir=waitingDir(models);
  if(!completeSet(dir))return;
  const {created,hours,curves,compared={}}=manifestOf(dir)!;
  let question:Pick<MapAiWaiting,'worse'|'pairs'>={worse:[],pairs:[]};
  try { question=JSON.parse(fs.readFileSync(path.join(questionDir(models),DECISION),'utf8')); }
  catch { /* The model is there all the same, only without pictures. */ }
  return {created,hours,curves,compared,worse:question.worse,pairs:question.pairs};
}
export function readOther(models:string):MapAiOther|undefined {
  const other=otherModel(models);
  if(!other)return;
  const {created,hours}=manifestOf(other)!;
  return {created,hours,newer:created>(manifestOf(models)?.created??'')};
}
/** Whether the owner wants new models installed without being asked, unless they test clearly worse. */
export function installsByItself(dir:string):boolean {
  try { return JSON.parse(fs.readFileSync(path.join(dir,'settings.json'),'utf8')).installMapAi===true; }
  catch { return false; }
}

/** The library a training was started with, beside the export made from it. */
export const libraryFile=(models:string)=>path.join(models,'run','library.json');
/** The options a training can go on with: those that decide whether it starts at all are not among them. */
export function lastingOptions(args:readonly string[]) {
  const once=['--fresh','--accept','--resume','--beside','--stop-after'];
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
    const lesson=MAP_AI_MODES.find(mode=>mode===args[args.indexOf('--focus')+1]&&args.includes('--focus'));
    const name=(lesson?['autoencoder','encode','lesson'] as const:['autoencoder','encode','flow','objects'] as const).find(stage=>!stages[stage]);
    // Only what is in the checkpoint counts.
    const saved=name&&open?.name===name&&open.total>0&&fs.existsSync(path.join(run,name+'.ckpt'));
    return {at,args,labelKeys,run:args.includes('--clean')?'clean':args.includes('--continue')?'continue':'full',...(lesson?{lesson}:{}),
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

/** When a power cut or a killed process stopped the installation of a model, the last complete one comes back. One that was
 * in place already gets the rest done. */
export function repairInstall(dir:string) {
  const models=path.join(dir,'mapgen');
  if(!interrupted(models)&&!halfInstalled(models)||trainingLocked(dir))return;
  const lock=acquireTrainingLock(dir);
  const log=(line:string)=>console.log('[map-ai] '+line);
  try {
    restoreInterrupted(models,log);
    const half=halfInstalled(models);
    if(half)installFrom(models,half,log);
  }
  finally { lock.close(); }
}
