/** A map as the dense planes the Map AI learns from and draws: what collides where, what colour
 * the polygons show and how their texture is displaced. The same code measures library maps for
 * training and example maps for "more like this", so both sides always agree on the format. */
import type { PmsMapData, PmsPolygon } from '../pmsParser';

export const UNITS_PER_PIXEL=4;
/** One cell of the autoencoder's latent grid covers 8 × 8 pixels. */
export const CELL_PIXELS=8;
export const CELL_UNITS=CELL_PIXELS*UNITS_PER_PIXEL;
/** Empty cells kept around the polygons, so no map touches the border of its raster. */
export const MARGIN_CELLS=2;
export const PLANES=['kind','decor','cover','red','green','blue','alpha','du','dv'] as const;
export const PLANE_COUNT=PLANES.length;
export const PLANE=Object.fromEntries(PLANES.map((name,i)=>[name,i])) as Record<typeof PLANES[number],number>;
/** `kind` is 0 for air and polyType + 1 for the last polygon that players, bullets or flags can
 * touch. The three purely visual types live in `decor` instead, because they overlap the others. */
export const KIND_COUNT=25;
export const DECOR_FRONT=1, DECOR_BACK=2, DECOR_FADE=4;
/** Largest raster in pixels: 16 384 units on one side, 67 million square units in all. Trenchwars
 * fronts need the long side. The 2 % of library maps beyond these limits are left out of training. */
export const MAX_RASTER_SIDE=4096, MAX_RASTER_PIXELS=4_200_000;

export const visualType=(polyType:number)=>polyType===3||polyType===24||polyType===25;
export const backgroundType=(polyType:number)=>polyType===24||polyType===25;

export interface RasterFrame {
  /** World position of the top left corner, a multiple of CELL_UNITS. */
  left:number; top:number;
  /** Size in pixels, multiples of CELL_PIXELS. */
  width:number; height:number;
}
export interface MapRaster extends RasterFrame {
  /** PLANE_COUNT planes of width × height bytes, one after another. */
  planes:Uint8Array;
  /** World units per repeat of the texture along x in the map's usual mapping. */
  uvScale:number;
  /** The same along y, when it differs. */
  uvScaleY?:number;
  /** Where that usual mapping starts, in repeats. `du` and `dv` are measured against it, so a map
   * with one plain mapping has zero displacement everywhere. Absent means [0, 0]. */
  uvOffset?:[number,number];
}

export function rasterFrame(bounds:{left:number;top:number;right:number;bottom:number}):RasterFrame|undefined {
  const {left,top,right,bottom}=bounds;
  if(![left,top,right,bottom].every(Number.isFinite)||!(right>left)||!(bottom>top))return;
  const x0=(Math.floor(left/CELL_UNITS)-MARGIN_CELLS)*CELL_UNITS,y0=(Math.floor(top/CELL_UNITS)-MARGIN_CELLS)*CELL_UNITS;
  const cols=Math.ceil((right-x0)/CELL_UNITS)+MARGIN_CELLS,rows=Math.ceil((bottom-y0)/CELL_UNITS)+MARGIN_CELLS;
  const width=cols*CELL_PIXELS,height=rows*CELL_PIXELS;
  if(width>MAX_RASTER_SIDE||height>MAX_RASTER_SIDE||width*height>MAX_RASTER_PIXELS)return;
  return {left:x0,top:y0,width,height};
}

/** Texture coordinates per world unit of one polygon: [du/dx, du/dy, dv/dx, dv/dy], or undefined for a sliver. */
export function textureJacobian(p:PmsPolygon):[number,number,number,number]|undefined {
  const [a,b,c]=p.vertices;
  const x1=b.x-a.x,y1=b.y-a.y,x2=c.x-a.x,y2=c.y-a.y,det=x1*y2-x2*y1;
  if(!(Math.abs(det)>1e-3))return;
  const u1=b.u-a.u,u2=c.u-a.u,v1=b.v-a.v,v2=c.v-a.v;
  const j:[number,number,number,number]=[(u1*y2-u2*y1)/det,(u2*x1-u1*x2)/det,(v1*y2-v2*y1)/det,(v2*x1-v1*x2)/det];
  return j.every(Number.isFinite)?j:undefined;
}

/** World units per texture repeat along x and along y in the mapping most of the map's area uses.
 * Stretched polygons are measured against it. A common editor default stretches the texture
 * slightly (128 by 150 units), which one number cannot describe. */
