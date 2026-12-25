/** The New map dialog's side of the Map AI: what the controls send, what the answer means, and the
 * requests themselves. The logic is kept out of the components so it can be tested without a DOM. */
import {
  MAP_AI_FEW_MAPS, MAP_AI_MIN_MAPS, MAP_AI_MODES, MAP_AI_NEAR_COPY, MAP_AI_TASTE_MIN, mapAiSizeFits,
  type MapAiAssembled, type MapAiChecked, type MapAiDetail, type MapAiDrawings, type MapAiLayoutDetail, type MapAiMode, type MapAiModelInfo, type MapAiProgress,
  type MapAiDrawing, type MapAiRequest, type MapAiResult, type MapAiScenery, type MapAiSourceFacts, type MapAiStatus,
} from '@shared/mapgen/api';
import type { AssembleReport } from '@shared/mapgen/assemble';
import { drawingChecked, type CheckedDrawing, type DrawingCheck } from '@shared/mapgen/drawingCheck';
import { parsePmsFull, serializePms, type PmsMapData } from '@shared/pmsParser';
import { locale, t, tp } from '../i18n';
import { base64ToUint8, uint8ToBase64 } from '../utils/binary';
import { jobRequest, postJob } from '../utils/jobRequest';
import { missingFlag, teamName } from './reachHints';

export { MAP_AI_TASTE_MIN };
export const MAP_AI_MAX_SEED=0x7fffffff;
export const MAP_AI_CUSTOM_RANGE=[256,16000] as const;

export interface MapAiModeChoice { mode:MapAiMode; maps:number; liked:number; few:boolean }

/** Modes the installed model can draw, in training-category order. 'other' is no game mode. */
export function mapAiModeChoices(model?:MapAiModelInfo|null):MapAiModeChoice[] {
  return MAP_AI_MODES.flatMap(mode=>{
    const entry=model?.modes?.[mode];
    if(mode==='other'||!entry||!(entry.maps>=MAP_AI_MIN_MAPS))return [];
    return [{mode,maps:entry.maps,liked:Math.max(0,entry.liked||0),few:entry.maps<MAP_AI_FEW_MAPS}];
  });
}
export function defaultMapAiMode(choices:readonly MapAiModeChoice[]):MapAiMode|undefined {
  if(choices.some(c=>c.mode==='ctf'))return 'ctf';
  return choices.reduce<MapAiModeChoice|undefined>((best,c)=>!best||c.maps>best.maps?c:best,undefined)?.mode;
}

export type MapAiSizeChoice='auto'|'small'|'medium'|'large'|'custom';
/** What the layout is based on: a highly rated map of the mode, a map that was chosen, or nothing. */
export type MapAiBasis='rated'|'map'|'free';
/** The chosen map: one of the library, or a drawing the server still has. */
export interface MapAiChosen { mapId?:string; drawing?:string; name:string;
  /** For its small picture. */
  crc32?:number; hasThumbnail?:boolean;
  /** The mode it counts for, once that is known. */
  mode?:MapAiMode }
export interface MapAiControls {
  mode:MapAiMode;
  size:MapAiSizeChoice;
  /** Playable area for a custom size, in world units. */
  width:number; height:number;
  symmetric:'auto'|'yes'|'no';
  basis:MapAiBasis;
  /** Without one the map selected in the library is taken. */
  source?:MapAiChosen;
  /** What is taken from the chosen map: its broad layout only, or all of it with changes. */
  use:'plan'|'near';
  /** With its plan also its colours and its style. */
  style:boolean;
  /** How closely the plan of a map is followed, and how much of a chosen one may change, in percent. */
  layout:MapAiLayoutDetail; strength:number;
  scenery:MapAiScenery;
  detail:MapAiDetail;
  liked:boolean;
  guidance:number;
  seed:number;
  count:1|2|4;
}
export const DEFAULT_MAP_AI_CONTROLS:Omit<MapAiControls,'seed'>={
  mode:'ctf',size:'auto',width:3200,height:1800,symmetric:'auto',basis:'rated',use:'plan',style:false,layout:'normal',strength:50,
  scenery:'auto',detail:'normal',liked:true,guidance:3,count:1,
};

