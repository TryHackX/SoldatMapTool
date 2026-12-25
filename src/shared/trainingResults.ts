export type LearningKind = 'maps'|'scenery';
export type TestScore = { total:number; correct:number };
export type MatchedScore = TestScore & { before:number; fixed:number; lost:number };
export type ClassScore = TestScore & { label:string; matched?:MatchedScore };
export type LearningScore = TestScore & {
  matched?:MatchedScore;
  classes:ClassScore[];
  confusions:{actual:string;predicted:string;count:number}[];
  shifts?:{from:string;to:string;fixed:boolean;count:number}[];
};
export interface TrainingResult {
  time:number;
  previousTime?:number;
  changes:number;
  used:number;
  transfers?:number;
  topics:{label:string;count:number}[];
  score:LearningScore;
  owner?:LearningScore;
  weak?:LearningScore;
}
export type TrainingHistory = Record<LearningKind,TrainingResult[]>;

/** What stands for the whole training: the test on the owner's own labels, and the fixed reviews only while there is none. */
export const headline=({owner,score}:Pick<TrainingResult,'owner'|'score'>):LearningScore=>owner?.total?owner:score;
/** More answers got worse than chance explains; a few always change in both directions. */
export const clearlyWorse=({fixed,lost}:MatchedScore):boolean=>lost-fixed>2*Math.sqrt(lost+fixed);