export function textureScales(map:Pick<PmsMapData,'polygons'>):[number,number] {
  const rows:[number,number,number][]=[];
  let total=0;
  for(const p of map.polygons){
    const j=textureJacobian(p);
    if(!j)continue;
    const [a,b,c]=p.vertices;
    const area=Math.abs((b.x-a.x)*(c.y-a.y)-(c.x-a.x)*(b.y-a.y))/2;
    if(!(area>0)||!(Math.abs(j[0])>0)||!(Math.abs(j[3])>0))continue;
    rows.push([Math.abs(j[0]),Math.abs(j[3]),area]);
    total+=area;
  }
  const median=(axis:0|1)=>{
    if(!rows.length)return 128;
    const sorted=[...rows].sort((x,y)=>x[axis]-y[axis]);
    let seen=0;
    for(const row of sorted){
      seen+=row[2];
      if(seen>=total/2)return Math.max(16,Math.min(2048,1/row[axis]));
    }
    return 128;
  };
  return [median(0),median(1)];
}

const POPCOUNT=Uint8Array.from({length:16},(_,i)=>(i&1)+(i>>1&1)+(i>>2&1)+(i>>3&1));

/** The most common value of a displacement plane among painted pixels, 0–255. */
export function commonPhase(plane:Uint8Array,painted:Uint8Array) {
  const counts=new Float64Array(256);
  for(let i=0;i<plane.length;i++)if(painted[i])counts[plane[i]]++;
  let best=0,most=-1;
  // Rounding splits one true value over two neighbouring levels: judge three levels together.
  for(let v=0;v<256;v++){
    const n=counts[v]*2+counts[(v+1)&255]+counts[(v+255)&255];
    if(n>most){most=n;best=v;}
  }
  return most>0?best:0;
}

/** Both texture scales of a raster, [along x, along y]. */
export const rasterScales=(raster:Pick<MapRaster,'uvScale'|'uvScaleY'>):[number,number]=>[raster.uvScale,raster.uvScaleY??raster.uvScale];

/** `scales` is the usual texture mapping to measure displacement against: one number for both axes
 * or [along x, along y]. By default it is measured from the map. */
