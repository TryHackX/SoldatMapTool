import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fork, type ChildProcess } from 'node:child_process';
import {
  DEFAULT_AUTOMATIC_TRAINING, validAutomaticTraining, validateCourseModel, validTrainingStep,
  type GeneratorConfig, type GeneratorStatus, type TrainingStep,
} from '../shared/courseModel';
import { inEnglish, type TextKey } from '../shared/i18n';
import { logOnce } from './apiErrors';
import { nextTraining, TrainingSchedule } from './trainingSchedule';
import { sceneryTrainingKeys } from './sceneryLabels';
import {
  acquireTrainingLock, changedTrainingKeys, clearTrainingFailure, excludedFiles, readTrainingCheckpoint, readTrainingFailure,
  saveTrainingFailure, takeBackLock, trainingLocked, type TrainingKeys, type TrainingKind,
} from './trainingCheckpoint';
import { mapTrainingKeys } from './trainingStore';
import { recogniser } from './trainingSuggestions';
import { fileOfKey } from './climbCollections';
import { endChild, TSX_ARGS } from './platform';
import type { PythonCheck } from './pythonCheck';
import { writeFileAtomic } from './safeFileWriter';
import { readVisual } from './visualService';
import { readMapAiModel, releaseMapAiWorkers } from './mapAi';
import { discardRun, readOther, readRefused, readUnfinished, readWaiting, runBytes } from './mapAiRun';
import { changeLesson, declineWaiting, learnedKeys, manifestOf } from '../../scripts/ai/mapgen/publish';
import type { MapAiJob, MapAiLessonOf } from '../shared/mapgen/api';

/** Written when a Map AI training starts and taken back when it ends, however it ends: it is still there only when nothing could end it. */
export const CUT_SHORT=inEnglish('the_program_was_closed_or_restarted');

function validConfig(value: unknown): value is GeneratorConfig {
  const cfg = value as GeneratorConfig;
  return !!cfg && ['auto','cpu','cuda'].includes(cfg.device) &&
    (cfg.automatic===undefined||validAutomaticTraining(cfg.automatic))&&(cfg.installMapAi===undefined||typeof cfg.installMapAi==='boolean');
}

// Training jobs and the admin panel must use the same validated settings.
function readGeneratorConfig(dir:string):GeneratorConfig|undefined {
  try {
    const cfg=JSON.parse(fs.readFileSync(path.join(dir,'settings.json'),'utf8'));
    if(validConfig(cfg))return cfg;
  } catch { /* Missing or damaged settings. */ }
}

export function publishModel(dir: string, model:unknown) {
  if (!validateCourseModel(model)) throw Error('Invalid trained model');
  const encoded=Buffer.from(JSON.stringify(model));
  if(encoded.length>32*1024*1024)throw Error('Model exceeds 32 MiB');
  const file = path.join(dir,'model.json');
  if (fs.existsSync(file)) {
    const bytes = fs.readFileSync(file);
    let previous:unknown;
    try { previous = JSON.parse(bytes.toString()); } catch { /* Allow recovery by retraining. */ }
    if (validateCourseModel(previous)) {
      writeFileAtomic(path.join(dir,'previous.json'),bytes);
    }
  }
  writeFileAtomic(file,encoded);
}

function alive(pid:number) {
  try { process.kill(pid,0); return true; }
  catch(error) { return (error as NodeJS.ErrnoException).code==='EPERM'; }
}

/** A file that is not there yet is no failure. */
function logUnread(where:string,error:unknown) {
  if((error as NodeJS.ErrnoException).code!=='ENOENT')logOnce(where,error);
}

export class GeneratorService {
  private stage: GeneratorStatus['stage'] = 'idle';
  private done = 0;
  private total = 0;
  private running = false;
  private automatic = false;
  private readonly schedule:TrainingSchedule;
  private trainingVisual = false;
  private trainingMapAi = false;
  private cached: { stamp: number; model: GeneratorStatus['model'] } | undefined;
  private job:ChildProcess|undefined;
  private step:TrainingStep|undefined;
  /** Files the installed Map AI learned from (mapgen/lineage.json), read again after a training. */
  private learned:{stamp:number;files:Set<string>}|undefined;
  private cancelRequested = false;
  private cancelled = false;

