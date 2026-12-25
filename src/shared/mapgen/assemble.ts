/** From what the Map AI drew to a map the game loads: polygons from the planes, spawn points from
 * the marker peaks, scenery and globals from the objects list. Nothing here decides how a map
 * looks. It only converts, and keeps the map inside the limits of the file format. */
import { compileMapSectors, computeMapBounds } from '../pmsCompiler';
import {
  computePropCorners, serializePms, soldatCrc32, SOLDAT_MAP_LIMITS,
  type PmsCollider, type PmsMapData, type PmsPolygon, type PmsProp, type PmsSceneryDef, type PmsSpawnpoint,
} from '../pmsParser';
import { PLANE, PLANE_COUNT, UNITS_PER_PIXEL, visualType, type MapRaster, type RasterFrame } from './raster';
import { DRAWN_PLANE_COUNT, TEXTURE_PLANE_AT } from './datasetPlanes';
import { DRAWN_TEXTURE_PLANES, bentPlainGround, drawnTextureField, smearedGround, textureDisplacement, type TextureShift } from './textureLayout';
import { frameOffset, texturePlanes } from './texturePlanes';
import { vectorisePlanes, type VectoriseReport } from './vectorise';
import { groundField, solidPixels, type Side } from './surface';
import { groundColour, lightFactor, relight, type MapLight } from './light';
import { placeProp, propPose, type PropPose } from './propPose';

interface Picture {
  file:string; scaleX:number; scaleY:number; alpha:number;
  colour:[number,number,number]; level:number;
  /** Base on floor, head on ceiling, open air, base on wall or ceiling, head on wall,
   * over ground or near ground. Earlier networks use only the first three. */
  support:number;
  /** The size library maps store for this picture. The game draws a prop at the stored size,
   * which need not be the pixel size of the file on disk (HD replacements are larger). */
  width?:number; height?:number;
}
/** Version 4 names the middle of a whole edge as its anchor. Version 5 names a visible end
 * or centre and leaves the corner and stored rotation to the assembler. */
export type DrawnProp=Picture&({
  x:number; y:number; rotation:number; anchor?:[number,number]; at?:never;
}|{
  at:[number,number]; frame:'surface'|'world'; turn:number; box:[number,number,number,number];
  opacity:number; collider?:[number,number,number];
});
export interface DrawnGlobals {
  texture:string|null; uvScaleX:number; uvScaleY:number; skyTop:[number,number,number]; skyBottom:[number,number,number];
  weather:number; steps:number; jet:number; grenades:number; medikits:number;
  /** Where the plain mapping of the map starts, in repeats, counted from the plain mapping of the
   * frame (datasetPlanes.ts). Absent means it starts at the corner of the frame. */
  uvOffsetX?:number; uvOffsetY?:number;
}
/** One map as the worker returns it. `planes` holds the nine planes of a raster, then where
 * scenery covers the picture, then the drawn texture field (see datasetPlanes.ts). A map without
 * the last part gets a plain texture. */
