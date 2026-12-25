/** What the New map dialog and the server say to each other about the Map AI. */
import { MODE_NAMES, RECOGNITION_MODES } from '../trainingLabels';
import type { EditorPrefabElementBundle } from '../apiTypes';
import type { MirrorAxis } from '../mirrorAxis';
import type { AssembleReport } from './assemble';
import type { MapDecoration } from './decorate';
import type { RasterFrame } from './raster';
import type { DrawnPart, DrawnWindow } from './redraw';
import type { CheckedDrawing, DrawingCheck } from './drawingCheck';
import type { TextKey } from '../i18n';

/** Game modes the Map AI can be asked for, in the order of the training categories. */
export const MAP_AI_MODES=RECOGNITION_MODES;
export type MapAiMode=typeof MAP_AI_MODES[number];
export const MAP_AI_MODE_NAMES:Record<MapAiMode,TextKey>={
  ...MODE_NAMES,ctf:'ctf_capture_the_flag',symmetric:'dm_deathmatch',rscs:'rscs_counter_strike',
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
/** Fewer rated maps than this make "in the style of my highest-rated maps" a style of a handful of maps. */
export const MAP_AI_TASTE_MIN=20;
/** Extra lessons in one mode can only be judged on at least this many maps that no network has learned from. They
 * are kept when the loss on those is at most this share of the shared network's. */
export const MAP_AI_LESSON_MAPS=25;
export const MAP_AI_LESSON_BETTER=.98;
/** From so many drawings the owner corrected a little on, a lesson can be made of them. A quarter only tests it. */
export const MAP_AI_PAIRS=40;
/** What extra lessons can be about: one game mode, or what the owner corrected in drawings. */
export const MAP_AI_LESSONS=[...MAP_AI_MODES,'corrections'] as const;
export type MapAiLessonOf=typeof MAP_AI_LESSONS[number];
/** With fewer test maps than this a number says little. */
export const MAP_AI_FEW_TESTED=15;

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
export interface MapAiProgress { stage:TextKey|''; done:number; total:number }

export const DECORATE_AMOUNTS=['little','normal','much'] as const;
export type DecorateAmount=typeof DECORATE_AMOUNTS[number];
/** POST /api/editor/map-ai/decorate: scenery, colliders and kits for the map that is open in the editor. */
export interface DecorateRequest extends Pick<MapAiRequest,'requestId'|'mode'|'seed'> {
  amount:DecorateAmount;
  /** The map as it is now, saved or not. */
  pmsBase64:string;
  /** Both halves are edited: only what belongs on the left one is wanted, and it needs room for its mirror images. */
  mirror?:MirrorAxis;
}
/** The pieces lie where they belong on the map. Nothing of the map comes back. */
export interface Decorated extends Pick<MapDecoration,'owners'>,Pick<MapAiResult,'seconds'|'device'> {
  bundle:Pick<EditorPrefabElementBundle,'props'|'colliders'|'spawns'>;
}

/** How much of the present ground a part keeps that is drawn again: nothing, its broad shapes, or its outlines. */
export const REDRAW_KEEPS=[0,.1,.3] as const;
/** The most corners of the outline of a part. */
export const REDRAW_CORNERS=400;
/** POST /api/editor/map-ai/redraw: a part of the map that is open in the editor drawn anew. */
export interface RedrawRequest extends Pick<MapAiRequest,'requestId'|'mode'|'seed'>,Pick<DecorateRequest,'pmsBase64'> {
  keep:typeof REDRAW_KEEPS[number];
  /** The outline of the part. */
  part:[number,number][];
  /** Scenery and spawn points in the part that stay as they are, by their places in the lists of the map. */
  stay:{props:number[];spawns:number[]};
}
/** What was drawn. The page puts it into its map (redrawPart). */
export interface Redrawn extends Pick<DrawnPart,'props'|'colliders'|'spawns'>,Pick<MapAiResult,'seconds'|'device'> {
  seed:number; frame:RasterFrame;
  /** The planes around the part (cutDrawing). */
  window:DrawnWindow['window']; planes:string;
  /** The size of each picture that is on this computer, by the name in `props`, and the pictures that stay out of generated maps. */
  sizes:Record<string,{width:number;height:number}>; barred:string[];
  /** The ground of the map is a drawing already, so with this part it is still one, and no training learns from it. */
  drawing?:true;
}
/** POST /api/editor/map-ai/redraw/taken: a drawn part is on the map. */
export interface PartTaken extends Pick<DecorateRequest,'pmsBase64'> {
  /** The outline of the part, and its image when both halves are edited. */
  outlines:{x:number;y:number}[][];
  /** The drawing the map was opened as, or the library map it was opened from. */
  drawing?:string; sourceMapId?:string|null;
  /** `Redrawn.drawing`. */
  drawn?:boolean;
}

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
  /** Can its map be played through? It holds for the level of polygons it names. */
  check?:DrawingCheck;
  /** When the model was trained that drew it. */
  model?:string;
  /** When a drawing of the gallery was thrown out. */
  deleted?:string;
}
/** GET /api/editor/map-ai/drawings, oldest first. */
export interface MapAiDrawings { drawings:MapAiDrawing[] }
/** POST /api/editor/map-ai/drawings/:id/map: a kept drawing made into a map again. */
export interface MapAiAssembled { pmsBase64:string; report:AssembleReport; detail:MapAiDetail }
/** POST /api/editor/map-ai/drawings/:id/check answers when the map was looked over, and null for a drawing that is gone
 * or a mode in which nothing can be said. */