  constructor(private readonly dir: string, sceneryKeys:(dir:string)=>TrainingKeys=sceneryTrainingKeys, private readonly launch=fork,
    private readonly python?:Pick<PythonCheck,'missing'|'allowsTraining'>,
    /** How many corrected drawings a lesson could be made of; nothing while the map list loads. */
    private readonly corrected?:()=>number|undefined) {
    this.schedule=new TrainingSchedule(dir,sceneryKeys);
  }

  private readConfig(): Required<GeneratorConfig> {
    const cfg=readGeneratorConfig(this.dir);
    if(cfg)return {device:cfg.device,automatic:cfg.automatic??DEFAULT_AUTOMATIC_TRAINING,installMapAi:!!cfg.installMapAi};
    // Fail closed on damaged settings. Do not silently override an opt-out.
    return {device:'auto',automatic:{...DEFAULT_AUTOMATIC_TRAINING,enabled:!fs.existsSync(path.join(this.dir,'settings.json'))},installMapAi:false};
  }

  private model() {
    try {
      const file = path.join(this.dir,'model.json');
      const stat = fs.statSync(file);
      if (stat.size > 32 * 1024 * 1024) return null;
      if (this.cached?.stamp === stat.mtimeMs) return this.cached.model;
      const model = JSON.parse(fs.readFileSync(file,'utf8'));
      if (!validateCourseModel(model)) return null;
      // The file of a training before 2.26 also holds networks that nothing uses.
      const {version,device,created,spatial}=model;
      this.cached = {stamp:stat.mtimeMs,model:{version,device,created,spatial}};
      return this.cached.model;
    } catch(error) { logUnread('The report of the installed models cannot be read',error); return null; }
  }

  /** Maps whose rating or category changed since the installed Map AI saw the labels. */
  private mapAiPending() {
    try {
      const seen=JSON.parse(fs.readFileSync(path.join(this.dir,'trained-mapai.json'),'utf8'));
      if(seen?.keys&&typeof seen.keys==='object')return changedTrainingKeys(mapTrainingKeys(this.dir),seen.keys,'maps');
    } catch(error) { logUnread('The changes since the last Map AI training cannot be counted',error); }
  }

  private correctedDrawings() {
    try { return this.corrected?.(); }
    catch(error) { logUnread('The corrected drawings cannot be counted',error); }
  }

  private refusedMapAi():GeneratorStatus['mapAiRefused'] {
    const refused=readRefused(path.join(this.dir,'mapgen'));
    if(refused)return {at:refused.at,worse:refused.worse,compared:refused.compared};
  }

  private unfinishedMapAi():GeneratorStatus['mapAiUnfinished'] {
    const models=path.join(this.dir,'mapgen'),found=readUnfinished(models);
    if(!found)return;
    const {at,run,lesson,step,labelKeys}=found;
    let changed:number|undefined;
    try { changed=changedTrainingKeys(mapTrainingKeys(this.dir),labelKeys,'maps'); }
    catch { /* The ratings are missing or busy, which the panel says elsewhere. */ }
    return {at,run,...(lesson?{lesson}:{}),step,changed,bytes:runBytes(models)};
  }

  /** The note of the pause script counts only for a training that is there: a power cut leaves it behind, and
   * its process numbers soon belong to other programs. */
  private paused(external:boolean|undefined):string|undefined {
    if(!this.running&&!external)return;
    try {
      const {pausedAt,jobs}=JSON.parse(fs.readFileSync(path.join(this.dir,'training-paused.json'),'utf8')) as {pausedAt:number;jobs:{pid:number}[]};
      const at=pausedAt/10_000-11_644_473_600_000; // Windows counts tenths of microseconds since 1601.
      const there=this.running?jobs.some(job=>job.pid===this.job?.pid):at>Date.now()-os.uptime()*1000&&jobs.some(job=>alive(job.pid));
      return there?new Date(at).toISOString():undefined;
    } catch { /* Nothing is paused. */ }
  }

  private learnedByMapAi() {
    const file=path.join(this.dir,'mapgen','lineage.json'),stamp=fs.statSync(file,{throwIfNoEntry:false})?.mtimeMs;
    if(stamp===undefined)return new Set<string>();
    if(this.learned?.stamp!==stamp){
      this.learned={stamp,files:learnedKeys(JSON.parse(fs.readFileSync(file,'utf8')))};
    }
    return this.learned.files;
  }

