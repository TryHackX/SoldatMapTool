/** What the New map dialog and the server say to each other about the Map AI. */
import { EXTRA_NAMES, RECOGNITION_MODES } from '../trainingLabels';
import type { AssembleReport } from './assemble';

/** Game modes the Map AI can be asked for, in the order of the training categories. */
export const MAP_AI_MODES=RECOGNITION_MODES;
export type MapAiMode=typeof MAP_AI_MODES[number];
export const MAP_AI_MODE_NAMES:Record<MapAiMode,string>={
  ctf:'CTF · Capture the Flag',symmetric:'DM · Deathmatch',climb:'Climb',trenchwars:'Trenchwars',other:'Other',
  rscs:'RSCS · Counter-Strike',...EXTRA_NAMES,
};
/** File name prefix suggested for a new map of each mode. */
export const MAP_AI_PREFIX:Record<MapAiMode,string>={
  ctf:'ctf_',symmetric:'dm_',climb:'ctf_kz_',trenchwars:'tw_',other:'',rscs:'ctf_cs_',db:'db_',inf:'inf_',htf:'htf_',
  sniper:'ctf_ls_',hns:'hns_',zombie:'zm_',rpg:'rpg_',weapon_arena:'m79_',sports_fun:'fun_',realistic:'real_',
  volleyball:'vol_',kb:'kb_',
};
/** The file name proposed for a drawing, and the name it goes by when another map follows it. */
export const defaultMapAiFileName=(mode:MapAiMode,seed:number)=>(MAP_AI_PREFIX[mode]+'ai_'+seed).slice(0,32);
/** A mode with fewer training maps than this is offered with a warning. */
export const MAP_AI_FEW_MAPS=120;
/** Below this the mode is not offered: the network has nothing to go by. */
export const MAP_AI_MIN_MAPS=24;

export type MapAiSize='auto'|'small'|'medium'|'large'|[number,number];
/** Sides of the canvases the map network draws on, in cells of 32 world units (flow.py, SIDES). */
const MAP_AI_SIDES=[16,24,32,40,48,64,80,96,128,160,192,256,320,384,512];
/** Whether a playable area of this size in world units fits the largest canvas, margins included:
 * 512 cells on a side and 65 536 in all. A map 16 000 units wide can be about 3 900 high, and a
 * square one about 8 000. An example to stay close to (`near`) may be larger (worker.py, EXAMPLE_CELLS). */
export function mapAiSizeFits(width:number,height:number,near=false) {
  const side=(units:number)=>MAP_AI_SIDES.find(cells=>cells>=Math.ceil(units/32)+5);
  const w=side(width),h=side(height);
  return w!==undefined&&h!==undefined&&w*h<=(near?98304:65536);
}
/** Where the broad layout of a new map comes from. `library`: from a highly rated library map of
 * the mode, which the server picks by the seed; only where the ground lies at the scale of
 * `layoutDetail` is kept, every shape is drawn anew. `free`: the network draws from nothing. Free
 * drawings have the look of a mode but seldom its plan (two bases, a route to climb), which is what
 * a few thousand maps cannot teach a network of this size. */
export type MapAiLayout='library'|'free';
/** How closely the layout map is followed: in blocks of 256, 128 or 64 world units. */
export type MapAiLayoutDetail='loose'|'normal'|'close';
/** The same in cells of the latent grid, 32 world units each (flow.py: `coarse`). */
export const MAP_AI_LAYOUT_CELLS:Record<MapAiLayoutDetail,number>={loose:8,normal:4,close:2};
export type MapAiScenery='auto'|'none'|'light'|'medium'|'rich';
/** `hand`: for editing by hand, a few hundred polygons where the others have one to three thousand. */
export type MapAiDetail='low'|'normal'|'high'|'hand';
/** The most polygons of each level. A map for work by hand comes near it only where it is very busy. */
export const MAP_AI_POLYGONS:Record<MapAiDetail,number>={low:1400,normal:2800,high:4400,hand:1600};
/** What the assembler needs to know of a level. */
export const mapAiFineness=(detail:MapAiDetail='normal')=>({maxPolygons:MAP_AI_POLYGONS[detail],byHand:detail==='hand'});

/** A map that a new one is to be like: one of the library, or a drawing the server still has. */
export type MapAiSource={mapId:string;drawing?:never}|{drawing:string;mapId?:never};