export type MapAiChecked=CheckedDrawing|null;

/** The most maps of one order for the gallery, and the space its drawings may take at first, in GB. */
export const GALLERY_MOST=200, GALLERY_ROOM=2;
/** POST /api/editor/map-ai/gallery/order: maps to draw one after another, of all `modes` in turn. */
export interface GalleryOrder extends Pick<MapAiRequest,'layout'|'layoutDetail'|'detail'|'scenery'> { modes:MapAiMode[]; count:number }
export interface GalleryDrawing extends MapAiDrawing {
  /** The owner's stars for the drawing. No training reads them. */
  stars?:number;
}
/** Why the gallery does not draw although it is not paused: a training has the graphics card, its space is used up, no
 * model is installed, or Python is missing. */
export type GalleryHold='training'|'room'|'model'|'python';
export interface GalleryState {
  /** The orders since the queue was empty last: maps in all and those that are done. */
  total:number; done:number;
  paused:boolean; hold?:GalleryHold;
  /** What it was paused for by itself. */
  problem?:string;
  /** The map that is drawn now. */
  now?:{mode:MapAiMode;progress?:MapAiProgress};
  /** Space of the drawings, those in the bin included, and how much they may take. */
  bytes:number; most:number;
  drawings:number;
  /** Of these, the ones without stars. */
  unrated:number;
  /** Changes with every drawing that comes or goes, and with every change of one. */
  change:number;
}
/** A line of the table: how the owner rated the drawings of one kind. */
export interface GalleryScore { of:'mode'|'layout'|'closeness'|'model'; name:string; mode?:MapAiMode; rated:number; average:number; good:number }
/** GET /api/editor/map-ai/gallery/drawings, newest first. The scores also count rated drawings that were thrown out. */
export interface GalleryDrawings { drawings:GalleryDrawing[]; scores:GalleryScore[]; change:number }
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
  /** The scores of the two long networks for every mode, on maps they never learned from. */
  tested?:Partial<Record<MapAiMode,{maps:number;terrain?:number;scenery?:number}>>;
  /** How the two long networks got on in this training (learning.ts). */
  curves?:Partial<Record<'terrain'|'scenery',LearningCurve>>;
  /** This model beside the one it replaced. */
  compared?:MapAiCompared;
  /** The extra lessons the map network had, and the last ones that brought nothing. */
  lessons?:Partial<Record<MapAiLessonOf,MapAiLesson>>;
  tried?:Partial<Record<MapAiLessonOf,MapAiLesson>>;
}
/** Looks at a network during its training: seconds, loss on maps it never learned from, loss on as many it learns from. */
export type LearningCurve=[number,number,number][];
/** Extra lessons: the loss on `maps` test maps of the mode with the shared network and after the lessons. For those from corrections,
 * the loss in the corrected places of so many held-out drawings. */
export interface MapAiLesson { at:string; maps:number; shared:number; now:number }
/** A new network and the installed one, scored on the same maps that neither learned from. `outlines`
 * is a share of pixels that are right; for all others lower is better. */
export interface MapAiComparison { maps:number; installed:number; now:number;
  modes?:Partial<Record<MapAiMode,{maps:number;installed:number;now:number}>> }
export type MapAiPart='outlines'|'colours'|'terrain'|'scenery';
export type MapAiCompared=Partial<Record<MapAiPart,MapAiComparison>>;
/** A training that stopped after its first network, because that came out worse than the installed one. Nothing is
 * lost until the owner decides whether it goes on. */
