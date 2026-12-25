/** How bright the ground of a map looks: the game multiplies the colours of its polygons by its texture. The networks
 * of the Map AI see the colours only, so a dark texture on dark colours gives a nearly black map. */
import type { PmsMapData } from '../pmsParser';
import { backgroundType, visualType } from './raster';

export type Colour=[number,number,number];
/** What of a map its light is measured from. */
type Ground=Pick<PmsMapData,'polygons'>;

/** How bright the ground of such a map is at least, and the mean colour of a texture, when it could be measured. */
export interface MapLight { least:number; texture:(file:string)=>Colour|undefined }

/** World units between the points a map is looked at, and the most points of one map. */
const STEP=16,MOST_POINTS=250_000;
/** The colours of a map are multiplied by this at most. More makes blotches of what the network drew nearly black. */
export const LIGHT_MOST=3;
/** This share of the ground may already be as bright as a colour can be. Its polygons keep their colour, so that a few
 * white edges do not keep a whole map dark. */
const FULL=.02;

/** The colour of the polygons where ground is seen, without the texture: the mean over the ground (0 to 1), and the
 * brightest channel of a colour that all but FULL of the ground stay below. Undefined without ground. */
export function groundColour({polygons}:Ground):{mean:Colour;bright:number}|undefined {
  let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity;
  for(const p of polygons)for(const {x,y} of p.vertices){
    if(!Number.isFinite(x)||!Number.isFinite(y))continue;
    left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);
  }
  if(!(right>left)||!(bottom>top))return;
  const step=Math.max(STEP,Math.sqrt((right-left)*(bottom-top)/MOST_POINTS)),w=Math.ceil((right-left)/step),h=Math.ceil((bottom-top)/step);
  const seen=new Float32Array(4*w*h),ground=new Uint8Array(w*h);
  const draw=({vertices:[a,b,c],polyType}:PmsMapData['polygons'][number])=>{
    const det=(b.x-a.x)*(c.y-a.y)-(c.x-a.x)*(b.y-a.y);
    if(!(Math.abs(det)>1e-6))return;
    const solid=!visualType(polyType);
    const x0=Math.max(0,Math.ceil((Math.min(a.x,b.x,c.x)-left)/step-.5)),x1=Math.min(w-1,Math.floor((Math.max(a.x,b.x,c.x)-left)/step-.5));
    const y0=Math.max(0,Math.ceil((Math.min(a.y,b.y,c.y)-top)/step-.5)),y1=Math.min(h-1,Math.floor((Math.max(a.y,b.y,c.y)-top)/step-.5));
    for(let row=y0;row<=y1;row++)for(let col=x0;col<=x1;col++){
      const x=left+(col+.5)*step-a.x,y=top+(row+.5)*step-a.y;
      const s=(x*(c.y-a.y)-(c.x-a.x)*y)/det,t=((b.x-a.x)*y-x*(b.y-a.y))/det,r=1-s-t;
      if(s<0||t<0||r<0)continue;
      const mix=(k:'r'|'g'|'b'|'a')=>(r*a.color[k]+s*b.color[k]+t*c.color[k])/255;
      const i=4*(row*w+col),alpha=Math.max(0,Math.min(1,mix('a'))),keep=1-alpha;
      seen[i]=mix('r')*alpha+seen[i]*keep;seen[i+1]=mix('g')*alpha+seen[i+1]*keep;seen[i+2]=mix('b')*alpha+seen[i+2]*keep;
      seen[i+3]=alpha+seen[i+3]*keep;
      if(solid)ground[row*w+col]=1;
    }
  };
  // The order in which the game draws.
  for(const p of polygons)if(backgroundType(p.polyType))draw(p);
  for(const p of polygons)if(!backgroundType(p.polyType))draw(p);
  const mean:Colour=[0,0,0],counts=new Float64Array(256);
  let all=0;
  for(let i=0;i<ground.length;i++){
    const alpha=seen[4*i+3];
    if(!ground[i]||!(alpha>0))continue;
    for(let c=0;c<3;c++)mean[c]+=seen[4*i+c];
    counts[Math.min(255,Math.round(255*Math.max(seen[4*i],seen[4*i+1],seen[4*i+2])/alpha))]+=alpha;
    all+=alpha;
  }
  if(!all)return;
  let bright=255;
  for(let over=counts[255];bright>0&&over<=FULL*all;over+=counts[bright])bright--;
  return {mean:mean.map(sum=>sum/all) as Colour,bright:bright/255};
}

/** Brightness of ground of this mean colour under a texture of that mean colour, 0 to 1. */
export const lightOf=(ground:Colour,texture:Colour)=>.299*ground[0]*texture[0]+.587*ground[1]*texture[1]+.114*ground[2]*texture[2];

/** What the ground of a map has to be multiplied by, to be as bright as `least`: 1 for one that is. */
export function lightFactor(ground:{mean:Colour;bright:number},texture:Colour,least:number):number {
  const light=lightOf(ground.mean,texture);
  return light>0?Math.max(1,Math.min(LIGHT_MOST,least/light,1/Math.max(1/255,ground.bright))):1;
}

/** Multiplies the colours of all polygons. One that would pass white stops there and keeps its hue. */
export function relight({polygons}:Ground,factor:number) {
  for(const p of polygons)for(const v of p.vertices){
    const {r,g,b,a}=v.color,by=Math.min(factor,255/Math.max(1,r,g,b));
    v.color={r:Math.round(r*by),g:Math.round(g*by),b:Math.round(b*by),a};
  }
}