export interface DrawnMap {
  left:number; top:number; width:number; height:number;
  planes:Uint8Array;
  spawns:[number,number,number][];
  props:DrawnProp[];
  colliders:[number,number,number][];
  globals:DrawnGlobals|null;
}
type DrawnPlanes=Pick<DrawnMap,'left'|'top'|'width'|'height'|'planes'>;
export interface AssembleOptions {
  maxPolygons?:number;
  /** Few polygons, for a map that is worked on by hand. */
  byHand?:boolean;
  /** Pixel size of a scenery picture on this computer, or undefined when the file is not there. */
  pictureSize:(file:string)=>{width:number;height:number}|undefined;
  /** False when the texture file is not on this computer. */
  hasTexture?:(file:string)=>boolean;
  /** True for a scenery picture that stays out of generated maps. Such props are left out. */
  barred?:(file:string)=>boolean;
  /** Trace repairs back to individual props in the library round trip. */
  omitted?:(prop:DrawnProp,reason:'unsupported'|'undrawn'|'covering')=>void;
  /** Coverage at the final pose, in bytes. Undefined when too little is in the frame. */
  coverage?:(prop:DrawnProp,mean:number|undefined,pose:PropPose)=>void;
  /** How bright the ground of such a map is at least. A darker drawing gets lighter colours. */
  light?:MapLight;
}
export interface AssembleReport extends VectoriseReport {
  /** Players' start points, Alpha and Bravo flags (0 to 2), the yellow flag of Hold the Flag (0 or
   * 1), and kits, bonuses and guns to pick up. */
  starts:number; flags:number; yellowFlags:number; pickups:number;
  props:number; scenery:number; colliders:number;
  /** Props whose picture is not on this computer. They are left out. */
  missingPictures:number;
  /** Props left out because their picture stays out of generated maps. */
  barredProps:number;
  /** Props that were to stand on a floor or hang under a ceiling and found none within reach. They
   * are left out: a tree in mid-air or sunk into rock is worse than no tree. */
  unsupportedProps:number;
  /** Free props without enough drawn scenery on their layer. Absent in older reports. */
  undrawnProps?:number;
  /** Opaque props in front of everything that would lie over too much of the map's ground. They
   * are left out. */
  coveringProps:number;
  movedSpawns:number; droppedSpawns:number;
  texture:string;
  /** How strongly the texture is bent (0 plain) and the share of ground where the picture was placed on purpose. */
  textureBend:number; texturePlaced:number;
  /** Share of the ground drawn with a plain texture that ends up with a bent one. */
  plainBent:number;
  /** Share of the ground on which the finished polygons pull the texture into stripes. */
  smeared:number;
  /** What the colours of the polygons were multiplied by to suit the texture. Absent when they stay as drawn. */
  light?:number;
}

/** Alpha, Bravo and the yellow flag: a map has one of each at most. */
const FLAG_TEAMS=new Set([5,6,14]);
/** Free air a start needs above the place it is lifted to, in world units. */
const HEADROOM=6;
/** How far a prop that stands or hangs may be moved to meet its surface, in world units: one
 * position cell of the objects network. That is as closely as the network knows the place after a
 * short training; with a reach of 28 units three props in ten found no surface. */
const SNAP_REACH=64;
/** The side of the outline an attached prop of vocabulary version 5 is set on, by its class: base on
 * a floor (0), head on a ceiling (1), base on a wall (3), base on a ceiling (4), head on a wall (5).
 * The free classes (2, 6, 7) have none. */
const SUPPORT_SIDE:Partial<Record<number,Side>>={0:'floor',1:'ceiling',3:'wall',4:'ceiling',5:'wall'};
/** How far into its surface a prop is set, in world units. Mappers sink scenery a little, so that
 * no gap shows under a tree: three units is the median of 29 000 standing and 7 500 hanging props
 * of library maps. */
const SINK=3;
/** The most of a map's ground that the box of one opaque front-layer prop may hold. Of 22 000 such
 * props in 700 library maps, 99 % lie over less than 9 % of the ground. The rest are fog and the
 * black frames some mappers put around a map: a frame written a little off blacks out the map. */
const FRONT_COVER=.1;
/** What a free prop is held to by the scenery that the drawing shows for its layer.
 *
 * A drawing has the planes of the autoencoder, and those are paler than a map's own and lose small
 * things. Of 87 library maps passed through it (roundtrip-objects.ts with a folder written by
 * reconstruct.py), a free prop finds a tenth of what it paints itself over its visible quad in
 * 98.4 % of the props of 160 units and more (the root of the quad's area), in 96.9 % from 64 to
 * 160 units, in 88.6 % from 24 to 64 and in 71.3 % of the smaller ones; half of it, which a map's
 * own planes show for 99.6 %, only in 91 %, 80 %, 44 % and 33 %. With half as the limit a drawing
 * lost a quarter of its scenery, grass, crates, columns and clouds among it.
 *
 * So a prop of JUDGED_SIZE and more must find DRAWN_SHARE of its strength over its visible quad:
 * that is the panel or backdrop written beside the place the drawing has for it. A smaller one
 * must lie where the drawing shows any scenery of its layer at all, PAINTED of full strength
 * within two pixels of its middle. Those are the places the objects network is given to choose
 * from (objects.py), so this fails only where the drawing shows none of that layer at all.
 * Strips thinner than a pixel can miss every pixel after rounding and are always kept. */