export function rasteriseMap(map:PmsMapData,frame=rasterFrame(map.polyBounds),scales:number|[number,number]=textureScales(map),
  uvOffset?:[number,number]):MapRaster|undefined {
  if(!frame)return;
  const [uvScale,uvScaleY]=typeof scales==='number'?[scales,scales]:scales;
  const {left,top,width:W,height:H}=frame,area=W*H;
  const planes=new Uint8Array(PLANE_COUNT*area);
  const kind=planes.subarray(0,area),decor=planes.subarray(area,2*area);
  const du=planes.subarray(PLANE.du*area,(PLANE.du+1)*area),dv=planes.subarray(PLANE.dv*area,(PLANE.dv+1)*area);
  // Premultiplied colour, composited in the order the game draws polygons.
  const colour=new Float32Array(4*area);
  const samples=new Uint16Array(area);
  const scale=1/UNITS_PER_PIXEL,repeat=1/uvScale,repeatY=1/uvScaleY;

  const draw=(p:PmsPolygon)=>{
    const [a,b,c]=p.vertices;
    const ax=(a.x-left)*scale,ay=(a.y-top)*scale,bx=(b.x-left)*scale,by=(b.y-top)*scale,cx=(c.x-left)*scale,cy=(c.y-top)*scale;
    const det=(bx-ax)*(cy-ay)-(cx-ax)*(by-ay);
    if(!(Math.abs(det)>1e-9)||![ax,ay,bx,by,cx,cy].every(Number.isFinite))return;
    const visual=visualType(p.polyType);
    const bit=p.polyType===3?DECOR_FRONT:p.polyType===24?DECOR_BACK:p.polyType===25?DECOR_FADE:0;
    const type=p.polyType>=0&&p.polyType<KIND_COUNT-1?p.polyType+1:1;
    // Gradients of a vertex attribute across the triangle, in pixels.
    const gx=(vb:number,vc:number)=>(vb*(cy-ay)-vc*(by-ay))/det,gy=(vb:number,vc:number)=>((bx-ax)*vc-(cx-ax)*vb)/det;
    const A=a.color,B=b.color,C=c.color;
    const rx=gx(B.r-A.r,C.r-A.r),ry=gy(B.r-A.r,C.r-A.r),gxg=gx(B.g-A.g,C.g-A.g),gyg=gy(B.g-A.g,C.g-A.g);
    const bxb=gx(B.b-A.b,C.b-A.b),byb=gy(B.b-A.b,C.b-A.b),axa=gx(B.a-A.a,C.a-A.a),aya=gy(B.a-A.a,C.a-A.a);
    const opaque=A.a===255&&B.a===255&&C.a===255;
    // Displacement of the texture against the usual mapping, in repeats.
    const ua=a.u-a.x*repeat,ub=b.u-b.x*repeat,uc=c.u-c.x*repeat,va=a.v-a.y*repeatY,vb=b.v-b.y*repeatY,vc=c.v-c.y*repeatY;
    const ux=gx(ub-ua,uc-ua),uy=gy(ub-ua,uc-ua),vx=gx(vb-va,vc-va),vy=gy(vb-va,vc-va);
    const mapped=[ua,ub,uc,va,vb,vc].every(Number.isFinite);
    const y0=Math.max(0,Math.ceil(Math.min(ay,by,cy)-.5)),y1=Math.min(H-1,Math.floor(Math.max(ay,by,cy)-.5));
    for(let row=y0;row<=y1;row++){
      const y=row+.5;
      const ab=(ay>y)!==(by>y),bc=(by>y)!==(cy>y);
      if(!ab&&!bc)continue;
      const u=ab?ax+(bx-ax)*(y-ay)/(by-ay):cx+(ax-cx)*(y-cy)/(ay-cy);
      const v=bc?bx+(cx-bx)*(y-by)/(cy-by):cx+(ax-cx)*(y-cy)/(ay-cy);
      // Half-open span: a pixel centre exactly on an edge shared by two triangles is drawn once.
      const start=Math.max(0,Math.ceil(Math.min(u,v)-.5)),stop=Math.min(W-1,Math.ceil(Math.max(u,v)-.5)-1);
      const dx=start+.5-ax,dy=y-ay;
      let r=A.r+rx*dx+ry*dy,g=A.g+gxg*dx+gyg*dy,bl=A.b+bxb*dx+byb*dy,al=A.a+axa*dx+aya*dy;
      let su=ua+ux*dx+uy*dy,sv=va+vx*dx+vy*dy;
      for(let x=start,i=row*W+start;x<=stop;x++,i++){
        if(visual)decor[i]|=bit;else kind[i]=type;
        const k=4*i;
        if(opaque){colour[k]=r;colour[k+1]=g;colour[k+2]=bl;colour[k+3]=255;}
        else{
          const t=Math.max(0,Math.min(1,al/255)),keep=1-t;
          colour[k]=r*t+colour[k]*keep;colour[k+1]=g*t+colour[k+1]*keep;colour[k+2]=bl*t+colour[k+2]*keep;
          colour[k+3]=255*t+colour[k+3]*keep;
        }
        if(mapped){du[i]=Math.round((su-Math.floor(su))*256)&255;dv[i]=Math.round((sv-Math.floor(sv))*256)&255;}
        r+=rx;g+=gxg;bl+=bxb;al+=axa;su+=ux;sv+=vx;
      }
    }
    if(visual)return;
    // Sixteen samples per pixel, so the surface can be traced finer than the pixel grid.
    const s0=Math.max(0,Math.ceil(Math.min(ay,by,cy)*4-.5)),s1=Math.min(4*H-1,Math.floor(Math.max(ay,by,cy)*4-.5));
    for(let sub=s0;sub<=s1;sub++){
      const y=(sub+.5)/4;
      const ab=(ay>y)!==(by>y),bc=(by>y)!==(cy>y);
      if(!ab&&!bc)continue;
      const u=ab?ax+(bx-ax)*(y-ay)/(by-ay):cx+(ax-cx)*(y-cy)/(ay-cy);
      const v=bc?bx+(cx-bx)*(y-by)/(cy-by):cx+(ax-cx)*(y-cy)/(ay-cy);
      const c0=Math.max(0,Math.ceil(Math.min(u,v)*4-.5)),c1=Math.min(4*W-1,Math.ceil(Math.max(u,v)*4-.5)-1);
      if(c1<c0)continue;
      const shift=4*(sub&3),line=(sub>>2)*W,p0=c0>>2,p1=c1>>2;
      if(p0===p1)samples[line+p0]|=((15<<(c0&3))&(15>>(3-(c1&3)))&15)<<shift;
      else{
        samples[line+p0]|=((15<<(c0&3))&15)<<shift;
        const full=15<<shift;
        for(let x=p0+1;x<p1;x++)samples[line+x]|=full;
        samples[line+p1]|=(15>>(3-(c1&3)))<<shift;
      }
    }
  };
  // Background polygons are drawn first, then everything else in file order.
  for(const p of map.polygons)if(backgroundType(p.polyType))draw(p);
  for(const p of map.polygons)if(!backgroundType(p.polyType))draw(p);

  const cover=planes.subarray(PLANE.cover*area,(PLANE.cover+1)*area);
  const red=PLANE.red*area,green=PLANE.green*area,blue=PLANE.blue*area,alpha=PLANE.alpha*area;
  for(let i=0;i<area;i++){
    const m=samples[i];
    if(m)cover[i]=Math.round((POPCOUNT[m&15]+POPCOUNT[m>>4&15]+POPCOUNT[m>>8&15]+POPCOUNT[m>>12])*255/16);
    const k=4*i;
    if(colour[k+3]>0){
      planes[red+i]=Math.max(0,Math.min(255,Math.round(colour[k])));
      planes[green+i]=Math.max(0,Math.min(255,Math.round(colour[k+1])));
      planes[blue+i]=Math.max(0,Math.min(255,Math.round(colour[k+2])));
      planes[alpha+i]=Math.max(0,Math.min(255,Math.round(colour[k+3])));
    }
  }
  // Measure the displacement against the mapping most of the map uses, not against the origin.
  const painted=planes.subarray(alpha,alpha+area);
  const shift=uvOffset?uvOffset.map(v=>Math.round((v-Math.floor(v))*256)&255):[commonPhase(du,painted),commonPhase(dv,painted)];
  for(let i=0;i<area;i++)if(painted[i]){du[i]=(du[i]-shift[0])&255;dv[i]=(dv[i]-shift[1])&255;}
  return {...frame,planes,uvScale,...(uvScaleY!==uvScale?{uvScaleY}:{}),uvOffset:uvOffset??[shift[0]/256,shift[1]/256]};
}

