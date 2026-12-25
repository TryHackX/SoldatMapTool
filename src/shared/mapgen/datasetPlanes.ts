/** Every plane the Map AI reads of one map, in the order of the training set. The exporter writes
 * them for library maps and the server for the example map of "more like this", so both sides
 * always agree. */
import type { PmsMapData } from '../pmsParser';
import { PLANE, PLANES, PLANE_COUNT, commonPhase, rasteriseMap, textureScales, type RasterFrame } from './raster';
import { SCENERY_PLANES, sceneryPlanes } from './sceneryPlanes';
import { TEXTURE_PLANES, texturePlanes } from './texturePlanes';
import { DRAWN_TEXTURE_PLANES } from './textureLayout';

/** The nine planes of the raster, where scenery covers the picture on each layer, and how the
 * texture is laid over the ground. Unlike in a raster made for tracing polygons, `du` and `dv`
 * here belong to the same polygon as the rest of the texture field, and are measured against the
 * plain mapping that most of the map lies under: the plain mapping of the frame (texturePlanes.ts,
 * `frameOffset`) moved by the `uvOffset` that comes with the planes. Plain ground is zero. */
export const DATASET_PLANES=[...PLANES,'back','middle','front','ja','jb','jc','jd','ua','va'] as const;
/** Planes of a map the worker drew: raster, scenery, and the texture field in its drawn form. */
export const DRAWN_PLANE_COUNT=PLANE_COUNT+SCENERY_PLANES+DRAWN_TEXTURE_PLANES;
/** Where the texture field starts in both. */
export const TEXTURE_PLANE_AT=PLANE_COUNT+SCENERY_PLANES;

export interface DatasetPlanes {
  planes:Uint8Array;
  /** Where the plain mapping of most of the map starts, in repeats from 0 to 1, counted from the
   * plain mapping of the frame. A property of the whole map: the networks learn it as one. */
  uvOffset:[number,number];
}

/** `opacity(file)` is the share of a scenery picture that is not transparent. Returns undefined
 * for a map without a usable raster. */
export function datasetPlanes(map:PmsMapData,frame:RasterFrame,opacity:(file:string)=>number,
  scales:[number,number]=textureScales(map)):DatasetPlanes|undefined {
  const raster=rasteriseMap(map,frame,scales);
  if(!raster)return;
  const area=frame.width*frame.height,planes=new Uint8Array(DATASET_PLANES.length*area);
  planes.set(raster.planes);
  planes.set(sceneryPlanes(map,frame,opacity),PLANE_COUNT*area);
  const du=planes.subarray(PLANE.du*area,(PLANE.du+1)*area),dv=planes.subarray(PLANE.dv*area,(PLANE.dv+1)*area);
  du.fill(0);dv.fill(0);
  planes.set(texturePlanes(map,frame,scales,{du,dv}),TEXTURE_PLANE_AT*area);
  if(DATASET_PLANES.length!==TEXTURE_PLANE_AT+TEXTURE_PLANES)throw Error('The list of dataset planes is out of step');
  // Count the displacement from the mapping most of the map uses, so that plain ground is zero
  // wherever the mapper let the texture start.
  const painted=planes.subarray(PLANE.alpha*area,(PLANE.alpha+1)*area);
  const kind=planes.subarray(PLANE.kind*area,(PLANE.kind+1)*area),decor=planes.subarray(PLANE.decor*area,(PLANE.decor+1)*area);
  const shift=[commonPhase(du,painted),commonPhase(dv,painted)];
  for(let i=0;i<area;i++)if(painted[i]||kind[i]||decor[i]){du[i]=(du[i]-shift[0])&255;dv[i]=(dv[i]-shift[1])&255;}
  return {planes,uvOffset:[shift[0]/256,shift[1]/256]};
}