const DRAWN_SHARE=.1;
const JUDGED_SIZE=64;
export const PAINTED=.04;
/** The widest collider a prop brings along, in world units. The network writes it as a share of its picture, a
 * quarter at least (collider_bin in objects.py), and on a house that is a wall nobody sees. Of 14 900 colliders on maps rated four
 * stars and more, 99 % are 32 units wide or less. */
const WIDEST_COLLIDER=32;

/** Ground of this opacity (of 255) and more is meant to be opaque: the decoder gives opacity as a
 * free number, and sky and back scenery would shine through. Nearly all ground of library maps is
 * either opaque or far below this. */
const OPAQUE=200;
/** Settle what the decoder leaves undecided. Ground that is nearly opaque becomes opaque with its
 * colour kept. A slit of air one or two pixels wide between ground and a visual polygon goes to
 * the visual polygon: a mapper lets haze overlap the ground, but a drawing has one label per
 * pixel, and the sky would show in the slit as a bright line. */
export function settle({width:w,height:h,planes}:MapRaster,shift:TextureShift=[]){
  const n=w*h,kind=planes.subarray(PLANE.kind*n,(PLANE.kind+1)*n),decor=planes.subarray(PLANE.decor*n,(PLANE.decor+1)*n);
  const alpha=planes.subarray(PLANE.alpha*n,(PLANE.alpha+1)*n);
  for(let i=0;i<n;i++)if(kind[i]&&alpha[i]>=OPAQUE&&alpha[i]<255){
    for(let c=PLANE.red*n+i;c<PLANE.alpha*n;c+=n)planes[c]=Math.min(255,Math.round(planes[c]*255/alpha[i]));
    alpha[i]=255;
  }
  const slits:[number,number][]=[];
  const look=(i:number,column:number,limit:number,step:number)=>{
    if(kind[i]||decor[i])return;
    // The nearest painted pixel on each side. With the pixel itself, the slit is their distance.
    const side=(way:number)=>{
      for(let d=1;d<=2;d++){
        const at=column+way*d;
        if(at<0||at>=limit)return;
        const j=i+way*d*step;
        if(kind[j]||decor[j])return {j,d};
      }
    };
    const a=side(-1),b=side(1);
    if(a&&b&&a.d+b.d<=3&&!kind[a.j]!==!kind[b.j])slits.push([i,kind[a.j]?b.j:a.j]);
  };
  for(let y=0,i=0;y<h;y++)for(let x=0;x<w;x++,i++){look(i,x,w,1);look(i,y,h,w);}
  // The cover stays: it belongs to the ground and carries its outline between the pixels.
  for(const [i,from] of slits){
    for(let p=0;p<PLANE_COUNT;p++)if(p!==PLANE.kind&&p!==PLANE.cover)planes[p*n+i]=planes[p*n+from];
    for(const plane of shift)plane[i]=plane[from];
  }
}

type Point=[number,number];
// Clip against one edge at a time. Pixel counts are a poor estimate of the fraction in
// the frame for strips only a pixel wide.
function clip(points:Point[],axis:0|1,edge:number,sign:number):Point[]{
  const inside:Point[]=[];
  let a=points[points.length-1];
  for(const b of points){
    const da=(a[axis]-edge)*sign,db=(b[axis]-edge)*sign;
    if((da<0)!==(db<0)){
      const t=da/(da-db);
      inside.push([a[0]+t*(b[0]-a[0]),a[1]+t*(b[1]-a[1])]);
    }
    if(db>=0)inside.push(b);
    a=b;
  }
  return inside;
}

/** Mean in bytes at pixel centres inside the visible quad, as in sceneryPlanes.ts.
 * With less than a quarter in frame, or no samples, the drawing cannot judge it. */
