/** What became of a drawing of the Map AI in the editor: which of the maps the networks had drawn lies nearest to the
 * finished one, and how much of its ground somebody changed since. Only the ground that can be touched counts. */
import type { PmsMapData } from '../pmsParser';
import type { Point } from '../polygonGeometry';
import { rasterFrame, rasteriseMap, UNITS_PER_PIXEL, type RasterFrame } from './raster';

/** From this share of the ground on a corrected drawing is a map somebody made as well, and every training learns from it. */
export const MUCH_CHANGED=.1;
/** From this share on too little of the drawing is left to call the rest a correction of it. */
export const REMADE=.4;
/** Below this share nothing was changed: "Smooth the floors", or a corner that was nudged. */
export const HARDLY_CHANGED=.0005;

/** A map as it was after a part of it had been drawn again. `outlines`: the part, with its image when both halves were edited. */
export interface DrawnAgain { outlines:Point[][]; map:PmsMapData }
export interface GroundChange {
  frame:RasterFrame;
  /** What the networks had drawn: one of the maps, and the parts that count in it, each with its pixels. */
  drawing:number; parts:{part:number;inside:Uint8Array}[];
  /** 1 for every pixel of changed ground, and their share of all ground there was or is. */
  changed:Uint8Array; share:number;
}

/** 1 for every pixel whose centre lies in one of the rings. */
export function insideRings(rings:readonly (readonly Point[])[],{left,top,width,height}:RasterFrame):Uint8Array {
  const out=new Uint8Array(width*height);
  for(const ring of rings)for(let row=0;row<height;row++){
    const y=top+(row+.5)*UNITS_PER_PIXEL,at:number[]=[];
    for(let i=0;i<ring.length;i++){
      const a=ring[i],b=ring[(i+1)%ring.length];
      if((a.y>y)!==(b.y>y))at.push(((a.x+(b.x-a.x)*(y-a.y)/(b.y-a.y))-left)/UNITS_PER_PIXEL-.5);
    }
    at.sort((a,b)=>a-b);
    for(let i=0;i+1<at.length;i+=2)out.fill(1,row*width+Math.min(width,Math.max(0,Math.ceil(at[i]))),row*width+Math.min(width,Math.max(0,Math.ceil(at[i+1]))));
  }
  return out;
}

/** The pixels that differ, without the seams of up to two pixels that an outline leaves which is laid anew. */
function changedPixels(a:Uint8Array,b:Uint8Array,{width,height}:RasterFrame):Uint8Array {
  const whole=new Uint8Array(a.length),out=new Uint8Array(a.length);
  const around=(i:number,work:(j:number)=>unknown)=>{for(let dy=-width;dy<=width;dy+=width)for(let dx=-1;dx<=1;dx++)if(work(i+dy+dx)===false)return false;return true;};
  for(let y=1;y<height-1;y++)for(let x=1,i=y*width+1;x<width-1;x++,i++)if(a[i]!==b[i]&&around(i,j=>a[j]!==b[j]))whole[i]=1;
  for(let i=0;i<whole.length;i++)if(whole[i])around(i,j=>{out[j]=1;});
  return out;
}

/** Undefined when the maps have no ground or are too large for the networks. `drawings`: the maps the networks had drawn, the same
 * one with other numbers of polygons. `again`: the parts of it they drew again, the oldest first. Somebody may have undone one of them,
 * so a part counts only where the finished map lies nearer to it than to what was there before. */
export function groundChange(finished:PmsMapData,drawings:readonly PmsMapData[],again:readonly DrawnAgain[]=[]):GroundChange|undefined {
  const bounds=[finished,...drawings,...again.map(({map})=>map)].filter(({polygons})=>polygons.length).map(({polyBounds})=>polyBounds);
  const frame=bounds.length&&finished.polygons.length?rasterFrame({left:Math.min(...bounds.map(b=>b.left)),top:Math.min(...bounds.map(b=>b.top)),
    right:Math.max(...bounds.map(b=>b.right)),bottom:Math.max(...bounds.map(b=>b.bottom))}):undefined;
  if(!frame)return;
  const size=frame.width*frame.height,groundOf=(map:PmsMapData)=>rasteriseMap(map,frame,1)!.planes.slice(0,size),now=groundOf(finished);
  const redrawn=again.map(({outlines,map})=>({inside:insideRings(outlines,frame),ground:groundOf(map)}));
  let best:GroundChange|undefined;
  drawings.forEach((map,drawing)=>{
    const ground=groundOf(map),parts:GroundChange['parts']=[];
    redrawn.forEach(({inside,ground:drawn},part)=>{
      let before=0,after=0;
      for(let i=0;i<size;i++)if(inside[i]){if(now[i]!==ground[i])before++;if(now[i]!==drawn[i])after++;}
      if(after>before)return;
      parts.push({part,inside});
      for(let i=0;i<size;i++)if(inside[i])ground[i]=drawn[i];
    });
    const changed=changedPixels(ground,now,frame);
    let all=0,other=0;
    for(let i=0;i<size;i++){if(ground[i]||now[i])all++;other+=changed[i];}
    const share=all?other/all:0;
    if(!best||share<best.share)best={frame,drawing,parts,changed,share};
  });
  return best;
}
