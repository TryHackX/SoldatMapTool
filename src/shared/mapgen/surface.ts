/** The outline of a map's ground, for scenery: how far a point is from it, where the nearest piece
 * of it is and which way that piece faces. The exporter measures the props of library maps with
 * it and the assembler puts the props of a drawing back with it, so both always mean the same by
 * "stands on a floor", "grows out of a wall" and "hangs under a ceiling". */
import { UNITS_PER_PIXEL, visualType, type RasterFrame } from './raster';

export interface OutlinePoint {
  /** The place on the outline, in world units. */
  x:number; y:number;
  /** Unit vector from the ground into the air there (y grows downwards: a floor faces 0, -1). */
  nx:number; ny:number;
}
export interface GroundField extends RasterFrame {
  /** Distance from a world point to the outline of the ground, in world units: negative inside it. */
  distance(x:number,y:number):number;
  /** The outline nearest to a world point. Undefined where the map has no ground or no air at all,
   * or where two outlines are equally near (the middle of a corridor). */
  nearest(x:number,y:number):OutlinePoint|undefined;
  /** The nearest outline point that faces as `side` says, within `reach` world units of the point,
   * or undefined. On a thin platform the nearest outline may be its underside while the floor on
   * top is a few units further: a prop that stands must find the floor. */
  nearestOn(x:number,y:number,side:Side,reach:number):OutlinePoint|undefined;
}
export type Side='floor'|'wall'|'ceiling';
/** Which way an outline faces: a floor up, a ceiling down, a wall sideways. The line between them
 * is 45 degrees, as in `places_of` of scripts/ai/mapgen/worker.py. */
export const SIDE_LIMIT=Math.SQRT1_2;
export const sideOf=(ny:number):Side=>ny<-SIDE_LIMIT?'floor':ny>SIDE_LIMIT?'ceiling':'wall';

/** Exact squared distance of every pixel to the nearest set pixel (Felzenszwalb and Huttenlocher). */
function squaredDistance(set:Uint8Array,W:number,H:number):Float64Array {
  const FAR=1e12,out=new Float64Array(W*H),n=Math.max(W,H);
  const f=new Float64Array(n),d=new Float64Array(n),v=new Int32Array(n),z=new Float64Array(n+1);
  const pass=(count:number)=>{
    let k=0;
    v[0]=0;z[0]=-FAR;z[1]=FAR;
    for(let q=1;q<count;q++){
      let s=0;
      for(;;){
        s=((f[q]+q*q)-(f[v[k]]+v[k]*v[k]))/(2*q-2*v[k]);
        if(s<=z[k]&&k>0)k--;else break;
      }
      k++;v[k]=q;z[k]=s;z[k+1]=FAR;
    }
    k=0;
    for(let q=0;q<count;q++){
      while(z[k+1]<q)k++;
      d[q]=(q-v[k])*(q-v[k])+f[v[k]];
    }
  };
  for(let x=0;x<W;x++){
    for(let y=0;y<H;y++)f[y]=set[y*W+x]?0:FAR;
    pass(H);
    for(let y=0;y<H;y++)out[y*W+x]=d[y];
  }
  for(let y=0;y<H;y++){
    for(let x=0;x<W;x++)f[x]=out[y*W+x];
    pass(W);
    for(let x=0;x<W;x++)out[y*W+x]=d[x];
  }
  return out;
}