export function sceneryMean(drawn:DrawnPlanes,level:number,pose:PropPose):number|undefined {
  const {width,height,left,top,planes}=drawn,{head,base,right,breadth,length}=pose;
  if(!(breadth>0&&length>0))return;
  const corner=([x,y]:Point,d:number):Point=>[(x+d*right[0]-left)/UNITS_PER_PIXEL,(y+d*right[1]-top)/UNITS_PER_PIXEL];
  const half=breadth/2;
  let quad=[corner(head,-half),corner(head,half),corner(base,half),corner(base,-half)];
  if(quad.some(([x,y])=>x<0||x>width||y<0||y>height)){
    quad=clip(clip(quad,0,0,1),0,width,-1);
    quad=clip(clip(quad,1,0,1),1,height,-1);
    let twice=0;
    for(let i=0;i<quad.length;i++){
      const [x,y]=quad[i],[u,v]=quad[(i+1)%quad.length];
      twice+=x*v-y*u;
    }
    const inside=Math.abs(twice)/2*UNITS_PER_PIXEL**2;
    if(inside<breadth*length/4)return;
  }
  const ys=quad.map(p=>p[1]),y0=Math.max(0,Math.ceil(Math.min(...ys)-.5)),y1=Math.min(height-1,Math.floor(Math.max(...ys)-.5));
  const start=(PLANE_COUNT+level)*width*height;
  let sum=0,count=0;
  for(let row=y0;row<=y1;row++){
    const y=row+.5;
    let lo=Infinity,hi=-Infinity;
    for(let i=0;i<quad.length;i++){
      const [ax,ay]=quad[i],[bx,by]=quad[(i+1)%quad.length];
      if((ay>y)===(by>y))continue;
      const x=ax+(bx-ax)*(y-ay)/(by-ay);
      lo=Math.min(lo,x);hi=Math.max(hi,x);
    }
    const x0=Math.max(0,Math.ceil(lo-.5)),x1=Math.min(width-1,Math.floor(hi-.5));
    for(let x=x0,i=start+row*width+x;x<=x1;x++,i++){sum+=planes[i];count++;}
  }
  return count?sum/count:undefined;
}

/** Whether the drawing shows scenery of a layer within two pixels of a place, or nothing when the
 * place is outside the drawing. The same rule as the painted places of objects.py. */
function sceneryNear(drawn:DrawnPlanes,level:number,x:number,y:number):boolean|undefined {
  const {width,height,left,top,planes}=drawn;
  const cx=Math.floor((x-left)/UNITS_PER_PIXEL),cy=Math.floor((y-top)/UNITS_PER_PIXEL);
  if(cx<0||cy<0||cx>=width||cy>=height)return;
  const start=(PLANE_COUNT+level)*width*height;
  for(let r=Math.max(0,cy-2);r<=Math.min(height-1,cy+2);r++)for(let c=Math.max(0,cx-2);c<=Math.min(width-1,cx+2);c++)
    if(planes[start+r*width+c]>=PAINTED*255)return true;
  return false;
}

interface PlacedScenery {
  scenery:PmsSceneryDef[]; props:PmsProp[]; colliders:PmsCollider[];
  /** The index of the prop that each collider travels with, or -1. */
  owners:number[];
  left:Required<Pick<AssembleReport,'missingPictures'|'barredProps'|'unsupportedProps'|'undrawnProps'|'coveringProps'>>;
}
/** Set the written scenery on the ground of a finished map: every picture where it stands, hangs or floats, with the
 * collider that belongs to it. `kind`: the polygon kind of every pixel of the drawing's frame. */
