/** Whether a new Map AI is worse than the installed one. The trainers score both networks on the same
 * maps, which neither has learned from; a number stored with a model was measured on other maps. */
import { MAP_AI_LESSON_BETTER, type MapAiCompared, type MapAiComparison, type MapAiMode, type MapAiModelInfo, type MapAiPart } from '../../../src/shared/mapgen/api';

interface Beside<T> { maps:number; installed:T; now:T }
export type EncoderReport={compared?:Beside<{edge:number;colour:number}>|null};
export type NetworkReport={continued?:boolean;compared?:Beside<{loss:number;perMode:Record<string,{loss:number;maps:number}>}>|null};
export interface Judgement { compared:MapAiCompared; worse:MapAiPart[] }

/** A new autoencoder is judged on held-out maps that the installed one did not learn from. With fewer
 * of them than this the two scores say little, and it is not refused. */
export const ENOUGH_MAPS=100;
export function judgeAutoencoder({compared:both}:EncoderReport):Judgement {
  if(!both)return {compared:{},worse:[]};
  const {maps,installed,now}=both,worse:MapAiPart[]=[];
  if(maps>=ENOUGH_MAPS){
    if(now.edge<installed.edge-.01)worse.push('outlines');
    if(now.colour>installed.colour*1.15)worse.push('colours');
  }
  return {compared:{outlines:{maps,installed:installed.edge,now:now.edge},colours:{maps,installed:installed.colour,now:now.colour}},worse};
}

function besides(report:NetworkReport):MapAiComparison|undefined {
  const both=report.compared;
  if(!both)return;
  const modes=Object.fromEntries(Object.entries(both.now.perMode).filter(([mode])=>both.installed.perMode[mode])
    .map(([mode,{loss,maps}])=>[mode,{maps,installed:both.installed.perMode[mode].loss,now:loss}]));
  return {maps:both.maps,installed:both.installed.loss,now:both.now.loss,modes};
}
/** The two networks that read the latents. One that trained on keeps what it started from unless it
 * finds something better, so only one that started from scratch can be worse. */
export function judgeNetworks(flow:NetworkReport,objects:NetworkReport):Judgement {
  const terrain=besides(flow),scenery=besides(objects),worse:MapAiPart[]=[];
  if(terrain&&!flow.continued&&terrain.now>terrain.installed*1.05)worse.push('terrain');
  if(scenery&&!objects.continued&&scenery.now>scenery.installed*1.03)worse.push('scenery');
  return {compared:{...(terrain?{terrain}:{}),...(scenery?{scenery}:{})},worse};
}

/** Extra lessons in one mode as train_flow.py judged them on the held-out maps of that mode, beside the shared
 * network and the lessons it had there before. */
export interface LessonReport { mode:MapAiMode; maps:number; now:number; shared:number; earlier?:number }
export const keepsLesson=({now,shared,earlier}:LessonReport)=>now<=MAP_AI_LESSON_BETTER*shared&&(earlier===undefined||now<earlier);

type Tested=Record<string,{loss:number;maps:number}>;
/** The held-out scores of both long networks for every mode. The map network is tested on the most maps. */
export function testedModes(flow:{perMode?:Tested},objects:{perMode?:Tested}):MapAiModelInfo['tested'] {
  return Object.fromEntries(Object.entries(flow.perMode??{}).map(([mode,{loss,maps}])=>[mode,{maps,terrain:loss,scenery:objects.perMode?.[mode]?.loss}]));
}

/** Lines for the log: every part as installed → new, and the modes behind it. */
export function comparisonLines(compared:MapAiCompared):string[] {
  const pair=(row:{installed:number;now:number;maps:number})=>row.installed.toFixed(4)+' → '+row.now.toFixed(4)+' ('+row.maps+')';
  return Object.entries(compared).map(([part,row])=>'Installed → new, '+part+': '+pair(row)+
    Object.entries(row.modes??{}).map(([mode,of])=>', '+mode+' '+pair(of)).join(''));
}