  private remembered():GeneratorStatus['remembered'] {
    try {
      const excluded=excludedFiles(mapTrainingKeys(this.dir));
      const recognise=recogniser(this.dir),leftOut=new Set(readTrainingCheckpoint(this.dir,'scenery').excluded),learned=this.learnedByMapAi();
      const count=(known:(file:string)=>boolean)=>excluded.filter(known).length;
      return {maps:count(file=>!!recognise(fileOfKey(file))),scenery:count(file=>!leftOut.has(file)),mapAi:count(file=>learned.has(file))};
    } catch(error) { logUnread('The excluded maps the models still remember cannot be counted',error); }
  }

  private active() {
    return this.running?(this.trainingMapAi?'mapai':this.trainingVisual?'scenery':'maps'):undefined;
  }

  /** The line below the ratings or the pictures: how many edits wait for the next training of that kind. */
  activity(kind:TrainingKind) {
    const {automatic}=this.readConfig(),active=this.active();
    return {...this.schedule.inspectKind(kind,automatic,active),goal:automatic.enabled?automatic[kind]:0,running:active===kind,
      created:kind==='scenery'?readVisual(this.dir)?.report.created:this.model()?.created};
  }

  status(includeQueue=false): GeneratorStatus {
    const cfg=this.readConfig(),models=path.join(this.dir,'mapgen');
    const mapAi=readMapAiModel(models);
    const queue=includeQueue?{...this.schedule.inspectQueue(cfg.automatic,this.active()),automatic:this.running&&this.automatic}:undefined;
    const busy=this.running&&this.trainingMapAi||queue?.external;
    return {...cfg,queue,model:this.model(),stage:this.stage,done:this.done,total:this.total,
      step:this.running?this.step:undefined,cancellable:this.cancellable(),cancelled:this.cancelled,
      noPython:this.python?.missing||undefined,trainingMapAi:this.trainingMapAi,paused:this.paused(queue?.external),
      mapAi,mapAiPending:queue&&!queue.missing&&mapAi?this.mapAiPending():undefined,
      mapAiCorrections:queue&&!queue.missing&&mapAi?this.correctedDrawings():undefined,
      remembered:queue&&!queue.missing?this.remembered():undefined,
      mapAiRefused:busy?undefined:this.refusedMapAi(),
      mapAiUnfinished:busy||!queue?undefined:this.unfinishedMapAi(),
      mapAiWaiting:busy||!queue?undefined:readWaiting(models),
      mapAiOther:busy||!queue?undefined:readOther(models),
      mapAiFailure:busy?undefined:readTrainingFailure(this.dir,'mapai',Date.parse(mapAi?.created??'')||0)?.message,
      visual:readVisual(this.dir)?.report,trainingVisual:this.trainingVisual};
  }

  configure(value: unknown) {
    if (!validConfig(value)) return false;
    fs.mkdirSync(this.dir,{recursive:true});
    const {device,automatic,installMapAi}={...this.readConfig(),...value};
    writeFileAtomic(path.join(this.dir,'settings.json'), Buffer.from(JSON.stringify({device,automatic,installMapAi})));
    return true;
  }

  checkSchedule() {
    if(this.running||!fs.existsSync(this.dir))return false;
    const {automatic}=this.readConfig();
    if(!automatic.enabled)return false;
    const kind=nextTraining(this.schedule.inspectQueue(automatic));
    if(!kind||this.python?.allowsTraining()===false)return false;
    return this.start(kind==='scenery',true);
  }

  watch() {
    const timer=setInterval(()=>{
      try { this.checkSchedule(); }
      catch(error) { console.error('[generator] Automatic training unavailable',error); }
    },20_000);
    timer.unref();
    return ()=>clearInterval(timer);
  }

  /** All three drivers share the same cancellation channel. */
  private cancellable() {
    // A frozen trainer cannot answer, and what it has started would stay behind. An installation is over in seconds.
    return this.running&&!!this.job&&!this.cancelRequested&&this.step?.name!=='install'&&!this.paused(false);
  }