export function placeScenery(drawn:DrawnPlanes&Pick<DrawnMap,'props'|'colliders'>,polygons:readonly PmsPolygon[],
  kind:Uint8Array,options:Pick<AssembleOptions,'pictureSize'|'barred'|'omitted'|'coverage'>):PlacedScenery {
  const {left,top,width,height}=drawn,area=width*height;
  const column=(x:number)=>Math.max(0,Math.min(width-1,Math.floor((x-left)/UNITS_PER_PIXEL)));
  const row=(y:number)=>Math.max(0,Math.min(height-1,Math.floor((y-top)/UNITS_PER_PIXEL)));
  /** The first surface within reach of a point, looking down then up: where air above meets rock
   * below (floor) or rock above meets air below (ceiling). Returns the world y of the surface. */
  const surface=(x:number,y:number,ceiling:boolean)=>{
    // Nothing to stand on beside the picture, or further above or below it than a prop may move.
    if(x<left||x>=left+width*UNITS_PER_PIXEL||y<top-SNAP_REACH||y>top+height*UNITS_PER_PIXEL+SNAP_REACH)return;
    const c=column(x),r0=row(y),reach=Math.ceil(SNAP_REACH/UNITS_PER_PIXEL);
    for(let d=0;d<=reach;d++)for(const r of d?[r0+d,r0-d]:[r0]){
      if(r<1||r>=height)continue;
      const above=kind[(r-1)*width+c]>0,here=kind[r*width+c]>0;
      if(ceiling?above&&!here:!above&&here)return top+r*UNITS_PER_PIXEL;
    }
  };

  const scenery:PmsSceneryDef[]=[],styles=new Map<string,number>();
  const props:PmsProp[]=[];
  const colliders:PmsCollider[]=drawn.colliders.slice(0,SOLDAT_MAP_LIMITS.maxColliders)
    .map(([x,y,radius],index)=>({index,active:true,x,y,radius:Math.max(8,Math.min(256,radius))}));
  const owners=colliders.map(()=>-1);
  let field:ReturnType<typeof groundField>|undefined;
  let missingPictures=0,unsupportedProps=0,undrawnProps=0,barredProps=0,coveringProps=0;
  // Ground pixels above and to the left of every pixel, so that a box is counted in four reads.
  let sums:Uint32Array|undefined;
  const groundIn=(x0:number,y0:number,x1:number,y1:number)=>{
    if(!sums){
      sums=new Uint32Array((width+1)*(height+1));
      for(let r=0;r<height;r++)for(let c=0,line=0;c<width;c++){
        line+=kind[r*width+c]>0?1:0;
        sums[(r+1)*(width+1)+c+1]=sums[r*(width+1)+c+1]+line;
      }
    }
    const c0=Math.max(0,Math.min(width,Math.floor((x0-left)/UNITS_PER_PIXEL))),c1=Math.max(c0,Math.min(width,Math.ceil((x1-left)/UNITS_PER_PIXEL)));
    const r0=Math.max(0,Math.min(height,Math.floor((y0-top)/UNITS_PER_PIXEL))),r1=Math.max(r0,Math.min(height,Math.ceil((y1-top)/UNITS_PER_PIXEL)));
    const at=(r:number,c:number)=>sums![r*(width+1)+c];
    return {inside:at(r1,c1)-at(r0,c1)-at(r1,c0)+at(r0,c0),all:at(height,width)};
  };
  for(const p of drawn.props){
    if(props.length>=SOLDAT_MAP_LIMITS.maxProps)break;
    if(options.barred?.(p.file)){barredProps++;continue;}
    const onDisk=options.pictureSize(p.file);
    if(!onDisk){missingPictures++;continue;}
    const size=p.width&&p.height&&p.width>0&&p.height>0?{width:p.width,height:p.height}:onDisk;
    let x:number,y:number,rotation:number,pose:PropPose|undefined;
    if(p.at){
      const free=p.support===2||p.support===6||p.support===7,head=p.support===1||p.support===5;
      let at=p.at,up=p.turn-Math.PI/2;
      if(!free){
        field??=groundField(solidPixels(polygons,drawn),drawn);
        // The outline of the side the class names, not the nearest of any: on a thin platform the
        // underside can be nearer than the top, and a tree written on it must not hang under it.
        const o=field.nearestOn(at[0],at[1],SUPPORT_SIDE[p.support]??'floor',SNAP_REACH);
        if(!o){
          unsupportedProps++;options.omitted?.(p,'unsupported');continue;
        }
        if(p.frame==='surface')up=Math.atan2(o.ny,o.nx)+p.turn+(head?Math.PI:0);
        at=[o.x-SINK*o.nx,o.y-SINK*o.ny];
      }
      const placed=placeProp(size,p.box,p.scaleX,p.scaleY,up,free?'centre':head?'head':'base',at);
      ({x,y,rotation}=placed);
      pose=propPose(placed,p.box);
      const judge=free&&Math.min(pose.length,pose.breadth)>=UNITS_PER_PIXEL;
      if((judge||options.coverage)&&drawn.planes.length>=TEXTURE_PLANE_AT*area){
        const mean=sceneryMean(drawn,p.level,pose);
        options.coverage?.(p,mean,pose);
        const large=Math.sqrt(pose.length*pose.breadth)>=JUDGED_SIZE;
        if(judge&&mean!==undefined&&(large?mean<DRAWN_SHARE*p.alpha*p.opacity:sceneryNear(drawn,p.level,at[0],at[1])===false)){
          undrawnProps++;options.omitted?.(p,'undrawn');continue;
        }
      }
    } else {
      ({x,y,rotation}=p);
    }
    if(!p.at&&(p.support===0||p.support===1)){
      // The network names a place near the surface it means. Close the gap to the nearest one.
      const c=computePropCorners(p.x,p.y,size.width,size.height,p.scaleX,p.scaleY,p.rotation);
      const middle=(a:number,b:number)=>({x:(c[2*a]+c[2*b])/2,y:(c[2*a+1]+c[2*b+1])/2});
      const first=middle(0,1),second=middle(3,2);
      const foot=first.y>=second.y?first:second,head=first.y>=second.y?second:first;
      const anchor=p.support===0?foot:head;
      // When the network named the place of the foot or head itself, the picture is put there at
      // the size it really has, whatever size the place in the file was worked out with.
      const meant=p.anchor?{x:p.anchor[0],y:p.anchor[1]}:anchor;
      const found=surface(meant.x,meant.y,p.support===1);
      if(found===undefined||Math.abs(found-meant.y)>SNAP_REACH){unsupportedProps++;continue;}
      x+=meant.x-anchor.x;
      y+=found-anchor.y+(p.support===0?SINK:-SINK);
    }
    if(p.level>=2&&p.alpha>=128){
      const c=computePropCorners(x,y,size.width,size.height,p.scaleX,p.scaleY,rotation);
      const xs=[c[0],c[2],c[4],c[6]],ys=[c[1],c[3],c[5],c[7]];
      const {inside,all}=groundIn(Math.min(...xs),Math.min(...ys),Math.max(...xs),Math.max(...ys));
      if(all&&inside>FRONT_COVER*all){coveringProps++;options.omitted?.(p,'covering');continue;}
    }
    let style=styles.get(p.file.toLowerCase());
    if(style===undefined){
      if(scenery.length>=SOLDAT_MAP_LIMITS.maxScenery)continue;
      scenery.push({index:scenery.length+1,filename:p.file,date:0,usedCount:0});
      style=scenery.length;
      styles.set(p.file.toLowerCase(),style);
    }
    scenery[style-1].usedCount++;
    props.push({index:props.length,active:true,style,width:size.width,height:size.height,x,y,rotation,
      scaleX:p.scaleX,scaleY:p.scaleY,alpha:Math.max(0,Math.min(255,Math.round(p.alpha))),
      color:{r:p.colour[0],g:p.colour[1],b:p.colour[2],a:255},level:Math.max(0,Math.min(2,p.level))});
    if(p.at&&p.collider&&pose&&colliders.length<SOLDAT_MAP_LIMITS.maxColliders){
      const [du,dv,ratio]=p.collider,{centre,right,down,breadth,length}=pose;
      const along=(i:number)=>centre[i]+du*breadth*right[i]+dv*length*down[i];
      const radius=ratio*Math.max(4,Math.min(breadth,length));
      colliders.push({index:colliders.length,active:true,x:along(0),y:along(1),radius:Math.max(8,Math.min(WIDEST_COLLIDER,radius))});
      owners.push(props.length-1);
    }
  }
  return {scenery,props,colliders,owners,left:{missingPictures,barredProps,unsupportedProps,undrawnProps,coveringProps}};
}

