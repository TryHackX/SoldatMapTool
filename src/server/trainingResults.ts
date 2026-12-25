import type { LearningKind, LearningScore, MatchedScore, TrainingResult } from '../shared/trainingResults';
import { SCENERY_LABELS } from '../shared/sceneryReview';
import { TRAINING_MODES } from '../shared/trainingLabels';

type Row={id:string; actual:string; predicted:string};
type Evaluation={version:string; rows:Row[];rowsWeak?:Row[];rowsOwner?:Row[]};
export interface TrainingMeasurements {evaluation:unknown; used:number;transfers?:number;topics:string[]}
export type Progress={evaluation:Evaluation;history:TrainingResult[]};

function labels(kind:LearningKind){
  return new Set<string>(kind==='maps'?TRAINING_MODES:SCENERY_LABELS);
}

// Reject inconsistent measurements rather than publishing a misleading improvement.
export function checkEvaluation(kind:LearningKind,value:unknown):Evaluation {
  const valid=labels(kind),data=value as Evaluation;
  if(!data||typeof data.version!=='string'||!new RegExp('^'+kind+'-[a-z0-9-]{1,48}$').test(data.version))
    throw Error('Invalid recognition test version');
  function rows(list:Row[]){
    if(!Array.isArray(list))throw Error('Missing recognition test');
    const seen=new Set<string>();
    return list.map(({id,actual,predicted})=>{
      if(typeof id!=='string'||!/^[a-f0-9]{64}$/.test(id)||seen.has(id)||!valid.has(actual)||!valid.has(predicted)||
        actual==='exclude'||predicted==='exclude')throw Error('Invalid or duplicate recognition test entry');
      seen.add(id);
      return {id,actual,predicted};
    });
  }
  return {version:data.version,rows:rows(data.rows),rowsWeak:rows(data.rowsWeak??[]),rowsOwner:rows(data.rowsOwner??[])};
}

export function measure(rows:Row[],previous:Row[]=[]):LearningScore{
  const prior=new Map(previous.map(row=>[row.id,row]));
  const classes=new Map<string,LearningScore['classes'][number]>();
  const mistakes=new Map<string,LearningScore['confusions'][number]>();
  const shifts=new Map<string,NonNullable<LearningScore['shifts']>[number]>();
  const result:LearningScore={correct:0,total:0,classes:[],confusions:[]};
  for(const {id,actual,predicted} of rows){
    if(!classes.has(actual))classes.set(actual,{label:actual,total:0,correct:0});
    const old=prior.get(id),hit=actual===predicted;
    if(old?.actual===actual&&(old.predicted===actual)!==hit){
      const key=old.predicted+'/'+predicted+'/'+hit;
      if(!shifts.has(key))shifts.set(key,{from:old.predicted,to:predicted,fixed:hit,count:0});
      shifts.get(key)!.count++;
    }
    if(!hit){
      const key=actual+'/'+predicted;
      if(!mistakes.has(key))mistakes.set(key,{actual,predicted,count:0});
      mistakes.get(key)!.count++;
    }
    for(const entry of [result,classes.get(actual)!]){
      entry.total++;
      if(hit)entry.correct++;
      // A file with a changed reference label cannot be a fair comparison.
      if(old?.actual!==actual)continue;
      const match:MatchedScore=entry.matched??={total:0,correct:0,before:0,fixed:0,lost:0};
      const was=old.predicted===actual;
      match.total++;
      if(was)match.before++;
      if(hit)match.correct++;
      if(was&&!hit)match.lost++;
      if(!was&&hit)match.fixed++;
    }
  }
  result.classes=[...classes.values()].sort((a,b)=>b.total-a.total||a.label.localeCompare(b.label));
  result.confusions=[...mistakes.values()].sort((a,b)=>b.count-a.count).slice(0,5);
  if(shifts.size)result.shifts=[...shifts.values()].sort((a,b)=>b.count-a.count);
  return result;
}

export function recordResult(kind:LearningKind,measurements:TrainingMeasurements,time:number,changes:number,
  previous?:Progress):Progress{
  const evaluation=checkEvaluation(kind,measurements.evaluation);
  const old=previous?.evaluation?.version===evaluation.version?previous.evaluation:undefined;
  const topics=new Map<string,number>(),valid=labels(kind);
  for(const label of measurements.topics)if(valid.has(label))topics.set(label,(topics.get(label)??0)+1);
  const result:TrainingResult={
    time,previousTime:old?previous?.history[0]?.time:undefined,changes,used:measurements.used,
    transfers:measurements.transfers,topics:[...topics].map(([label,count])=>({label,count})).sort((a,b)=>b.count-a.count),
    score:measure(evaluation.rows,old?.rows),
    owner:evaluation.rowsOwner?.length?measure(evaluation.rowsOwner,old?.rowsOwner):undefined,
    weak:evaluation.rowsWeak?.length?measure(evaluation.rowsWeak,old?.rowsWeak):undefined,
  };
  return {evaluation,history:[result,...(previous?.history??[])].slice(0,24)};
}
