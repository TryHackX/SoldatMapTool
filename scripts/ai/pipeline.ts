/** Shared plumbing of the local training drivers: staged runs that can resume,
 * Python stages that report progress and can be cancelled, and GPU sampling. */
import '../../src/server/programEnd';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { format } from 'node:util';
import { writeFileAtomic } from '../../src/server/safeFileWriter';
import { acquireTrainingLock } from '../../src/server/trainingCheckpoint';
import { endChild, PYTHON } from '../../src/server/platform';
import { TRAINING_REASONS } from '../../src/shared/trainingReasons';

export class TrainingCancelled extends Error {
  constructor() { super('Training cancelled'); }
}

/** A trainer gave a reason of its own, such as too few maps: another start would end the same way. */
export class TrainerRefused extends Error {}

/** Ends a driver that cannot start. The reason alone is what a person can use, and the server shows it. */
export function cannotStart(reason:string):never {
  console.error('Error: '+reason);
  process.exit(1);
}
/** Reads the options of a driver and returns the arguments that are none. A mistyped option ends it: left
 * out in silence, it would turn hours of training into another training than the one asked for. */
export function readOptions(args:readonly string[],flags:readonly string[],valued:readonly string[]=[]):string[] {
  const rest=args.filter((arg,i)=>!valued.includes(args[i-1])&&!flags.includes(arg)&&!valued.includes(arg));
  const unknown=rest.find(arg=>arg.startsWith('-'))??rest[1];
  if(unknown!==undefined)cannotStart('Unknown option '+unknown+'. Known are auto, cpu or cuda, '+
    [...flags,...valued.map(name=>name+' VALUE')].join(', ')+'.');
  return rest;
}
/** The training lock for a driver, until it ends. */
export function lockForTraining(home:string) {
  try { return acquireTrainingLock(home); }
  catch(error) {
    if((error as {errcode?:number}).errcode!==5)throw error;
    cannotStart(TRAINING_REASONS.cardTaken);
  }
}

/** Finds the reason in what a Python script prints to standard error: the exception of its last traceback, or
 * the last line of a script that only says why it ends. */
