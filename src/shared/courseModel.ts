import type { VisualReport } from './visualModel';
import { validSpatialModel, type SpatialModel } from './spatialModel';
import type { MissingRatings } from './trainingLabels';

/** What the training of the map recognition reports. The recognition itself is recognition.json. */
export interface CourseModel {
  spatial:SpatialModel;
  version: 1;
  device: 'cpu' | 'cuda';
  created: string;
}
export type GeneratorDevice = 'auto' | 'cpu' | 'cuda';
export interface AutomaticTraining {
  enabled:boolean;
  maps:number;
  scenery:number;
  quietMinutes:number;
  intervalMinutes:number;
}
export const DEFAULT_AUTOMATIC_TRAINING:AutomaticTraining={
  enabled:true, maps:20, scenery:8, quietMinutes:3, intervalMinutes:45,
};
export const TRAINING_BOUNDS={
  maps:[0,100000], scenery:[0,100000], quietMinutes:[1,1440], intervalMinutes:[1,10080],
} as const;
export function validAutomaticTraining(value:unknown):value is AutomaticTraining {
  const c=value as AutomaticTraining;
  if(!c||typeof c.enabled!=='boolean')return false;
  return Object.entries(TRAINING_BOUNDS).every(([key,[min,max]])=>{
    const n=c[key as keyof typeof TRAINING_BOUNDS];
    return Number.isSafeInteger(n) && n>=min && n<=max;
  });
}
export interface TrainingQueueItem {
  pending:number;
  /** The last test: on the owner's own labels (`own`), or on the fixed reviews while there is none on them */
  result?:Pick<import('./trainingResults').LearningScore,'total'|'correct'|'matched'>&{own:boolean};
  trainedAt?:number;
  failedAt?:number;
  /** One line from the trainer about why the unfinished attempt ended. */
  failure?:string;
  nextAt?:number;
  unavailable?:boolean;
}
export interface TrainingQueue {
  /** No training starts, by itself or by hand, until the owner has decided about these. */
  missing?:MissingRatings;
  maps:TrainingQueueItem;
  scenery:TrainingQueueItem;
  external?:boolean;
  automatic?:boolean;
}
export interface GeneratorConfig { device: GeneratorDevice; automatic?:AutomaticTraining;
  /** A finished Map AI is installed without asking, unless it tests clearly worse than the installed one. */
  installMapAi?:boolean }
export interface GeneratorStatus extends GeneratorConfig {
  queue?:TrainingQueue;
  visual?:VisualReport;
  trainingVisual?:boolean;
  /** Python with PyTorch was looked for and is not there, so no training starts by itself. */
  noPython?:boolean;
  /** The long training of the Map AI (autoencoder, map network, objects network) is running. */
  trainingMapAi?:boolean;
  /** One line about why the last Map AI training ended without a new model. */
  mapAiFailure?:string;
  /** The installed Map AI, and how many maps the owner rated or recategorised since it was trained. */
  mapAi?:import('./mapgen/api').MapAiModelInfo;
  /** A Map AI training whose first network came out worse and that waits for the owner's decision. No other one starts until then. */
  mapAiRefused?:import('./mapgen/api').MapAiRefused;
  /** A finished Map AI that waits to be compared with the installed one, and the one that could take its place again. */
  mapAiWaiting?:import('./mapgen/api').MapAiWaiting;
  mapAiOther?:import('./mapgen/api').MapAiOther;
  /** A Map AI training that was stopped or cut short. No other one starts until it goes on or is thrown away. */
  mapAiUnfinished?:import('./mapgen/api').MapAiUnfinished;
  /** Since when the running training stands still (scripts/pause-training.ps1). */
  paused?:string;
  mapAiPending?:number;
  /** Maps of the library in which the owner corrected a drawing of the Map AI a little. */
  mapAiCorrections?:number;
  /** Maps the owner excludes now that each installed model still learned from. */
  remembered?:{maps:number;scenery:number;mapAi:number};
  model: CourseModel | null;
  stage: 'idle' | 'scan' | 'measure' | 'train' | 'ready' | 'failed';
  done: number;
  total: number;
  /** Progress inside the neural stage that is running now. */
  step?:TrainingStep;
  /** The running job accepts a cancel request. Finished stages are kept for the next run. */
  cancellable?:boolean;
  /** The last job was stopped on request, not by an error. */
  cancelled?:boolean;
}
export const TRAINING_STEPS=['pictures','recognition','autoencoder','encode','flow','objects','lesson','drawings','install'] as const;
export interface TrainingStep { name:typeof TRAINING_STEPS[number]; done:number; total:number }
export function validTrainingStep(value:unknown):value is TrainingStep {
  const step=value as TrainingStep;
  return !!step&&TRAINING_STEPS.some(name=>name===step.name)&&Number.isFinite(step.done)&&Number.isFinite(step.total)&&
    step.done>=0&&step.total>0&&step.done<=step.total;
}

export function validateCourseModel(input: unknown): input is CourseModel {
  const model = input as CourseModel;
  return !!model && model.version === 1 && ['cuda','cpu'].includes(model.device) &&
    validSpatialModel(model.spatial) && typeof model.created === 'string' && Number.isFinite(Date.parse(model.created));
}