/** `solid`: one byte per pixel, anything but 0 is ground (the `kind` plane of a raster will do). */
export function groundField(solid:ArrayLike<number>,frame:RasterFrame):GroundField {
  const {left,top,width:W,height:H}=frame,area=W*H;
  const ground=new Uint8Array(area),air=new Uint8Array(area);
  let some=0;
  for(let i=0;i<area;i++){ground[i]=solid[i]?1:0;air[i]=1-ground[i];some+=ground[i];}
  const signed=new Float32Array(area);
  const usable=some>0&&some<area;
  if(usable){
    const toGround=squaredDistance(ground,W,H),toAir=squaredDistance(air,W,H);
    // The outline runs between pixel centres: half a pixel from the nearest pixel of the other kind.
    for(let i=0;i<area;i++)signed[i]=(ground[i]?.5-Math.sqrt(toAir[i]):Math.sqrt(toGround[i])-.5)*UNITS_PER_PIXEL;
  } else signed.fill(some?-1e6:1e6);
  const at=(c:number,r:number)=>signed[Math.max(0,Math.min(H-1,r))*W+Math.max(0,Math.min(W-1,c))];
  const distance=(x:number,y:number)=>{
    const fx=(x-left)/UNITS_PER_PIXEL-.5,fy=(y-top)/UNITS_PER_PIXEL-.5;
    const c=Math.floor(fx),r=Math.floor(fy),u=fx-c,v=fy-r;
    return at(c,r)*(1-u)*(1-v)+at(c+1,r)*u*(1-v)+at(c,r+1)*(1-u)*v+at(c+1,r+1)*u*v;
  };
  const slope=(x:number,y:number,h:number)=>{
    const gx=distance(x+h,y)-distance(x-h,y),gy=distance(x,y+h)-distance(x,y-h),length=Math.hypot(gx,gy);
    return length>1e-4*h?{x:gx/length,y:gy/length,length:length/(2*h)}:undefined;
  };
  const nearest=(x:number,y:number):OutlinePoint|undefined=>{
    if(!usable)return;
    // Walk to the outline along the steepest way. Two steps: the first one is off by the bend of
    // the outline, the second corrects it.
    let px=x,py=y;
    for(let step=0;step<3;step++){
      const d=distance(px,py);
      if(Math.abs(d)<.25)break;
      const g=slope(px,py,UNITS_PER_PIXEL);
      // Where the field is flat two outlines pull equally: there is no nearest one.
      if(!g||g.length<.3)return;
      px-=d*g.x;py-=d*g.y;
    }
    if(Math.abs(distance(px,py))>UNITS_PER_PIXEL)return;
    // Which way the outline faces, read on its air side over three pixels: a staircase of pixels
    // then reads as the slope it stands for, and thin ground does not confuse it.
    const first=slope(px,py,UNITS_PER_PIXEL);
    if(!first)return;
    let nx=0,ny=0;
    for(const far of [1,2,3]){
      const g=slope(px+first.x*far*UNITS_PER_PIXEL,py+first.y*far*UNITS_PER_PIXEL,UNITS_PER_PIXEL);
      if(g&&g.x*first.x+g.y*first.y>0){nx+=g.x;ny+=g.y;}
    }
    const length=Math.hypot(nx,ny);
    return length>1e-6?{x:px,y:py,nx:nx/length,ny:ny/length}:{x:px,y:py,nx:first.x,ny:first.y};
  };
  const nearestOn=(x:number,y:number,side:Side,reach:number):OutlinePoint|undefined=>{
    const direct=nearest(x,y);
    // The nearest outline of any side, when it is of this one, is also the nearest of this one.
    if(direct&&sideOf(direct.ny)===side&&Math.hypot(direct.x-x,direct.y-y)<=reach)return direct;
    if(!usable)return;
    // Otherwise every pixel next to the outline within reach is walked to its outline point, and
    // the closest point of this side wins.
    const U=UNITS_PER_PIXEL,fx=(x-left)/U-.5,fy=(y-top)/U-.5,cells=Math.ceil(reach/U)+1;
    let best:OutlinePoint|undefined,closest=reach;
    for(let r=Math.max(0,Math.floor(fy)-cells);r<=Math.min(H-1,Math.ceil(fy)+cells);r++){
      for(let c=Math.max(0,Math.floor(fx)-cells);c<=Math.min(W-1,Math.ceil(fx)+cells);c++){
        if(Math.abs(signed[r*W+c])>U)continue;
        const cx=left+(c+.5)*U,cy=top+(r+.5)*U;
        if(Math.hypot(cx-x,cy-y)>reach+U)continue;
        const o=nearest(cx,cy);
        if(!o||sideOf(o.ny)!==side)continue;
        const d=Math.hypot(o.x-x,o.y-y);
        if(d<=closest&&(!best||d<closest)){best=o;closest=d;}
      }
    }
    return best;
  };
  return {left,top,width:W,height:H,distance,nearest,nearestOn};
}

/** Where polygons that something can touch cover the pixel centres of a frame: the ground of a
 * finished map, as `kind > 0` is the ground of a raster. */
export function solidPixels(polygons:readonly {polyType:number;vertices:readonly {x:number;y:number}[]}[],frame:RasterFrame):Uint8Array {
  const {left,top,width:W,height:H}=frame,out=new Uint8Array(W*H),scale=1/UNITS_PER_PIXEL;
  for(const p of polygons){
    if(visualType(p.polyType))continue;
    const [a,b,c]=p.vertices;
    const ax=(a.x-left)*scale,ay=(a.y-top)*scale,bx=(b.x-left)*scale,by=(b.y-top)*scale,cx=(c.x-left)*scale,cy=(c.y-top)*scale;
    if(![ax,ay,bx,by,cx,cy].every(Number.isFinite))continue;
    const y0=Math.max(0,Math.ceil(Math.min(ay,by,cy)-.5)),y1=Math.min(H-1,Math.floor(Math.max(ay,by,cy)-.5));
    for(let row=y0;row<=y1;row++){
      const y=row+.5;
      const ab=(ay>y)!==(by>y),bc=(by>y)!==(cy>y);
      if(!ab&&!bc)continue;
      const u=ab?ax+(bx-ax)*(y-ay)/(by-ay):cx+(ax-cx)*(y-cy)/(ay-cy);
      const v=bc?bx+(cx-bx)*(y-by)/(cy-by):cx+(ax-cx)*(y-cy)/(ay-cy);
      const start=Math.max(0,Math.ceil(Math.min(u,v)-.5)),stop=Math.min(W-1,Math.ceil(Math.max(u,v)-.5)-1);
      for(let x=start,i=row*W+start;x<=stop;x++,i++)out[i]=1;
    }
  }
  return out;
}
