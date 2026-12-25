/** The outline of a map's ground as its polygons draw it. */
import type { PmsPolygon } from '../../../src/shared/pmsParser';
import { visualType } from '../../../src/shared/mapgen/raster';

type Point={x:number;y:number};
/** Side of the squares that the polygons are looked up by, in world units. */
const SQUARE=128;
/** A bend of less than three degrees is no corner. */
const STRAIGHT=Math.sin(Math.PI/60);

/** `corners`: how many the outline has per 100 units. `steps`: the share of it that is upright or
 * level sides of up to eight units. A side counts as outline when there is no ground beside its middle:
 * mappers let polygons overlap, and two that share a side need not share its corners. */
export function outlineOf(polygons:readonly PmsPolygon[]):{corners:number;steps:number} {
  const ground=polygons.filter(p=>!visualType(p.polyType)).map(p=>p.vertices as readonly Point[]);
  const squares=new Map<string,(readonly Point[])[]>();
  for(const v of ground){
    const x=v.map(p=>Math.floor(p.x/SQUARE)),y=v.map(p=>Math.floor(p.y/SQUARE));
    for(let r=Math.min(...y);r<=Math.max(...y);r++)for(let c=Math.min(...x);c<=Math.max(...x);c++){
      const key=c+','+r,list=squares.get(key);
      if(list)list.push(v);else squares.set(key,[v]);
    }
  }
  const cross=(a:Point,b:Point,p:Point)=>(b.x-a.x)*(p.y-a.y)-(b.y-a.y)*(p.x-a.x);
  const solid=(p:Point)=>squares.get(Math.floor(p.x/SQUARE)+','+Math.floor(p.y/SQUARE))?.some(([a,b,c])=>{
    const d=[cross(a,b,p),cross(b,c,p),cross(c,a,p)];
    return d.every(v=>v>=0)||d.every(v=>v<=0);
  })??false;
  /** The directions in which outline sides leave every place. */
  const ends=new Map<string,Point[]>(),seen=new Set<string>();
  let length=0,steps=0;
  for(const v of ground)for(let i=0;i<3;i++){
    const a=v[i],b=v[(i+1)%3],side=Math.hypot(b.x-a.x,b.y-a.y),turn=Math.sign(cross(a,b,v[(i+2)%3]));
    if(!(side>0)||!turn)continue;
    const along={x:(b.x-a.x)/side,y:(b.y-a.y)/side};
    if(solid({x:(a.x+b.x)/2+turn*along.y/2,y:(a.y+b.y)/2-turn*along.x/2}))continue;
    const from=a.x+','+a.y,to=b.x+','+b.y,key=from<to?from+' '+to:to+' '+from;
    if(seen.has(key))continue;
    seen.add(key);
    length+=side;
    if(side<=8&&(a.x===b.x||a.y===b.y))steps+=side;
    for(const [place,sign] of [[from,1],[to,-1]] as const){
      const out={x:sign*along.x,y:sign*along.y},list=ends.get(place);
      if(list)list.push(out);else ends.set(place,[out]);
    }
  }
  let corners=0;
  for(const [a,b,...more] of ends.values())if(!b||more.length||a.x*b.x+a.y*b.y>0||Math.abs(a.x*b.y-a.y*b.x)>=STRAIGHT)corners++;
  return {corners:length?100*corners/length:0,steps:length?steps/length:0};
}