/** Everything of a map that is a list instead of a picture. */
export interface MapObjects {
  /** [team, x, y] of every active spawn point, flag and pickup. */
  spawns:[number,number,number][];
  /** [x, y, diameter] */
  colliders:[number,number,number][];
  /** `index` is the position in the map's own list of props. */
  props:{index:number;file:string;x:number;y:number;rotation:number;scaleX:number;scaleY:number;alpha:number;
    colour:[number,number,number];level:number;width:number;height:number}[];
  globals:{texture:string;uvScaleX:number;uvScaleY:number;skyTop:[number,number,number];
    skyBottom:[number,number,number];weather:number;steps:number;jet:number;grenades:number;medikits:number};
}

export function mapObjects(map:PmsMapData,scales=textureScales(map)):MapObjects {
  const round=(n:number)=>Math.round(n*100)/100;
  const props:MapObjects['props']=[];
  for(const [index,p] of map.props.entries()){
    const def=map.scenery[p.style-1];
    if(!p.active||!def||![p.x,p.y,p.rotation,p.scaleX,p.scaleY].every(Number.isFinite))continue;
    props.push({index,file:def.filename,x:round(p.x),y:round(p.y),rotation:Math.round(p.rotation*1e4)/1e4,
      scaleX:Math.round(p.scaleX*1e3)/1e3,scaleY:Math.round(p.scaleY*1e3)/1e3,alpha:p.alpha,
      colour:[p.color.r,p.color.g,p.color.b],level:p.level,width:p.width,height:p.height});
  }
  return {
    spawns:map.spawnpoints.filter(s=>s.active&&Number.isFinite(s.x)&&Number.isFinite(s.y)).map(s=>[s.team,round(s.x),round(s.y)]),
    colliders:map.colliders.filter(c=>c.active&&Number.isFinite(c.x)&&Number.isFinite(c.y)).map(c=>[round(c.x),round(c.y),round(c.radius)]),
    props,
    globals:{texture:map.texture,uvScaleX:Math.round(scales[0]*100)/100,uvScaleY:Math.round(scales[1]*100)/100,
      skyTop:[map.bgColorTop.r,map.bgColorTop.g,map.bgColorTop.b],skyBottom:[map.bgColorBtm.r,map.bgColorBtm.g,map.bgColorBtm.b],
      weather:map.weather,steps:map.steps,jet:map.startJet,grenades:map.grenadePacks,medikits:map.medikits},
  };
}