export interface MapAiRequest {
  /** Chosen by the client, so it can ask for progress and cancel. */
  requestId:string;
  mode:MapAiMode;
  seed:number;
  /** Maps to draw in one go, 1–4. They share the size and differ in everything else. */
  count?:number;
  size?:MapAiSize;
  symmetric?:'auto'|'yes'|'no';
  scenery?:MapAiScenery;
  detail?:MapAiDetail;
  /** Draw in the style of the owner's highly rated maps (default) or of the whole library. */
  taste?:'liked'|'any';
  /** How strictly the drawing follows the mode and the taste, 1–6. */
  guidance?:number;
  /** A map to stay close to, and how much may change (0.1 a touch-up, 0.9 almost new). */
  like?:MapAiSource&{strength:number};
  /** The map whose broad layout all maps of the request keep, in place of rated ones picked by the seed.
   * `style`: its colours and its style too. */
  plan?:MapAiSource&{style?:boolean};
  /** Default `library`. Ignored with `like`, with `plan` and with a size given in units: all of them
   * already say what the map is to be like. */
  layout?:MapAiLayout;
  layoutDetail?:MapAiLayoutDetail;
}
/** `seed` draws this very map again when asked for alone. `nearest` is how far the terrain is from
 * the closest training map of a similar shape (0 the same, 0.15 and more unrelated). */
export interface MapAiMap {
  /** The name the server keeps the drawing under. Missing when it could not be kept. */
  id?:string;
  pmsBase64:string; seed:number; report:AssembleReport; nearest?:number;
  /** Name of the library map whose broad layout this map keeps, when it keeps one. */
  layoutOf?:string;
  /** The owner's rating of that map: below four when the mode has too few four-star maps. */
  layoutStars?:number;
}
/** Below this distance a drawing counts as a copy of a library map (worker.py, NEAR_COPY). */
export const MAP_AI_NEAR_COPY=.035;
export interface MapAiResult { maps:MapAiMap[]; seconds:number; device:string }
export interface MapAiProgress { stage:string; done:number; total:number }

/** The server keeps this many drawings, and no more of them than fit this many bytes. */
export const MAP_AI_KEPT={drawings:20,bytes:1024**3};
/** A drawing the server keeps, without its map. */
export interface MapAiDrawing extends Pick<MapAiMap,'seed'|'nearest'|'layoutOf'|'layoutStars'>,Pick<MapAiResult,'seconds'|'device'> {
  id:string;
  /** When it was drawn. */
  at:string;
  /** What was asked for. Its `seed` is the one of the first map, `requestId` joins the maps of one request. */
  request:MapAiRequest;
  /** The level its map was last made with. */
  detail:MapAiDetail;
  /** There is a small picture of it. */
  picture?:boolean;
  /** It was opened in the editor, and the name it was last saved under. */
  opened?:boolean; savedAs?:string;
}
/** GET /api/editor/map-ai/drawings, oldest first. */
export interface MapAiDrawings { drawings:MapAiDrawing[] }
/** POST /api/editor/map-ai/drawings/:id/map: a kept drawing made into a map again. */
export interface MapAiAssembled { pmsBase64:string; report:AssembleReport; detail:MapAiDetail }
/** POST /api/editor/map-ai/sources: what a library map can be used for. `problem`: why it cannot be followed, or with
 * `near` in the request why no map can stay close to it. */
export interface MapAiSourceFacts { mapId:string; mode:MapAiMode; problem?:string }

export interface MapAiModelInfo {
  created:string;
  /** Training maps per mode, and how many of them the owner rated four stars or more. */
  modes:Partial<Record<MapAiMode,{maps:number;liked:number}>>;
  maps:number;
  rated:number;
  hardware?:string;
  /** Hours of GPU time the three networks took together, runs that trained on included. */
  hours?:number;
  pictures?:number;
  textures?:number;
  scores?:{kind:number;edge:number;overlap:number;colour:number;flow:number;objects?:number};
  /** This model beside the one it replaced. */
  compared?:MapAiCompared;
}
/** A new network and the installed one, scored on the same maps that neither learned from. `outlines`
 * is a share of pixels that are right; for all others lower is better. */
export interface MapAiComparison { maps:number; installed:number; now:number;
  modes?:Partial<Record<MapAiMode,{maps:number;installed:number;now:number}>> }
