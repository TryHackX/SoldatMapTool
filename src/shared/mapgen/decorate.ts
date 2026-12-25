/** "Decorate my map": what the Map AI wrote for a finished map, as objects the editor inserts. */
import type { EditorPrefabElementBundle } from '../apiTypes';
import { sideOf, type MirrorAxis } from '../mirrorAxis';
import { SOLDAT_MAP_LIMITS, type PmsMapData } from '../pmsParser';
import { placeScenery, type AssembleOptions, type AssembleReport, type DrawnProp } from './assemble';
import type { RasterFrame } from './raster';
import { solidPixels } from './surface';

/** The lists of the worker (worker.py, decorate). */
export interface DrawnDecoration { props:DrawnProp[]; colliders:[number,number,number][]; kits:[number,number,number][] }
export interface MapDecoration {
  /** Scenery, colliders and kits where they belong in the map. It has no polygons. */
  bundle:EditorPrefabElementBundle;
  /** For each collider of the bundle the prop it lies on, or -1. */
  owners:number[];
  /** Props that were written and left out, by reason. */
  left:Pick<AssembleReport,'missingPictures'|'barredProps'|'unsupportedProps'|'undrawnProps'|'coveringProps'>;
}

/** How many more pieces of scenery a map can take. */
export const sceneryRoom=(map:PmsMapData)=>Math.max(0,SOLDAT_MAP_LIMITS.maxProps-map.props.length);

/** Set the lists on the ground of the map, no more of anything than the game allows. The map stays as it is.
 * `frame`: the one its planes were made for. `mirror`: only what belongs on the left half, and no more than fits with
 * its mirror images. */
export function placeDecoration(map:PmsMapData,frame:RasterFrame,drawn:DrawnDecoration,
  options:Pick<AssembleOptions,'pictureSize'|'barred'>&{mirror?:MirrorAxis}):MapDecoration {
  const {left,top,width,height}=frame,{mirror}=options;
  const fits=(room:number)=>Math.max(0,Math.floor(room/(mirror?2:1))),wanted=(x:number,y:number)=>!mirror||sideOf({x,y},mirror)!=='right';
  // A picture the map lists already goes by the name it has there. When its list is full no other ones come in.
  const own=new Map(map.scenery.map(({filename})=>[filename.toLowerCase(),filename])),listed=new Set(own.keys());
  let names=SOLDAT_MAP_LIMITS.maxScenery-map.scenery.length;
  const room=fits(sceneryRoom(map)),props=drawn.props.filter(p=>{
    const key=p.file.toLowerCase(),[x,y]=p.at??[p.x,p.y];
    if(!wanted(x,y)||!listed.has(key)&&names<=0)return false;
    if(!listed.has(key)){names--;listed.add(key);}
    return true;
  });
  // The list runs from left to right: where it is too long it is thinned, not cut off.
  const kept=props.length>room?Array.from({length:room},(_,i)=>props[Math.floor(i*props.length/room)]):props;
  const ground=solidPixels(map.polygons,frame);
  const placed=placeScenery({left,top,width,height,planes:ground,props:kept,colliders:drawn.colliders.filter(([x,y])=>wanted(x,y))},map.polygons,ground,options);
  const name=(style:number)=>{const {filename}=placed.scenery[style-1];return own.get(filename.toLowerCase())??filename;};
  const colliders=placed.colliders.slice(0,fits(SOLDAT_MAP_LIMITS.maxColliders-map.colliders.length));
  return {
    bundle:{polygons:[],waypoints:[],
      props:placed.props.map(({style,width,height,x,y,rotation,scaleX,scaleY,alpha,color,level})=>
        ({sceneryName:name(style),width,height,x,y,rotation,scaleX,scaleY,alpha,color,level})),
      colliders:colliders.map(({x,y,radius})=>({x,y,radius})),
      spawns:drawn.kits.filter(([,x,y])=>wanted(x,y)).slice(0,fits(SOLDAT_MAP_LIMITS.maxSpawnpoints-map.spawnpoints.length)).map(([team,x,y])=>({team,x,y}))},
    owners:placed.owners.slice(0,colliders.length),left:placed.left,
  };
}