const clamp=(value:number,low:number,high:number)=>Math.min(high,Math.max(low,Number.isFinite(value)?value:low));

/** What a drawing with these controls is really based on. A size in units cannot be the size of a rated map as well. */
export function mapAiBasis(c:Pick<MapAiControls,'basis'|'size'>):MapAiBasis {
  return c.basis==='map'?'map':c.basis==='free'||c.size==='custom'?'free':'rated';
}

/** `source`: the chosen map. The window asks for one before it draws. */
export function buildMapAiRequest(c:MapAiControls,options:{requestId:string;likedMaps:number;source?:MapAiChosen}):MapAiRequest {
  const {source}=options,basis=mapAiBasis(c);
  const chosen=basis!=='map'||!source?undefined:source.drawing?{drawing:source.drawing}:{mapId:source.mapId!};
  const like=chosen&&c.use==='near'?{...chosen,strength:Math.round(clamp(c.strength,10,95))/100}:undefined;
  const plan=chosen&&!like?{...chosen,...(c.style?{style:true}:{})}:undefined;
  const [low,high]=MAP_AI_CUSTOM_RANGE;
  return {
    requestId:options.requestId,mode:c.mode,seed:Math.round(clamp(c.seed,0,MAP_AI_MAX_SEED)),count:c.count,
    // The map a drawing follows decides its symmetry, and the chosen one its size too: those controls are not sent.
    size:chosen?undefined:c.size==='custom'?[Math.round(clamp(c.width,low,high)),Math.round(clamp(c.height,low,high))]:c.size,
    symmetric:basis==='free'?c.symmetric:undefined,
    scenery:c.scenery,detail:c.detail,
    taste:c.liked&&options.likedMaps>=MAP_AI_TASTE_MIN?'liked':'any',
    guidance:Math.round(clamp(c.guidance,1,6)*2)/2,
    ...(like?{like}:plan?{plan,layoutDetail:c.layout}:basis==='free'?{layout:'free' as const}:{layout:'library' as const,layoutDetail:c.layout}),
  };
}

/** Why a typed custom size cannot be sent as it is. The request would otherwise clamp each side quietly, and the
 * owner would get a map of another size than the one in the fields. */
export function mapAiCustomSizeProblem(c:Pick<MapAiControls,'size'|'width'|'height'>,basis:MapAiBasis):'range'|'total'|undefined {
  if(c.size!=='custom'||basis==='map')return;
  const [low,high]=MAP_AI_CUSTOM_RANGE;
  if([c.width,c.height].some(side=>!Number.isFinite(side)||side<low||side>high))return 'range';
  if(!mapAiSizeFits(c.width,c.height))return 'total';
}

/** The line under a drawing about its layout map. A request for a rated layout can end with a three-star map (too
 * few four-star maps of the mode) or with none at all; both are said, never left to guess. */
export function mapAiLayoutNote(asked:Pick<MapAiRequest,'layout'|'plan'>,layoutOf?:string,layoutStars?:number):{text:string;warn:boolean}|undefined {
  if(layoutOf){
    if(layoutStars!==undefined&&layoutStars<4)return {warn:true,text:t('Layout after {name}, rated {stars} ★: this mode has fewer than five maps rated four stars or more.',
      {name:layoutOf,stars:layoutStars.toLocaleString(locale)})};
    return {warn:false,text:t('Layout after {name}',{name:layoutOf})};
  }
  if(asked.plan)return {warn:true,text:t('Drawn from nothing: the chosen map is too large to be followed.')};
  if(asked.layout==='library')return {warn:true,text:t('Drawn from nothing: no rated map of this mode could give the layout.')};
}


