import { soldatCrc32, type PmsMapData } from './pmsParser';
const terrainKeys=new WeakMap<PmsMapData['polygons'],string>();

/** Identifies a map by its solid polygons, whatever its artwork and name. Stored corrections are named by it. */
export function terrainKey({polygons}:Pick<PmsMapData,'polygons'>):string {
  const prior=terrainKeys.get(polygons);
  if(prior)return prior;
  const geometry=new Float32Array(polygons.length*7);
  let i=0;
  for(const p of polygons){
    if(p.polyType===3||p.polyType===24||p.polyType===25)continue;
    geometry[i++]=p.polyType;
    for(const v of p.vertices){
      geometry[i++]=v.x||0;
      geometry[i++]=v.y||0;
    }
  }
  const key='terrain:'+i/7+':'+soldatCrc32(new Uint8Array(geometry.buffer,0,i*4)).toString(16);
  terrainKeys.set(polygons,key);
  return key;
}