  /** The training that ends when the server does, for the question before a restart. */
  atWork():string|undefined {
    if(!this.running)return;
    const text:TextKey=this.trainingMapAi?'the_training_of_the_map_ai_percent':
      this.trainingVisual?'the_training_of_the_pictures_percent':'the_training_of_the_map_recognition';
    return inEnglish(text,{percent:this.step?Math.round(100*this.step.done/this.step.total):0});
  }

  /** Trainings whose last run ended without a result, for the page with the troubles */
  failures():Array<{which:'maps'|'scenery'|'mapai';at:number;reason:string}> {
    return (['maps','scenery','mapai'] as const).flatMap(which=>{
      if(this.active()===which)return [];
      const failure=readTrainingFailure(this.dir,which);
      // The note a Map AI training from a terminal leaves at its start is no failure while it runs.
      if(!failure||failure.message===CUT_SHORT&&trainingLocked(this.dir))return [];
      let trainedAt=0;
      try { trainedAt=which==='mapai'?Date.parse(readMapAiModel(path.join(this.dir,'mapgen'))?.created??''):readTrainingCheckpoint(this.dir,which).trainedAt; }
      catch { /* The report of the last training cannot be read: the failure counts. */ }
      return trainedAt>failure.at?[]:[{which,at:failure.at,reason:failure.message}];
    });
  }

  /** Ask the active trainer to stop. Completed stages stay in its workspace and
   * the next run reuses them when the library and the labels are unchanged. */
  cancel() {
    const job=this.job;
    if(!job||!this.cancellable())return false;
    this.cancelRequested=true;
    try {
      if(!job.send?.({cancel:true}))endChild(job);
    } catch { endChild(job); }
    // A driver that cannot answer, for example during a long synchronous scan,
    // must not keep the GPU and the training mutex.
    const timer=setTimeout(()=>{ if(this.job===job)endChild(job); },20_000);
    timer.unref();
    return true;
  }

  /** A change of the installed model that takes a moment, as nobody else works with it. */
  private changeModels(possible:(models:string)=>unknown,work:(models:string)=>void) {
    const models=path.join(this.dir,'mapgen');
    if(this.running||!possible(models)||trainingLocked(this.dir))return false;
    const lock=acquireTrainingLock(this.dir);
    try { work(models); }
    finally { lock.close(); }
    return true;
  }

  /** Throw away a training of the Map AI that was not finished or whose first network came out worse, with all its files. */
  discardMapAi() {
    const done=this.changeModels(models=>readRefused(models)||readUnfinished(models),discardRun);
    if(done)clearTrainingFailure(this.dir,'mapai');
    return done;
  }

  /** The owner keeps the installed Map AI. The finished one stays beside it. */
  declineMapAi() { return this.changeModels(readWaiting,declineWaiting); }

  /** The Map AI draws without these extra lessons again. */
  dropLesson(mode:MapAiLessonOf) {
    return this.changeModels(models=>manifestOf(models)?.lessons?.[mode],models=>{
      releaseMapAiWorkers();
      changeLesson(models,mode);
    });
  }

  /** What becomes of the Map AI: how a new one starts, or the answer about one that waits. While a training waits to
   * go on, nothing else starts. While a finished model waits, another training needs the owner's word (`beside`). */
  private mapAiAllows(job:MapAiJob,mode:MapAiLessonOf|undefined,beside:boolean) {
    const models=path.join(this.dir,'mapgen'),answer=readRefused(models)?'accept':readUnfinished(models)?'resume':undefined;
    if(answer||job==='accept'||job==='resume')return job===answer;
    const waits=!!readWaiting(models);
    if(job==='install')return waits;
    if(job==='swap')return !waits&&!!readOther(models);
    if(job==='lesson')return !waits&&!!mode&&!!manifestOf(models);
    return !waits||beside;
  }