/** A file name the editor can save: no extension, no characters Windows refuses. */
export function cleanBaseName(name:string,fallback:string) {
  return name.trim().replace(/\.pms$/i,'').replace(/[<>:"/\\|?*]+/g,'_')||fallback;
}

const TWO_FLAG_MODES=new Set<MapAiMode>(['ctf','trenchwars','rscs','inf']);
/** Outline tolerance in world units from which the simplifying shows: a pixel of a drawing is four
 * units, and the steps of the vectoriser are 3.4, 5.1, 7.6, 11.4 and 12 (vectorise.ts). */
const COARSE_OUTLINE=7;
/** Plain-word advice about a drawn map. Never a reason to refuse it: the owner judges maps by eye. */
export function mapAiWarnings(report:AssembleReport,mode:MapAiMode,nearest?:number,detail:MapAiDetail='normal'):string[] {
  const out:string[]=[];
  if(nearest!==undefined&&nearest<MAP_AI_NEAR_COPY)out.push(t('The terrain is almost the same as a map in your library. Another seed gives a new one.'));
  if(report.missingPictures>0)out.push(tp(report.missingPictures,'{n} scenery picture is not on this computer and was left out',
    '{n} scenery pictures are not on this computer and were left out'));
  if(report.droppedSpawns>0)out.push(tp(report.droppedSpawns,'{n} start point was inside rock and was left out',
    '{n} start points were inside rock and were left out'));
  if(report.tolerance>=COARSE_OUTLINE&&detail!=='hand')out.push(t('This map is too large or too busy for the chosen polygon detail, so its outlines were simplified. High polygon detail or a smaller size keeps more of its shapes.'));
  if(!report.starts)out.push(t('No start points. Add them in the editor.'));
  if(TWO_FLAG_MODES.has(mode)&&report.flags<2)out.push(t('This mode needs an Alpha and a Bravo flag. Add the missing ones in the editor.'));
  if(mode==='climb'&&report.flags<1)out.push(t('A climb map needs a flag at the finish. Add one in the editor.'));
  if(mode==='htf'&&!report.yellowFlags)out.push(t('Hold the Flag needs the yellow flag. Add it in the editor.'));
  return out;
}

/** At most six digits, so the proposed file name (ctf_kz_ai_123456) stays within the 16 characters old server tools show. */
export function randomMapAiSeed() {
  return Math.floor(Math.random()*1_000_000);
}
export function newMapAiRequestId() {
  const bytes=crypto.getRandomValues(new Uint8Array(12));
  return 'map'+Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
}

export const decodeMapAiPms=(base64:string):PmsMapData=>parsePmsFull(base64ToUint8(base64));
/** The map of the editor as it is now, for a request. */
export const pmsBase64=(map:PmsMapData)=>uint8ToBase64(serializePms(map));

/** Why the Map AI cannot draw now; empty when it can. */
export function mapAiStatusText(status:MapAiStatus|null,failed:boolean):string {
  if(failed)return t('Could not reach the Map AI. Check that the program is still running.');
  if(!status)return t('Checking the Map AI…');
  if(status.state==='no-model')return t('The Map AI has not been trained yet. Train it under Settings → AI training.');
  if(status.state==='training')return t('A training run is using the graphics card. The Map AI can draw again when it has finished.');
  if(status.state==='python'&&status.noPython)return t('Python with PyTorch and NumPy is not on this computer, and the Map AI needs them. Settings → Problems says what is there.');
  if(status.state==='python')return t('The generator process did not start. Check that Python and PyTorch are installed, then try again.');
  return '';
}

const URL_BASE='/api/editor/map-ai';
async function answer<T>(response:Response):Promise<T> {
  const body=await response.json().catch(()=>null);
  // The server translates its own errors, so they are shown as they come.
  if(!response.ok)throw Error(typeof body?.error==='string'&&body.error?body.error:t('The Map AI did not answer ({status}).',{status:response.status}));
  return body as T;
}
export async function fetchMapAiStatus(signal:AbortSignal) {
  return answer<MapAiStatus>(await fetch(URL_BASE,{signal,cache:'no-store'}));
}
export async function requestMapAi(request:MapAiRequest,signal:AbortSignal) {
  return answer<MapAiResult>(await fetch(URL_BASE+'/generate',{method:'POST',signal,
    headers:{'Content-Type':'application/json'},body:JSON.stringify(request)}));
}
/** The drawings the server still has, oldest first. */
export const fetchMapAiDrawings=async (signal:AbortSignal)=>(await jobRequest<MapAiDrawings>(URL_BASE+'/drawings',{signal})).drawings;
const drawingUrl=(id:string,what:string)=>`${URL_BASE}/drawings/${encodeURIComponent(id)}/${what}`;
/** Makes a kept drawing into a map, without drawing again. Without a level: the one it had last. */
export const assembleMapAiDrawing=(id:string,detail?:MapAiDetail)=>postJob<MapAiAssembled>(drawingUrl(id,'map'),{detail});
/** What was found out about the map of a kept drawing. Answers when the server has looked it over, which can take a minute,
 * and says nothing about the map when that failed. It throws only when `signal` ends it. */
export async function checkMapAiDrawing(d:Pick<MapAiDrawing,'id'|'detail'>&Partial<Pick<MapAiDrawing,'request'>>,signal?:AbortSignal):Promise<CheckedDrawing> {
  const nothing:CheckedDrawing={check:{detail:d.detail,points:0},waypoints:[]};
  if(d.request&&!drawingChecked(d.request.mode))return nothing;
  try {
    const checked=await postJob<MapAiChecked>(drawingUrl(d.id,'check'),{},signal);
    // Another window may have given the drawing another number of polygons: that is the check of another map.
    return checked?.check.detail===d.detail?checked:nothing;
  } catch(error) {
    if(signal?.aborted)throw error;
    return nothing;
  }
}
/** The check of a drawing, when it is one of the map it has now. */
export const checkOf=(d:Pick<MapAiDrawing,'check'|'detail'>)=>d.check?.detail===d.detail?d.check:undefined;
export const allFlagsReached=(d:Pick<MapAiDrawing,'check'|'detail'>)=>checkOf(d)?.problems?.length===0;
/** What the check found, in sentences. */
export function checkSentences({problems=[]}:DrawingCheck):string[] {
  return problems.map(({what,team,flag})=>what==='home'?t('{team} cannot bring the flag of {owner} home',{team:teamName(team),owner:teamName(flag)}):missingFlag(team,false,flag));
}
export const mapAiPictureUrl=(id:string)=>drawingUrl(id,'picture');
/** What is told on the side: a failure costs a picture or a mark. */
const tell=(url:string,body?:unknown)=>void fetch(url,{method:'POST',...(body?{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})}).catch(()=>undefined);
export const sendMapAiPicture=(id:string,picture:string)=>tell(drawingUrl(id,'picture'),{picture});
/** The ground of this map is a drawing still, although a part of it was drawn again. */
export const noteDrawnGround=(map:PmsMapData)=>tell(URL_BASE+'/redraw/taken',{pmsBase64:pmsBase64(map)});
export const markMapAiOpened=(id:string)=>tell(drawingUrl(id,'opened'));
/** What library maps can be used for, and why one cannot be followed. */
export const fetchSourceFacts=async (ids:string[],near:boolean,signal:AbortSignal)=>
  (await postJob<{sources:MapAiSourceFacts[]}>(URL_BASE+'/sources',{ids,near},signal)).sources;
export async function fetchMapAiProgress(requestId:string,signal:AbortSignal) {
  return answer<MapAiProgress|null>(await fetch(URL_BASE+'/progress?requestId='+encodeURIComponent(requestId),{signal,cache:'no-store'}));
}