export interface MapAiRefused { at:string; worse:MapAiPart[]; compared:MapAiCompared }
/** The same seed and the same layout map drawn by the installed model and by the new one (`mapAiPairFile`). */
export interface MapAiPair { mode:MapAiMode; seed:number; layoutOf?:string }
export const mapAiPairFile=({mode,seed}:MapAiPair,side:'old'|'new')=>mode+'-'+seed+'-'+side+'.jpg';
/** A finished model that waits until the owner takes it or keeps the installed one. `worse`: the parts that tested
 * clearly worse than those of the installed model. */
export interface MapAiWaiting extends Pick<MapAiModelInfo,'created'|'hours'|'curves'> { worse:MapAiPart[]; compared:MapAiCompared; pairs:MapAiPair[] }
/** The model that can be put in place of the installed one: the one before it, or a newer one the owner did not take
 * or took back. */
export interface MapAiOther extends Pick<MapAiModelInfo,'created'|'hours'> { newer:boolean }
/** How the networks of a training start. `continue`: the two long ones from the installed ones. `full`: from
 * scratch, but the installed autoencoder stays while it fits the library. `clean`: all from scratch. */
export type MapAiRun='continue'|'full'|'clean';
/** What the panel can ask for: a training, going on with one, the answer about one that waits, extra lessons, or the
 * installed model and the other one trading places. */
export const MAP_AI_JOBS=['continue','clean','full','resume','accept','install','swap','lesson'] as const;
export type MapAiJob=typeof MAP_AI_JOBS[number];
/** A training that was stopped or cut short and can go on. */
export interface MapAiUnfinished {
  /** When its maps and ratings were read. */
  at:string;
  run:MapAiRun;
  /** What extra lessons are about, when it gives them. */
  lesson?:MapAiLessonOf;
  /** The stage it goes on with, how much of it is saved and how long it is in all, in seconds (0 when
   * unknown). Without it everything is trained, and only the drawings to compare are missing. */
  step?:{name:'autoencoder'|'encode'|'flow'|'objects'|'lesson';done:number;total:number};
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
export function validGalleryOrder(value:unknown):value is GalleryOrder {
  const order=value as GalleryOrder;
  return Array.isArray(order?.modes)&&order.modes.length>0&&new Set(order.modes).size===order.modes.length&&
    Number.isInteger(order.count)&&order.count>=1&&order.count<=GALLERY_MOST&&
    order.modes.every(mode=>validMapAiRequest({...order,modes:undefined,count:1,requestId:'an-order',mode,seed:0}));
}
export function validDecorateRequest(value:unknown):value is DecorateRequest {
  const r=value as DecorateRequest,m=r?.mirror;
  return validMapAiRequest(r&&{requestId:r.requestId,mode:r.mode,seed:r.seed})&&DECORATE_AMOUNTS.includes(r.amount)&&typeof r.pmsBase64==='string'&&!!r.pmsBase64&&
    (m===undefined||!!m&&['upright','level','turn'].includes(m.kind)&&Number.isFinite(m.x)&&Number.isFinite(m.y));
}
export function validRedrawRequest(value:unknown):value is RedrawRequest {
  const r=value as RedrawRequest,places=(list:unknown)=>Array.isArray(list)&&list.every(n=>Number.isInteger(n)&&n>=0);
  return validMapAiRequest(r&&{requestId:r.requestId,mode:r.mode,seed:r.seed})&&typeof r.pmsBase64==='string'&&!!r.pmsBase64&&REDRAW_KEEPS.includes(r.keep)&&
    Array.isArray(r.part)&&r.part.length>=3&&r.part.length<=REDRAW_CORNERS&&r.part.every(p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite))&&
    places(r.stay?.props)&&places(r.stay?.spawns);
}
export function validPartTaken(value:unknown):value is PartTaken {
  const r=value as PartTaken;
  return typeof r?.pmsBase64==='string'&&!!r.pmsBase64&&(r.sourceMapId===undefined||r.sourceMapId===null||typeof r.sourceMapId==='string')&&
    Array.isArray(r.outlines)&&r.outlines.length>0&&r.outlines.length<=2&&r.outlines.every(ring=>Array.isArray(ring)&&ring.length>=3&&ring.length<=2*REDRAW_CORNERS&&
      ring.every(p=>Number.isFinite(p?.x)&&Number.isFinite(p?.y)));
}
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
