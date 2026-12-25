import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AutomaticTraining, TrainingQueue, TrainingQueueItem } from '../shared/courseModel';
import { headline } from '../shared/trainingResults';
import { logOnce } from './apiErrors';
import { writeFileAtomic } from './safeFileWriter';
import { mapTrainingKeys, missingRatings } from './trainingStore';
import {
  changedTrainingKeys, readTrainingCheckpoint, readTrainingFailure, trainingLocked, type TrainingKeys, type TrainingKind,
} from './trainingCheckpoint';

type Observation = { digest?:string; changedAt?:number; attemptedAt?:number };
const minute=60_000;
// Ties are settled by the older deadline and then by map changes. Starting
// either kind moves only that kind's deadline, so neither starves the other.
export function nextTraining(queue:TrainingQueue,now=Date.now()):TrainingKind|undefined {
  if(queue.external||queue.missing)return;
  const maps=queue.maps.nextAt??Infinity;
  const scenery=queue.scenery.nextAt??Infinity;
  if(Math.min(maps,scenery)<=now)return maps<=scenery?'maps':'scenery';
}

/** The inputs and the checkpoints are authoritative. This tiny journal only
 * remembers the cooldown and when each set of edits last changed. */
export class TrainingSchedule {
  constructor(private readonly dir:string, private readonly sceneryKeys:(dir:string)=>TrainingKeys) {}

  private file(kind:TrainingKind) { return join(this.dir,'schedule-'+kind+'.json'); }

  private read(kind:TrainingKind):Observation {
    const file=this.file(kind);
    if(!existsSync(file))return {};
    const data=JSON.parse(readFileSync(file,'utf8'));
    if(!data || typeof data!=='object' || Array.isArray(data) ||
        [data.changedAt,data.attemptedAt].some(n=>n!==undefined&&(!Number.isSafeInteger(n)||n<=0))) {
      throw Error('Invalid training schedule');
    }
    return data;
  }

  private save(kind:TrainingKind,state:Observation) {
    mkdirSync(this.dir,{recursive:true});
    writeFileAtomic(this.file(kind),Buffer.from(JSON.stringify(state)));
  }

  // Write before forking. If the server exits before receiving a result,
  // the next instance retries after the cooldown unless a CLI checkpoint won.
  attempted(kind:TrainingKind,now=Date.now()) {
    let state:Observation;
    try { state=this.read(kind); }
    catch { state={}; } // A manual retry can repair a damaged timer file.
    this.save(kind,{...state,attemptedAt:now});
  }

  private inspect(kind:TrainingKind,cfg:AutomaticTraining,busy:boolean,now:number):TrainingQueueItem {
    try {
      const current=kind==='maps'?mapTrainingKeys(this.dir):this.sceneryKeys(this.dir);
      const previous=readTrainingCheckpoint(this.dir,kind);
      // A store that is gone while its checkpoint remembers labels was lost or not restored. That
      // is not the owner clearing every label, and nothing may train as if no map were excluded.
      if(!Object.keys(current).length && Object.keys(previous.keys).length &&
          !existsSync(join(this.dir,kind==='maps'?'training-labels.sqlite':'scenery-labels.sqlite')))
        throw Error('The file with the labels is gone');
      const state=this.read(kind);
      const pending=changedTrainingKeys(current,previous.keys,kind);
      const digest=pending?createHash('sha256').update(JSON.stringify(current,Object.keys(current).sort())).digest('hex'):'';
      if((state.digest??'')!==digest){
        state.digest=digest;
        state.changedAt=now;
        this.save(kind,state);
      }
      const trainedAt=previous.trainedAt||undefined;
      const unconfirmed=(state.attemptedAt??0)>previous.trainedAt?state.attemptedAt:undefined;
      const failedAt=busy?undefined:unconfirmed;
      const failure=failedAt?readTrainingFailure(this.dir,kind,previous.trainedAt)?.message:undefined;
      // Where no training has ever succeeded, something is missing that time does not bring, such as Python: the
      // owner starts the next one himself. A cancel or the end of the program leaves no failure behind.
      const nextAt=!(failure&&!trainedAt) && cfg.enabled && cfg[kind]>0 && pending>=cfg[kind] ? Math.max(
        (state.changedAt??now)+cfg.quietMinutes*minute,
        trainedAt?trainedAt+cfg.intervalMinutes*minute:0,
        unconfirmed?unconfirmed+Math.max(30,cfg.intervalMinutes)*minute:0,
      ):undefined;
      const last=previous.progress?.history[0],score=last&&headline(last);
      const result=score?.total?{total:score.total,correct:score.correct,matched:score.matched,own:score===last?.owner}:undefined;
      return {pending,trainedAt,nextAt,failedAt,...(failure?{failure}:{}),...(result?{result}:{})};
    } catch (error) {
      // A broken or busy label store must never be treated as mass deletion.
      logOnce('Automatic training waits ('+kind+')',error);
      return {pending:0,unavailable:true};
    }
  }

  // Manual Map AI runs own the same lock but have no automatic queue entry.
  private look(cfg:AutomaticTraining,running?:TrainingKind|'mapai',now=Date.now()) {
    const external=!running&&trainingLocked(this.dir);
    const missing=this.missing();
    // The scenery trainer reads the exclusions of maps too, so nothing is due while they are missing.
    const due=missing?{...cfg,enabled:false}:cfg;
    return {external,missing,item:(kind:TrainingKind)=>this.inspect(kind,due,external||running===kind,now)};
  }

  inspectQueue(cfg:AutomaticTraining,running?:TrainingKind|'mapai',now?:number):TrainingQueue {
    const {external,missing,item}=this.look(cfg,running,now);
    return {external,...(missing?{missing}:{}),maps:item('maps'),scenery:item('scenery')};
  }

  /** One queue alone. The window with the ratings asks after every star. */
  inspectKind(kind:TrainingKind,cfg:AutomaticTraining,running?:TrainingKind|'mapai'):TrainingQueueItem&{missing:boolean} {
    const {missing,item}=this.look(cfg,running);
    return {...item(kind),missing:!!missing};
  }

  /** Ratings that are gone since the last training. A store that cannot be read at all is reported by `inspect`. */
  missing() {
    try { return missingRatings(this.dir); } catch { return undefined; }
  }
}