/** Set spawn points where a player can stand. `kind`: the polygon kind of every pixel of the frame. */
export function standSpawns(spawns:DrawnMap['spawns'],polygons:readonly PmsPolygon[],{left,top,width,height}:RasterFrame,kind:Uint8Array) {
  const column=(x:number)=>Math.max(0,Math.min(width-1,Math.floor((x-left)/UNITS_PER_PIXEL)));
  const row=(y:number)=>Math.max(0,Math.min(height-1,Math.floor((y-top)/UNITS_PER_PIXEL)));
  // What collides in the finished map. Vectorising repairs and simplifies the drawing, so rock can
  // end up where the planes show air (a pocket of one pixel is filled, an outline is straightened):
  // a start is tested against both.
  const rock=polygons.filter(p=>!visualType(p.polyType)).map(({vertices:[a,b,c]})=>({a,b,c,
    x0:Math.min(a.x,b.x,c.x),x1:Math.max(a.x,b.x,c.x),y0:Math.min(a.y,b.y,c.y),y1:Math.max(a.y,b.y,c.y)}));
  const covered=(x:number,y:number)=>rock.some(({a,b,c,x0,x1,y0,y1})=>{
    if(x<=x0||x>=x1||y<=y0||y>=y1)return false;
    const d1=(x-a.x)*(b.y-a.y)-(y-a.y)*(b.x-a.x),d2=(x-b.x)*(c.y-b.y)-(y-b.y)*(c.x-b.x),d3=(x-c.x)*(a.y-c.y)-(y-c.y)*(a.x-c.x);
    return d1>0&&d2>0&&d3>0||d1<0&&d2<0&&d3<0;
  });
  const solid=(x:number,y:number)=>x>=left&&y>=top&&x<left+width*UNITS_PER_PIXEL&&y<top+height*UNITS_PER_PIXEL&&
    kind[row(y)*width+column(x)]>0||covered(x,y);

  // A start inside rock would kill or trap the player. Lift it into the air above, or leave it out.
  const spawnpoints:PmsSpawnpoint[]=[];
  let movedSpawns=0,droppedSpawns=0;
  const flags=new Set<number>();
  for(const [team,drawnX,drawnY] of spawns){
    if(spawnpoints.length>=SOLDAT_MAP_LIMITS.maxSpawnpoints)break;
    if(FLAG_TEAMS.has(team)){
      if(flags.has(team))continue;
      flags.add(team);
    }
    // The file stores whole units: test the place the start will really have.
    const x=Math.round(drawnX),rawY=Math.round(drawnY);
    let y=rawY;
    if(solid(x,y)){
      let lifted=false;
      for(let up=UNITS_PER_PIXEL;up<=72;up+=UNITS_PER_PIXEL){
        // Free where the start lands as well: a thin gap under a ceiling is no place to stand.
        if(solid(x,rawY-up)||solid(x,rawY-up-HEADROOM))continue;
        y=rawY-up-HEADROOM;lifted=true;break;
      }
      if(!lifted){droppedSpawns++;if(FLAG_TEAMS.has(team))flags.delete(team);continue;}
      movedSpawns++;
    }
    spawnpoints.push({index:spawnpoints.length,active:true,x,y,team});
  }
  return {spawnpoints,movedSpawns,droppedSpawns};
}

