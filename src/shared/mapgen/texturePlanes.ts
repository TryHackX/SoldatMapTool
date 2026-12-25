/** How a map lays its texture over the ground.
 *
 * Mappers bend the texture along slopes and wrap it around islands, so that a band of snow or
 * grass in the picture follows the outline of the ground and flat polygons gain depth. Every
 * polygon maps the texture with its own affine transform. `texturePlanes` writes that mapping per
 * pixel on the frame of the map's raster, in two forms a network can learn:
 *
 *   ja = ∂u/∂x · sx    jb = ∂u/∂y · sx    jc = ∂v/∂x · sy    jd = ∂v/∂y · sy
 *   ua = u mod 1       va = v mod 1
 *
 * with u, v in texture repeats and sx, sy the world units per repeat of the usual mapping. The
 * first four say which way the texture runs and how far it is stretched: a plain map is 1, 0, 0, 1
 * everywhere. They do not wrap, so they stay smooth where the texture follows the terrain. The last
 * two say which part of the picture is shown. They wrap every repeat, so they can only be learned
 * where they change slowly, which is exactly where a mapper placed the picture on purpose.
 *
 * textureLayout.ts turns a drawn field back into the displacement the vectoriser reads. */
import type { PmsMapData, PmsPolygon } from '../pmsParser';
import { UNITS_PER_PIXEL, backgroundType, textureJacobian, type RasterFrame } from './raster';

/** Planes of a library map: ja, jb, jc, jd, ua, va. */
export const TEXTURE_PLANES=6;
/** The byte that stands for zero, and the levels per unit of the first four planes: −2.67 to +2.65. */
export const TEXTURE_ZERO=128, TEXTURE_LEVELS=48;
/** A polygon fainter than this does not own the texture of what lies under it. */
const VISIBLE_ALPHA=64;
/** The four slopes of a plain mapping. */
export const PLAIN_SLOPES=[1,0,0,1];

/** Where the plain mapping of a frame starts, in repeats: u = x / sx + offset is zero at the left
 * edge of the frame, and the same for v at the top. Displacement is measured against this mapping,
 * so it does not change when a whole map is moved in the world. */
export const frameOffset=(frame:Pick<RasterFrame,'left'|'top'>,scales:[number,number]):[number,number]=>
  [-frame.left/scales[0],-frame.top/scales[1]];

/** Six planes of width × height bytes, one after another. With `displacement`, the two planes
 * given there receive the displacement of the same polygon that owns each pixel (in repeats, as a
 * phase byte, measured against the plain mapping of the frame), so that it never disagrees with
 * the picture phase. */
export function texturePlanes(map:Pick<PmsMapData,'polygons'>,frame:RasterFrame,scales:[number,number],
  displacement?:{du:Uint8Array;dv:Uint8Array}):Uint8Array {
  const {left,top,width:W,height:H}=frame,area=W*H,scale=1/UNITS_PER_PIXEL;
  const out=new Uint8Array(TEXTURE_PLANES*area);
  const level=(v:number)=>Math.max(0,Math.min(255,Math.round(v*TEXTURE_LEVELS)+TEXTURE_ZERO));
  for(let c=0;c<4;c++)out.fill(level(PLAIN_SLOPES[c]),c*area,(c+1)*area);
  const owned=new Uint8Array(area);
  const phase=(t:number)=>Math.round((t-Math.floor(t))*256)&255;
  const draw=(p:PmsPolygon)=>{
    const j=textureJacobian(p);
    if(!j)return;
    const values=[level(j[0]*scales[0]),level(j[1]*scales[0]),level(j[2]*scales[1]),level(j[3]*scales[1])];
    const [a,b,c]=p.vertices;
    if(![a.u,a.v].every(Number.isFinite))return;
    const ax=(a.x-left)*scale,ay=(a.y-top)*scale,bx=(b.x-left)*scale,by=(b.y-top)*scale,cx=(c.x-left)*scale,cy=(c.y-top)*scale;
    const det=(bx-ax)*(cy-ay)-(cx-ax)*(by-ay);
    if(!(Math.abs(det)>1e-9)||![ax,ay,bx,by,cx,cy].every(Number.isFinite))return;
    const A=a.color.a,B=b.color.a-A,C=c.color.a-A;
    const alphaX=(B*(cy-ay)-C*(by-ay))/det,alphaY=((bx-ax)*C-(cx-ax)*B)/det;
    // Texture coordinates per pixel instead of per world unit.
    const ux=j[0]*UNITS_PER_PIXEL,uy=j[1]*UNITS_PER_PIXEL,vx=j[2]*UNITS_PER_PIXEL,vy=j[3]*UNITS_PER_PIXEL;
    // The plain mapping of the frame advances by this much per pixel.
    const plainX=UNITS_PER_PIXEL/scales[0],plainY=UNITS_PER_PIXEL/scales[1];
    const y0=Math.max(0,Math.ceil(Math.min(ay,by,cy)-.5)),y1=Math.min(H-1,Math.floor(Math.max(ay,by,cy)-.5));
    for(let row=y0;row<=y1;row++){
      const y=row+.5;
      const ab=(ay>y)!==(by>y),bc=(by>y)!==(cy>y);
      if(!ab&&!bc)continue;
      const s=ab?ax+(bx-ax)*(y-ay)/(by-ay):cx+(ax-cx)*(y-cy)/(ay-cy);
      const t=bc?bx+(cx-bx)*(y-by)/(cy-by):cx+(ax-cx)*(y-cy)/(ay-cy);
      // The same half-open span as the raster, so both agree on who owns a pixel.
      const start=Math.max(0,Math.ceil(Math.min(s,t)-.5)),stop=Math.min(W-1,Math.ceil(Math.max(s,t)-.5)-1);
      const dx=start+.5-ax,dy=y-ay;
      let alpha=A+alphaX*dx+alphaY*dy,u=a.u+ux*dx+uy*dy,v=a.v+vx*dx+vy*dy;
      for(let x=start,i=row*W+start;x<=stop;x++,i++,alpha+=alphaX,u+=ux,v+=vx){
        const visible=alpha>=VISIBLE_ALPHA;
        if(!visible&&owned[i])continue;
        out[i]=values[0];out[i+area]=values[1];out[i+2*area]=values[2];out[i+3*area]=values[3];
        out[i+4*area]=phase(u);out[i+5*area]=phase(v);
        if(displacement){displacement.du[i]=phase(u-(x+.5)*plainX);displacement.dv[i]=phase(v-y*plainY);}
        if(visible)owned[i]=1;
      }
    }
  };
  // The order in which the game draws: background polygons first.
  for(const p of map.polygons)if(backgroundType(p.polyType))draw(p);
  for(const p of map.polygons)if(!backgroundType(p.polyType))draw(p);
  return out;
}
