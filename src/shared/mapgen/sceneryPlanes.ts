/** Where a map's scenery is, as three coverage planes (back, middle, front layer) on the frame of
 * its raster. The Map AI draws them together with the terrain, so that buildings, trees and
 * backdrops are composed with the ground and not scattered afterwards. The planes only say where
 * scenery covers the picture and how densely. Which pictures stand there is decided separately. */
import { computePropCorners, type PmsMapData } from '../pmsParser';
import { UNITS_PER_PIXEL, type RasterFrame } from './raster';

export const SCENERY_PLANES=3;

/** `opacity(file)` is the share of a picture that is not transparent, 0–1. Returns three planes of
 * width × height bytes, one after another. */
export function sceneryPlanes(map:Pick<PmsMapData,'props'|'scenery'>,frame:RasterFrame,opacity:(file:string)=>number):Uint8Array {
  const {left,top,width:W,height:H}=frame,area=W*H,scale=1/UNITS_PER_PIXEL;
  // Share of the background still visible through the props of each layer.
  const clear=new Float32Array(SCENERY_PLANES*area).fill(1);
  for(const p of map.props){
    const def=map.scenery[p.style-1];
    if(!p.active||!def||p.level<0||p.level>=SCENERY_PLANES)continue;
    const strength=Math.max(0,Math.min(1,p.alpha/255*opacity(def.filename)));
    if(!(strength>.01))continue;
    const c=computePropCorners(p.x,p.y,p.width||64,p.height||64,p.scaleX,p.scaleY,p.rotation).map((v,i)=>(v-(i%2?top:left))*scale);
    if(!c.every(Number.isFinite))continue;
    const plane=clear.subarray(p.level*area,(p.level+1)*area),keep=1-strength;
    const ys=[c[1],c[3],c[5],c[7]];
    const y0=Math.max(0,Math.ceil(Math.min(...ys)-.5)),y1=Math.min(H-1,Math.floor(Math.max(...ys)-.5));
    for(let row=y0;row<=y1;row++){
      const y=row+.5;
      // A convex quad crosses a scanline in one span: between the outermost edge intersections.
      let lo=Infinity,hi=-Infinity;
      for(let k=0;k<4;k++){
        const ax=c[2*k],ay=c[2*k+1],bx=c[(2*k+2)%8],by=c[(2*k+3)%8];
        if((ay>y)===(by>y))continue;
        const x=ax+(bx-ax)*(y-ay)/(by-ay);
        if(x<lo)lo=x;
        if(x>hi)hi=x;
      }
      const start=Math.max(0,Math.ceil(lo-.5)),stop=Math.min(W-1,Math.floor(hi-.5));
      for(let x=start,i=row*W+start;x<=stop;x++,i++)plane[i]*=keep;
    }
  }
  const out=new Uint8Array(SCENERY_PLANES*area);
  for(let i=0;i<out.length;i++)out[i]=Math.round(255*(1-clear[i]));
  return out;
}