export type MapAiPart='outlines'|'colours'|'terrain'|'scenery';
export type MapAiCompared=Partial<Record<MapAiPart,MapAiComparison>>;
/** A training that came out worse than the installed model. Nothing is installed and nothing is lost
 * until the owner decides. `autoencoder`: it stopped after the first network. `publish`: all three
 * networks are ready to be installed. */
export interface MapAiRefused { at:string; stage:'autoencoder'|'publish'; worse:MapAiPart[]; compared:MapAiCompared }
/** How the networks of a training start. `continue`: the two long ones from the installed ones. `full`: from
 * scratch, but the installed autoencoder stays while it fits the library. `clean`: all from scratch. */
export type MapAiRun='continue'|'full'|'clean';
/** A training that was stopped or cut short and can go on. */
export interface MapAiUnfinished {
  /** When its maps and ratings were read. */
  at:string;
  run:MapAiRun;
  /** The stage it goes on with, how much of it is saved and how long it is in all, in seconds (0 when
   * unknown). Without it everything is trained and only has to be installed. */
  step?:{name:'autoencoder'|'encode'|'flow'|'objects';done:number;total:number};
  /** Maps whose rating, category or exclusion the owner changed since then. */
  changed?:number;
  /** Size of its files. */
  bytes:number;
}
export interface MapAiStatus {
  /** `no-model`: nothing trained yet. `training`: a trainer holds the graphics card. `python`: Python with PyTorch is not
   * there, or the worker did not start. */
  state:'ready'|'no-model'|'training'|'python';
  /** Python with PyTorch was looked for on this computer and is not there. */
  noPython?:boolean;
  model?:MapAiModelInfo;
}

/** What a drawing is kept under, also as a file name. */
export const validDrawingId=(id:unknown):id is string=>typeof id==='string'&&/^[A-Za-z0-9_-]{8,72}$/.test(id);
const validSource=(source:MapAiSource|null)=>!!source&&typeof source==='object'&&(source.drawing===undefined?
  typeof source.mapId==='string'&&source.mapId.length>0&&source.mapId.length<=260:source.mapId===undefined&&validDrawingId(source.drawing));
export const validMapAiDetail=(detail:unknown):detail is MapAiDetail=>typeof detail==='string'&&Object.hasOwn(MAP_AI_POLYGONS,detail);

export function validMapAiRequest(value:unknown):value is MapAiRequest {
  const r=value as MapAiRequest;
  const size=r?.size;
  return !!r&&typeof r.requestId==='string'&&/^[A-Za-z0-9_-]{8,64}$/.test(r.requestId)&&
    MAP_AI_MODES.includes(r.mode)&&Number.isInteger(r.seed)&&r.seed>=0&&r.seed<=0x7fffffff&&
    (r.count===undefined||(Number.isInteger(r.count)&&r.count>=1&&r.count<=4))&&
    (size===undefined||['auto','small','medium','large'].includes(size as string)||
      (Array.isArray(size)&&size.length===2&&size.every(v=>Number.isFinite(v)&&v>=256&&v<=16000)&&mapAiSizeFits(size[0],size[1])))&&
    (r.symmetric===undefined||['auto','yes','no'].includes(r.symmetric))&&
    (r.scenery===undefined||['auto','none','light','medium','rich'].includes(r.scenery))&&
    (r.detail===undefined||validMapAiDetail(r.detail))&&
    (r.taste===undefined||['liked','any'].includes(r.taste))&&
    (r.guidance===undefined||(Number.isFinite(r.guidance)&&r.guidance>=1&&r.guidance<=6))&&
    (r.like===undefined||(validSource(r.like)&&Number.isFinite(r.like.strength)&&r.like.strength>=.1&&r.like.strength<=.95))&&
    (r.plan===undefined||(validSource(r.plan)&&(r.plan.style===undefined||typeof r.plan.style==='boolean')))&&
    (r.layout===undefined||['library','free'].includes(r.layout))&&
    // Object.hasOwn turns its key into a string: ["normal"] would pass and {toString:0} would throw.
    (r.layoutDetail===undefined||(typeof r.layoutDetail==='string'&&Object.hasOwn(MAP_AI_LAYOUT_CELLS,r.layoutDetail)));
}