function reasonReader() {
  let reason='',inside=false,raised=false;
  return {
    line(text:string) {
      if(text.startsWith('Traceback (most recent call last)')){inside=true;return;}
      if(!text.trim()||/^\s/.test(text)||raised&&!inside)return;
      // What follows the exception is the rest of its message.
      reason=text.trim();
      if(inside){inside=false;raised=true;}
    },
    error(script:string,code:number|null) {
      if(/^Python was not found|^ModuleNotFoundError: No module named '(torch|numpy)/.test(reason))return TRAINING_REASONS.noPython;
      if(/out of memory|fits? the memory/i.test(reason))return TRAINING_REASONS.cardFull;
      if(reason&&!raised)return reason;
      // The class says something only where the message does not.
      const words=/^[\w.]+: (.* .*)$/.exec(reason)?.[1]??reason;
      return (words||'The trainer gave no reason')+' ('+script+', exit code '+code+')';
    },
  };
}
/** Exit codes that say it is of no use to start a script again: mapgen/exits.py REFUSED, and wrong arguments. */
const FINAL=[5,2];

export const scriptPath=(name:string)=>fileURLToPath(new URL('./'+name,import.meta.url));

const KEEP_TRAINING_LOG_DAYS=14;
/** Mirror the driver's console into `<logDir>/training-YYYY-MM-DD.log`. The server only inherits a
 * trainer's standard output, which never reaches its own log file, so the reason a stage gave for
 * skipping a mode or dropping a result used to vanish with the console window. Logging never
 * stops a training run. */
export function installTrainingLog(logDir:string,label:string) {
  let fd:number|undefined;
  try {
    fs.mkdirSync(logDir,{recursive:true});
    const cutoff=Date.now()-KEEP_TRAINING_LOG_DAYS*24*3600_000;
    for(const name of fs.readdirSync(logDir)){
      if(!/^training-\d{4}-\d{2}-\d{2}\.log$/.test(name))continue;
      try { if(fs.statSync(path.join(logDir,name)).mtimeMs<cutoff)fs.rmSync(path.join(logDir,name),{force:true}); }
      catch { /* Another process may hold an old log. */ }
    }
    const now=new Date(),pad=(n:number)=>String(n).padStart(2,'0');
    const day=now.getFullYear()+'-'+pad(now.getMonth()+1)+'-'+pad(now.getDate());
    fd=fs.openSync(path.join(logDir,'training-'+day+'.log'),'a');
  } catch { return; }
  const write=(level:string,args:unknown[])=>{
    try { fs.writeSync(fd!,new Date().toTimeString().slice(0,8)+' '+level+' ['+label+'] '+format(...args)+'\n'); }
    catch { /* A full disk must not end the run. */ }
  };
  for(const [level,name] of [['INFO ','log'],['INFO ','info'],['WARN ','warn'],['ERROR','error']] as const){
    const original=console[name].bind(console);
    console[name]=(...args:unknown[])=>{original(...args);write(level,args);};
  }
  write('INFO ',['Started',process.argv.slice(2).join(' ')]);
  process.on('uncaughtExceptionMonitor',error=>write('FATAL',[error instanceof Error?error.stack??error.message:error]));
}

export function sha256(...parts:(string|Uint8Array)[]) {
  const hash=createHash('sha256');
  for(const part of parts)hash.update(part);
  return hash.digest('hex');
}
/** Content digest of the bundled scripts a stage executes. A changed trainer invalidates its stage. */
export function scriptDigest(names:string[]) {
  return sha256(...names.map(name=>fs.readFileSync(scriptPath(name))));
}

/** One cancellation source for a driver: Ctrl+C, a terminated parent, or the
 * administration panel sending {cancel:true} over the fork channel. */
export function cancellation() {
  const controller=new AbortController();
  const stop=()=>controller.abort();
  process.once('SIGINT',stop);
  process.once('SIGTERM',stop);
  process.on('message',message=>{
    if((message as {cancel?:boolean}|null)?.cancel===true)stop();
  });
  // Without an explicit handler a disconnected fork keeps the event loop alive.
  process.on('disconnect',stop);
  return controller.signal;
}

export interface GpuUsage { samples:number; meanUtil:number; maxUtil:number; maxMemoryMiB:number; baseMemoryMiB:number }
/** Sample utilisation of the first GPU once per second. Missing nvidia-smi yields undefined. */
export function sampleGpu() {
  let child:ChildProcess|undefined;
  const util:number[]=[],memory:number[]=[];
  try {
    child=spawn('nvidia-smi',['--query-gpu=utilization.gpu,memory.used','--format=csv,noheader,nounits','-l','1'],
      {windowsHide:true,stdio:['ignore','pipe','ignore']});
    child.on('error',()=>{child=undefined;});
    if(child.stdout)createInterface({input:child.stdout}).on('line',line=>{
      const [u,m]=line.split(',').map(Number);
      if(Number.isFinite(u)&&Number.isFinite(m)){util.push(u);memory.push(m);}
    });
  } catch { child=undefined; }
  return ():GpuUsage|undefined=>{
    endChild(child);
    if(!util.length)return;
    return {samples:util.length,meanUtil:Math.round(util.reduce((a,b)=>a+b,0)/util.length),maxUtil:Math.max(...util),
      maxMemoryMiB:Math.max(...memory),baseMemoryMiB:memory[0]};
  };
}

/** A time limit that only counts while this process is awake. When the owner freezes a training
 * for a quiet night, or the computer sleeps, the timers of this process stand still and afterwards
 * fire all at once: the limit must not end a trainer for hours in which nobody worked. `beat` is
 * how often it looks at the clock: a gap of any length costs three beats at most. Returns a
 * function that stops it. */
export function wakefulTimeout(ms:number,expire:()=>void,beat=10_000,clock:()=>number=Date.now):()=>void {
  const every=Math.max(1,Math.min(beat,ms));
  let left=ms,last=clock();
  const timer=setInterval(()=>{
    const now=clock();
    // A beat that comes much later than it should: this process stood still in between.
    left-=Math.min(now-last,3*every);
    last=now;
    if(left<=0){clearInterval(timer);expire();}
  },every);
  return ()=>clearInterval(timer);
}

export interface PythonOptions {
  signal?:AbortSignal;
  /** The longest the script may run, counted while this process is awake. */
  timeoutMs?:number;
  env?:NodeJS.ProcessEnv;
  /** Lines "@progress <done> <total> [note]" printed by a trainer. */
  progress?:(done:number,total:number,note:string)=>void;
}
/** Run a bundled Python script without blocking the event loop, so progress
 * keeps flowing to the administration panel and a cancel request is served. */
export function runPython(name:string,args:string[],options:PythonOptions={}):Promise<void> {
  const {signal,timeoutMs=4*3600_000}=options;
  return new Promise((resolve,reject)=>{
    if(signal?.aborted){reject(new TrainingCancelled());return;}
    const child=spawn(PYTHON,['-u',scriptPath(name),...args],{windowsHide:true,stdio:['ignore','pipe','pipe'],
      env:{...process.env,PYTHONIOENCODING:'utf-8',...options.env}});
    let cancelled=false,expired=false;
    const reason=reasonReader();
    const abort=()=>{cancelled=true;endChild(child);};
    signal?.addEventListener('abort',abort,{once:true});
    const stopTimer=wakefulTimeout(timeoutMs,()=>{expired=true;endChild(child);});
    createInterface({input:child.stdout!}).on('line',line=>{
      const match=/^@progress (\d+) (\d+)(?: (.*))?$/.exec(line);
      if(match)options.progress?.(Number(match[1]),Number(match[2]),match[3]??'');
      else console.log(line);
    });
    // Warnings and tracebacks go through the console as well, so they reach the training log.
    createInterface({input:child.stderr!}).on('line',line=>{console.error(line);reason.line(line);});
    child.once('error',error=>{
      stopTimer();signal?.removeEventListener('abort',abort);
      reject((error as NodeJS.ErrnoException).code==='ENOENT'?Error(TRAINING_REASONS.noPython):error);
    });
    child.once('close',code=>{
      stopTimer();signal?.removeEventListener('abort',abort);
      if(cancelled)reject(new TrainingCancelled());
      else if(expired)reject(Error(name+' exceeded its time limit'));
      else if(code!==0)reject(new (FINAL.includes(code??0)?TrainerRefused:Error)(reason.error(name,code)));
      else resolve();
    });
  });
}

/** Run a trainer, and start it again when it dies on its own (another program took the memory of
 * the card, the graphics driver was reset): it goes on from its checkpoint. What was in the way
 * needs time to go away, so each new attempt waits longer (`waits`, in minutes). A trainer that saved
 * a checkpoint since its last start has got on, and its attempts count from the beginning. A cancel,
 * a reason the trainer gave itself and a stage that ran out of its time are not tried again. */
export async function persistent(name:string,work:()=>Promise<void>,
  {signal,checkpoint,waits=[1,5,15]}:{signal?:AbortSignal;checkpoint?:string;waits?:readonly number[]}={}):Promise<void> {
  const saved=()=>checkpoint&&fs.statSync(checkpoint,{throwIfNoEntry:false})?.mtimeMs;
  for(let failed=0;;){
    const before=saved();
    try { await work(); return; }
    catch(error) {
      const message=error instanceof Error?error.message:String(error);
      if(saved()!==before)failed=0;
      if(error instanceof TrainingCancelled||error instanceof TrainerRefused||signal?.aborted||failed>=waits.length||message.includes('exceeded its time limit'))throw error;
      const minutes=waits[failed++];
      console.warn('The '+name+' stopped ('+message+'). It is started again from its checkpoint in '+minutes+' min, attempt '+(failed+1)+' of '+(waits.length+1)+'.');
      await pause(minutes*60_000,undefined,{signal}).catch(()=>{throw new TrainingCancelled();});
    }
  }
}

interface StageRecord { digest:string; seconds:number; finishedAt:string; gpu?:GpuUsage; note?:string }
interface RunState { version:1; stages:Record<string,StageRecord>;
  /** The stage that was begun and is not finished, and how far its work was at the last look. */
  open?:{name:string;digest:string;done?:number;total?:number} }
/** A journal of completed stages inside one workspace. A stage is reused when
 * its inputs digest is unchanged and every declared output still exists, so a
 * failure in a late stage no longer discards the earlier ones. */
export class StagedRun {
  private state:RunState={version:1,stages:{}};
  readonly reused:string[]=[];
  constructor(readonly dir:string,resume:boolean,private readonly signal?:AbortSignal) {
    fs.mkdirSync(dir,{recursive:true});
    if(resume){
      try {
        const saved=JSON.parse(fs.readFileSync(this.journal,'utf8'));
        if(saved?.version===1&&saved.stages&&typeof saved.stages==='object')this.state=saved;
      } catch { /* A missing or damaged journal only means a full run. */ }
    }
  }
  private get journal() { return path.join(this.dir,'run.json'); }
  file(name:string) { return path.join(this.dir,name); }
  record(name:string) { return this.state.stages[name]; }
  /** The digest a stage was finished or begun with. */
  begun(name:string) { return this.state.stages[name]?.digest??(this.state.open?.name===name?this.state.open.digest:undefined); }
  progress(done:number,total:number) {
    if(!this.state.open)return;
    Object.assign(this.state.open,{done,total});
    // Only shown to the owner: the next report writes it again.
    try { this.save(0); } catch { /* Somebody reads the file, or the disk is full. */ }
  }
  /** On Windows a file cannot be replaced while another program reads it, a virus scanner for example. That
   * takes moments and must not end a training. */
  private save(again=30) {
    try { writeFileAtomic(this.journal,Buffer.from(JSON.stringify(this.state,null,1))); }
    catch(error) {
      if(!again||!['EPERM','EACCES','EBUSY'].includes((error as NodeJS.ErrnoException).code??''))throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,100);
      this.save(again-1);
    }
  }

  /** `outputs` are file names inside the workspace. All of them have to be there after `work`. */
  async stage(name:string,digest:string,outputs:string[],work:()=>Promise<string|void>,gpu=false):Promise<boolean> {
    if(this.signal?.aborted)throw new TrainingCancelled();
    const previous=this.state.stages[name];
    if(outputs.length&&previous?.digest===digest&&outputs.every(file=>fs.existsSync(this.file(file)))){
      this.reused.push(name);
      console.log('Stage',name,'reused from',previous.finishedAt);
      return true;
    }
    // Later stages consume this one. Drop its record first, so an interrupted
    // rewrite of the outputs can never be mistaken for a finished stage.
    delete this.state.stages[name];
    if(this.state.open?.name!==name||this.state.open.digest!==digest)this.state.open={name,digest};
    this.save();
    for(const file of outputs)fs.rmSync(this.file(file),{force:true});
    const started=Date.now();
    const finish=gpu?sampleGpu():undefined;
    let note:string|void,usage:GpuUsage|undefined;
    try { note=await work(); }
    finally { usage=finish?.(); }
    this.state.stages[name]={digest,seconds:Math.round((Date.now()-started)/100)/10,finishedAt:new Date().toISOString(),
      ...(usage?{gpu:usage}:{}),...(note?{note}:{})};
    delete this.state.open;
    this.save();
    console.log('Stage',name,'finished in',this.state.stages[name].seconds,'s',usage?JSON.stringify(usage):'');
    return false;
  }
  summary() {
    return Object.fromEntries(Object.entries(this.state.stages).map(([name,{seconds,gpu,note}])=>[name,{seconds,gpu,note}]));
  }
  /** Remove bulky intermediates after a successful publish. The journal goes too. */
  clear(files:string[]) {
    for(const file of [...files,'run.json'])fs.rmSync(this.file(file),{force:true});
    try { fs.rmdirSync(this.dir); } catch { /* Keep a workspace that still holds other files. */ }
  }
}
