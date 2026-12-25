/** Library maps the way the networks of the Map AI see them: the example and layout maps that the
 * worker encodes, for the server, for scripts/ai/mapgen/generate.ts and for the exporter alike. */
import fs from 'node:fs';
import path from 'node:path';
import type { PmsMapData } from '../shared/pmsParser';
import { datasetPlanes } from '../shared/mapgen/datasetPlanes';
import { rasterFrame } from '../shared/mapgen/raster';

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

/** Write the planes of a map to `target` and describe them as the worker expects it. Undefined when
 * the map is too large for the networks. */
export function writeExample(map:PmsMapData,opacity:Opacity,target:string) {
  const frame=rasterFrame(map.polyBounds),made=frame&&datasetPlanes(map,frame,opacityOf(opacity));
  if(!frame||!made)return;
  fs.writeFileSync(target,made.planes);
  return {planes:target,left:frame.left,top:frame.top,width:frame.width,height:frame.height,
    spawns:map.spawnpoints.filter(s=>s.active).map(s=>[s.team,s.x,s.y])};
}
