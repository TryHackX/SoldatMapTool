/** What the Map AI draws, made of a map instead of a network. */
import { DRAWN_PLANE_COUNT, TEXTURE_PLANE_AT, datasetPlanes } from '../src/shared/mapgen/datasetPlanes';
import { PLANE, type RasterFrame } from '../src/shared/mapgen/raster';
import type { PmsMapData } from '../src/shared/pmsParser';

/** The planes a worker would write if it had drawn this map. */
export function drawingOf(map:PmsMapData,frame:RasterFrame) {
  const {planes}=datasetPlanes(map,frame,()=>1)!,n=frame.width*frame.height,out=new Uint8Array(DRAWN_PLANE_COUNT*n);
  out.set(planes.subarray(0,(TEXTURE_PLANE_AT+4)*n));
  [TEXTURE_PLANE_AT+4,TEXTURE_PLANE_AT+5,PLANE.du,PLANE.dv].forEach((plane,k)=>{
    for(let i=0;i<n;i++){
      const angle=planes[plane*n+i]*Math.PI/128,seen=planes[PLANE.alpha*n+i]?127:0;
      out[(TEXTURE_PLANE_AT+4+2*k)*n+i]=Math.round(128+seen*Math.cos(angle));
      out[(TEXTURE_PLANE_AT+5+2*k)*n+i]=Math.round(128+seen*Math.sin(angle));
    }
  });
  return out;
}
