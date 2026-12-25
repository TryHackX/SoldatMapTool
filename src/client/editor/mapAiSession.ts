/** What the Map AI side of the New map window keeps while the page is open: the settings and the drawings, so that
 * closing the window or drawing again loses nothing. The last drawings are also kept by the server (keptDrawings.ts). */
import { useSyncExternalStore } from 'react';
import type { AssembleReport } from '@shared/mapgen/assemble';
import type { MapAiDrawing } from '@shared/mapgen/api';
import type { CheckedDrawing } from '@shared/mapgen/drawingCheck';
import type { MapCompactEntry } from '@shared/apiTypes';
import { DEFAULT_MAP_AI_CONTROLS, randomMapAiSeed, type MapAiChosen, type MapAiControls } from './mapAiClient';

export interface Drawn extends MapAiDrawing {
  /** The server has it, so its map can be made again. */
  kept:boolean;
  /** The PMS file as it came and what is known of it, once the drawing was looked at. A parsed map takes many times the
   * memory, so only the maps shown large are parsed. */
  pms?:string; report?:AssembleReport;
  /** What was found out about that map. */
  checked?:CheckedDrawing;
}
export interface MapAiSession {
  controls:MapAiControls; keepSeed:boolean;
  /** Oldest first. The maps of one request are shown large together. */
  drawings:Drawn[];
  selected?:string;
  /** Small pictures of the drawings, by id. */
  pictures:Record<string,string>;
}
export const newMapAiSession=():MapAiSession=>({controls:{...DEFAULT_MAP_AI_CONTROLS,seed:randomMapAiSeed()},keepSeed:false,
  drawings:[],selected:undefined,pictures:{}});
export const mapAiSession=newMapAiSession();

let botPaths=true;
const botPathsListeners=new Set<()=>void>();
/** Whether a drawing gets the paths for bots that were laid on it when it is opened or saved. One switch for the window
 * and for the gallery. */
export const botPathsWanted={
  get now() { return botPaths; },
  set(wanted:boolean) { botPaths=wanted;for(const listener of botPathsListeners)listener(); },
};
export const useBotPathsWanted=()=>useSyncExternalStore(listener=>{botPathsListeners.add(listener);return ()=>void botPathsListeners.delete(listener);},()=>botPaths,()=>botPaths);

/** The drawings of this page together with those the server has. One that the server dropped stays while the page is open. */
export function joinDrawings(mine:readonly Drawn[],kept:readonly MapAiDrawing[]):Drawn[] {
  const known=new Map(mine.map(d=>[d.id,d])),there=new Set(kept.map(d=>d.id));
  return [...mine.filter(d=>d.pms&&!there.has(d.id)).map(d=>({...d,kept:false})),...kept.map((d):Drawn=>{
    const own=known.get(d.id);
    // Another window may have made the map again with another number of polygons.
    return {...d,kept:true,...(own?.detail===d.detail?{pms:own.pms,report:own.report,checked:own.checked}:{})};
  })].sort((a,b)=>a.at<b.at?-1:a.at>b.at?1:a.id<b.id?-1:a.id>b.id?1:0);
}

export const chosenMap=(map:Pick<MapCompactEntry,'id'|'baseName'|'crc32'|'hasThumbnail'>):MapAiChosen=>
  ({mapId:map.id,name:map.baseName,crc32:map.crc32,hasThumbnail:map.hasThumbnail});
/** The next New map window opens ready to draw on the plan of this map. */
export function drawOnPlanOf(map:Parameters<typeof chosenMap>[0]) {
  mapAiSession.controls={...mapAiSession.controls,basis:'map',use:'plan',style:false,source:chosenMap(map)};
}
