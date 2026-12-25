/** Library maps the way the networks of the Map AI see them: the example and layout maps that the
 * worker encodes, for the server, for scripts/ai/mapgen/generate.ts and for the exporter alike. */
import fs from 'node:fs';
import path from 'node:path';
import type { PmsMapData } from '../shared/pmsParser';
import { datasetPlanes } from '../shared/mapgen/datasetPlanes';
import { DECOR_FRONT, mapObjects, PLANE, rasterFrame, type RasterFrame } from '../shared/mapgen/raster';
import { drawnAgain, partOutline, type PartLocks } from '../shared/mapgen/redraw';

/** Share of each scenery picture that is not transparent, by lower-case file name. */
export type Opacity=Record<string,number>;

/** From the picture measurements of a training in `<dir>/visual-cache`; empty when there are none. */
export function pictureOpacity(dir:string):Opacity {
  const opacity:Opacity=Object.create(null);
  try {
    const assets:{kind:string;name:string;coverage:number;valid:boolean}[]=
      JSON.parse(fs.readFileSync(path.join(dir,'visual-cache','assets.json'),'utf8'));
    for(const a of assets)if(a.kind==='scenery'&&a.valid&&Number.isFinite(a.coverage))opacity[a.name.toLowerCase()]=Math.max(.05,Math.min(1,a.coverage));
  } catch(error) { console.warn('The scenery pictures are not measured, so each counts as 60 % opaque. A training of the Map AI or of the scenery measures them.',error); }
  return opacity;
}
export const opacityOf=(opacity:Opacity)=>(file:string)=>opacity[file.toLowerCase()]??.6;

/** The map as the worker decorates it (worker.py, decorate): written like an example, with what the objects network
 * writes once about a whole map. */
export function writeMapToDecorate(map:PmsMapData,opacity:Opacity,target:string) {
  const example=writeExample(map,opacity,target);
  if(!example)return;
  const {uvOffset:[uvOffsetX,uvOffsetY],...item}=example;
  return {...item,globals:{...mapObjects(map).globals,uvOffsetX,uvOffsetY}};
}

/** A part of a map as the worker draws it anew (worker.py, redraw), `points`: its outline. With `frame` and `part` for `redrawPart`. */
export function writePartToRedraw(map:PmsMapData,points:readonly {x:number;y:number}[],opacity:Opacity,target:string,locks?:PartLocks) {
  const item=writeMapToDecorate(map,opacity,target);
  if(!item)return;
  const {left,top,width,height}=item,frame:RasterFrame={left,top,width,height},part=partOutline(points,frame);
  const {props,spawns}=drawnAgain(map,part,locks);
  return {frame,part,request:{part:part.map(({x,y})=>[x,y]),wanted:props.length,
    map:{...item,inside:spawns.map(i=>map.spawnpoints[i]).map(({team,x,y})=>[team,x,y]),props:mapObjects(map).props.map(({file,colour})=>({file,colour}))}}};
}

/** Polygons without collision over solid ground are its shading. In a map that was made of a drawing the networks would take them
 * for a layer of their own and draw a fringe of it around new ground. */
export function dropShades(planes:Uint8Array,area:number) {
  for(let i=0;i<area;i++)if(planes[i])planes[PLANE.decor*area+i]&=~DECOR_FRONT;
}

/** Write the planes of a map to `target` and describe them as the worker expects it. Undefined when
 * the map is too large for the networks. */
export function writeExample(map:PmsMapData,opacity:Opacity,target:string) {
  const frame=rasterFrame(map.polyBounds),made=frame&&datasetPlanes(map,frame,opacityOf(opacity));
  if(!frame||!made)return;
  dropShades(made.planes,frame.width*frame.height);
  fs.writeFileSync(target,made.planes);
  return {planes:target,left:frame.left,top:frame.top,width:frame.width,height:frame.height,uvOffset:made.uvOffset,
    spawns:map.spawnpoints.filter(s=>s.active).map(s=>[s.team,s.x,s.y])};
}
