import { isStarRating } from './trainingLabels';
import type { PmsMapData } from './pmsParser';
import { SOLDIER_COLLIDABLE_TYPES } from './soldatConstants';

// Two samples per axis retain narrow shelves. The encoder sees three separate
// images of the same coordinate system: solid terrain, starts, and objectives.
export const WIDTH=64, HEIGHT=40;
export const SKETCH_WIDTH=512,SKETCH_HEIGHT=320;
function raster(map:PmsMapData,W:number,H:number) {
  const polys=map.polygons.filter(p=>SOLDIER_COLLIDABLE_TYPES.has(p.polyType));
  let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity;
  for (const p of polys) for(const {x,y} of p.vertices) {
    left=Math.min(x,left);right=Math.max(x,right);top=Math.min(y,top);bottom=Math.max(y,bottom);
  }
  const span=right-left,rise=bottom-top;
  if(!(span>0&&rise>0&&Number.isFinite(span+rise)))return;
  const pixels=new Uint8Array(W*H);
  const sx=(x:number)=>(x-left)*W/span,sy=(y:number)=>(y-top)*H/rise;
  for(const p of polys) {
    const [a,b,c]=p.vertices;
    const ax=sx(a.x),bx=sx(b.x),cx=sx(c.x),ay=sy(a.y),by=sy(b.y),cy=sy(c.y);
    const det=(bx-ax)*(cy-ay)-(cx-ax)*(by-ay);
    if(!det)continue;
    const y0=Math.ceil(Math.min(ay,by,cy)-0.5), y1=Math.floor(Math.max(ay,by,cy)-0.5);
    for(let i=y0;i<=y1;i++){
      const y=i+0.5;
      const ab=(ay>y)!==(by>y),bc=(by>y)!==(cy>y);
      if(!ab&&!bc)continue;
      const u=ab?ax+(bx-ax)*(y-ay)/(by-ay):cx+(ax-cx)*(y-cy)/(ay-cy);
      const v=bc?bx+(cx-bx)*(y-by)/(cy-by):cx+(ax-cx)*(y-cy)/(ay-cy);
      const start=Math.ceil(Math.min(u,v)-0.5),stop=Math.floor(Math.max(u,v)-0.5);
      if(stop>=start)pixels.fill(1,i*W+start,i*W+stop+1);
    }
  }
  return {pixels,span,rise,sx,sy};
}

export function spatialSample(map:PmsMapData) {
  const W=2*WIDTH,H=2*HEIGHT;
  const sample=raster(map,W,H);
  if(!sample)return;
  const {pixels,span,rise,sx,sy}=sample;
  const width=WIDTH,height=HEIGHT,step=2;
  const planes=new Uint8Array(width*height*3);
  let total=0;
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const i=step*(y*W+x);
    const n=pixels[i]+pixels[i+1]+pixels[i+W]+pixels[i+W+1];
    total+=n;
    planes[y*width+x]=Math.round(255*n/(step*step));
  }
  if(!total)return;
  for(const s of map.spawnpoints){
    if(!s.active||s.team>6)continue;
    const cx=sx(s.x)/step-0.5,cy=sy(s.y)/step-0.5;
    const offset=width*height*(s.team<5?1:2);
    for(let y=Math.max(0,Math.floor(cy-5));y<=Math.min(height-1,cy+5);y++)
      for(let x=Math.max(0,Math.floor(cx-5));x<=Math.min(width-1,cx+5);x++){
        const i=offset+y*width+x;
        planes[i]=Math.max(planes[i],Math.round(255*Math.exp(-((cx-x)**2+(cy-y)**2)/5)));
      }
  }
  return {raster:typeof Buffer==='undefined'?btoa(String.fromCharCode(...planes)):Buffer.from(planes).toString('base64'),aspect:Math.min(20,Math.max(0.1,span/rise))};
}
const RATING_WEIGHTS=[0.35,0.65,1,1.6,2.5];
/** Weight of a rated source map: 1–5 stars map to RATING_WEIGHTS, half stars sit halfway between
 * their neighbours and 0.5 continues the 1–2 slope downwards. Unrated maps weigh 1. */
export function trainingWeight(rating?:number) {
  if(!isStarRating(rating))return 1;
  const x=rating-1,i=Math.max(0,Math.min(3,Math.floor(x)));
  return RATING_WEIGHTS[i]+(RATING_WEIGHTS[i+1]-RATING_WEIGHTS[i])*(x-i);
}
