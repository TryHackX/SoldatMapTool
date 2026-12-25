import type { CourseMode } from './courseGenerator';
import { RECOGNITION_MODES, type SuggestedMode } from './trainingLabels';
export interface SpatialModel {
  trainingMemory?:import('./visualModel').TrainingMemory;
  version:1; hardware:string; params:number; peakMiB:number; seconds:number;
  train:number; validation:number; error:number; baseline:number;
  scanned:number; used:number; excluded:number; unreadable:number; rated:number; classified:number;
  noPrefix?:Partial<Record<CourseMode|'other',number>>;
  classifier?:Partial<Record<SuggestedMode,[number,number]>>;
}

const integer=(n:number)=>Number.isSafeInteger(n)&&n>=0;
export function validSpatialModel(m:SpatialModel) {
  const known=(mode:string)=>['ctf','symmetric','trenchwars','other','climb'].includes(mode);
  return !!m && m.version===1 && typeof m.hardware==='string'&&m.hardware.length<200 &&
    [m.train,m.validation,m.used,m.scanned,m.excluded,m.unreadable,m.rated,m.classified,m.params,m.peakMiB,m.seconds].every(integer) &&
    m.train>=100&&m.validation>=8&&m.used===m.train+m.validation&&m.used+m.excluded+m.unreadable===m.scanned&&
    Number.isFinite(m.error)&&Number.isFinite(m.baseline)&&m.error>=0&&m.error<m.baseline&&
    (m.noPrefix===undefined||!!m.noPrefix&&typeof m.noPrefix==='object'&&!Array.isArray(m.noPrefix)&&
      Object.entries(m.noPrefix).every(([name,n])=>known(name)&&integer(n)&&n<=m.used))&&
    (m.classifier===undefined||!!m.classifier&&typeof m.classifier==='object'&&!Array.isArray(m.classifier)&&
      Object.entries(m.classifier).every(([name,v])=>RECOGNITION_MODES.some(mode=>mode===name)&&Array.isArray(v)&&v.length===2&&
        v.every(integer)&&v[0]<=v[1]&&v[1]<=m.validation));
}