export function assembleMap(drawn:DrawnMap,options:AssembleOptions):{map:PmsMapData;report:AssembleReport} {
  const {left,top,width,height}=drawn,area=width*height;
  if(drawn.planes.length<PLANE_COUNT*area)throw Error('Incomplete planes');
  const globals=drawn.globals;
  const scales:[number,number]=[globals?.uvScaleX??128,globals?.uvScaleY??128];
  const corner=frameOffset({left,top},scales);
  const raster:MapRaster={left,top,width,height,planes:drawn.planes.subarray(0,PLANE_COUNT*area),
    uvScale:scales[0],uvScaleY:scales[1],uvOffset:[corner[0]+(globals?.uvOffsetX??0),corner[1]+(globals?.uvOffsetY??0)]};
  const at=TEXTURE_PLANE_AT*area;
  const drawnTexture=drawn.planes.length>=DRAWN_PLANE_COUNT*area?
    drawnTextureField(drawn.planes.subarray(at,at+DRAWN_TEXTURE_PLANES*area),width,height):undefined;
  const layout=drawnTexture&&textureDisplacement(raster,drawnTexture);
  settle(raster,layout?.shift);
  const {polygons,report}=vectorisePlanes(raster,{maxPolygons:options.maxPolygons,byHand:options.byHand,shift:layout?.shift});
  const kind=raster.planes.subarray(PLANE.kind*area,(PLANE.kind+1)*area);
  const {spawnpoints,movedSpawns,droppedSpawns}=standSpawns(drawn.spawns,polygons,drawn,kind);

  const placed=placeScenery(drawn,polygons,kind,options);
  const {scenery,props,colliders}=placed;

  const texture=globals?.texture&&(options.hasTexture?.(globals.texture)??true)?globals.texture:'default.bmp';
  const tone=options.light?.texture(texture),seen=tone&&groundColour({polygons}),light=seen?lightFactor(seen,tone,options.light!.least):1;
  if(light!==1)relight({polygons},light);
  const sectors=compileMapSectors(polygons,{sectorsNum:25});
  const bounds=computeMapBounds({polygons,props,scenery,spawnpoints});
  const sky=(c:[number,number,number]|undefined,fallback:[number,number,number])=>{
    const [r,g,b]=c??fallback;
    return {r,g,b,a:255};
  };
  const jet=Math.max(0,Math.round(globals?.jet??120));
  const map:PmsMapData={
    version:11,mapName:'Soldat Map Studio AI',texture:texture.slice(0,24),
    bgColorTop:sky(globals?.skyTop,[40,60,90]),bgColorBtm:sky(globals?.skyBottom,[110,130,150]),
    startJet:jet,startJetGame:Math.floor(119*jet/100),
    grenadePacks:Math.max(0,Math.min(255,globals?.grenades??3)),medikits:Math.max(0,Math.min(255,globals?.medikits??3)),
    weather:Math.max(0,Math.min(3,globals?.weather??0)),steps:Math.max(0,Math.min(2,globals?.steps??0)),
    randomId:0,
    sectorsDivision:sectors.sectorsDivision,sectorsNum:sectors.sectorsNum,sectorsPolys:sectors.sectorsPolys,
    polygons,props,scenery,colliders,spawnpoints,waypoints:[],
    polyBounds:bounds.polyBounds,fullBounds:bounds.fullBounds,crc32:0,parseWarnings:[],
  };
  // The same drawing gives the same file, byte for byte: the map's id comes from its content.
  map.randomId=soldatCrc32(serializePms(map))&0x7fffffff;
  map.crc32=soldatCrc32(serializePms(map));
  const starts=spawnpoints.filter(s=>s.team<=4).length,has=(team:number)=>spawnpoints.some(s=>s.team===team);
  const made=drawnTexture&&texturePlanes({polygons},raster,scales);
  return {map,report:{...report,starts,flags:[5,6].filter(has).length,yellowFlags:has(14)?1:0,
    pickups:spawnpoints.filter(s=>s.team>=7&&s.team!==14).length,
    props:props.length,scenery:scenery.length,
    colliders:colliders.length,...placed.left,movedSpawns,droppedSpawns,texture,
    textureBend:Math.round((layout?.strength??0)*1000)/1000,texturePlaced:Math.round((layout?.anchored??0)*100)/100,
    plainBent:made?Math.round(bentPlainGround(made,raster,drawnTexture!)*1000)/1000:0,
    smeared:made?Math.round(smearedGround(made,raster)*1000)/1000:0,...(light===1?{}:{light:Math.round(light*100)/100})}};
}