  start(visual=false,automatic=false,mapAi=false,mapAiJob:MapAiJob='full',{mode,beside=false}:{mode?:MapAiLessonOf;beside?:boolean}={}) {
    if (this.running||trainingLocked(this.dir)||this.schedule.missing()) return false;
    if (mapAi&&!this.mapAiAllows(mapAiJob,mode,beside)) return false;
    const models=path.join(this.dir,'mapgen');
    const kind=visual?'scenery':'maps';
    const started=Date.now();
    const scheduled=!mapAi;
    if(scheduled)this.schedule.attempted(kind,started);
    this.automatic=automatic;
    this.trainingVisual=visual;
    // The trainer needs the graphics card to itself: a Map AI worker gives up its share, and a drawing of the gallery its lock.
    takeBackLock(this.dir);
    releaseMapAiWorkers();
    const target=mapAi?'../../scripts/ai/train-mapgen.ts':
      visual?'../../scripts/ai/train-visual.ts':'../../scripts/ai/train-generator.ts';
    const options=!mapAi?[]:[...(mapAiJob==='full'?[]:mapAiJob==='lesson'?['--focus',mode!]:['--'+mapAiJob]),...(beside?['--beside']:[])];
    const job = this.launch(new URL(target,import.meta.url), [this.readConfig().device,...options], {
      cwd:path.resolve(this.dir,'../..'),
      execArgv:TSX_ARGS, windowsHide:true, stdio:['ignore','inherit','pipe','ipc'],
      env:{...process.env,SMS_TRAINING_AUTOMATIC:automatic?'1':''},
    });
    let tail='';
    job.stderr?.on('data',chunk => {
      const text=chunk.toString();
      console.error('[generator]',text.trimEnd());
      tail=(tail+text).slice(-4000);
    });
    if(mapAi)saveTrainingFailure(this.dir,'mapai',CUT_SHORT,started-1);
    this.running = true;
    this.trainingMapAi=mapAi;
    this.job = job;
    // Trading places takes some seconds and reads no maps.
    const installs=mapAi&&(mapAiJob==='install'||mapAiJob==='swap');
    this.step = installs?{name:'install',done:0,total:1}:undefined;
    this.cancelRequested = this.cancelled = false;
    this.done = this.total = 0;
    this.stage = installs?'train':'scan';
    job.on('message', (message: Pick<GeneratorStatus,'stage'|'done'|'total'|'step'>) => {
      if (message.stage === 'ready') return;
      this.stage = message.stage;
      this.done = message.done;
      this.total = message.total;
      this.step = validTrainingStep(message.step) ? message.step : undefined;
    });
    job.on('error', error => console.error('[generator]',error));
    job.on('close',code => {
      this.cached = undefined;
      // An old, valid model on disk alone is not proof this attempt completed.
      this.stage='failed';
      try {
        // A Map AI has come to its end when nothing of its training waits to go on: it is installed or lies beside
        // the installed one, or the extra lessons are judged.
        const complete=mapAi?!!readMapAiModel(models)&&!readRefused(models)&&!readUnfinished(models):
          readTrainingCheckpoint(this.dir,kind).trainedAt>=started && (visual?readVisual(this.dir):this.model());
        if(code===0&&complete)this.stage='ready';
      } catch(error) { console.error('[generator] Cannot verify training checkpoint',error); }
      // A Map AI that came out worse is a finished training: the panel asks what to do with it.
      if(this.stage==='failed'&&mapAi&&Date.parse(this.refusedMapAi()?.at??'')>=started)this.stage='idle';
      if(this.stage==='failed') {
        if(scheduled){
          try { this.schedule.attempted(kind); }
          catch(error) { console.error('[generator] Cannot record failed training',error); }
        }
        // A trainer that crashed before writing its own note still leaves a reason for the panel.
        const note=mapAi?'mapai':kind;
        if(!this.cancelRequested&&!readTrainingFailure(this.dir,note,started-1)){
          const lines=tail.split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
          const reason=lines.findLast(line=>/^[A-Za-z]*Error\b/.test(line))?.replace(/^Error: /,'')??lines.at(-1)??
            inEnglish('the_trainer_stopped_with_exit_code_code',{code:String(code)});
          saveTrainingFailure(this.dir,note,reason);
        }
      }
      // A requested stop is not an error. The cooldown above still applies,
      // so automatic training does not restart the job immediately.
      if(this.stage==='failed'&&this.cancelRequested){this.stage='idle';this.cancelled=true;}
      if(mapAi&&readTrainingFailure(this.dir,'mapai')?.message===CUT_SHORT)clearTrainingFailure(this.dir,'mapai');
      this.job = undefined;
      this.step = undefined;
      this.cancelRequested = false;
      this.running = false;
      this.trainingMapAi = false;
    });
    return true;
  }
}
