/** "Draw this part again": what the Map AI drew for a part of a map takes the place of what was there. Everything
 * outside the part stays as the mapper made it: polygons that reach into the part are cut at its outline, and
 * the new ground gets the same corners there, with the colour and the place of the texture they have in the old one. */
import C from 'clipper-lib';
import type { HalvesMirror } from '../mirrorAxis';
import { compileMapSectors, computeMapBounds, ensureSceneryEntry, mirrorCollider, mirrorPolygon, mirrorProp, mirrorSpawn, rebuildPolygonGeometry,
  swapTeamSpawnType } from '../pmsCompiler';
import { closestOnSegment, pointInRing, pointInTriInclusive } from '../polygonGeometry';
import { computePropCorners, SOLDAT_MAP_LIMITS, type PmsCollider, type PmsMapData, type PmsPolygon, type PmsProp, type PmsSpawnpoint } from '../pmsParser';
import { placeScenery, settle, standSpawns, type AssembleOptions, type AssembleReport, type DrawnMap, type DrawnProp } from './assemble';
import { cross, isSolid, labelOf, type Point, type Region } from './contours';
import { datasetPlanes, DRAWN_PLANE_COUNT, TEXTURE_PLANE_AT } from './datasetPlanes';
import { triangulate } from './mesh';
import { CELL_PIXELS, DECOR_BACK, DECOR_FADE, DECOR_FRONT, PLANE, PLANE_COUNT, UNITS_PER_PIXEL as U, backgroundType, textureScales, visualType,
  type MapRaster, type RasterFrame } from './raster';
import { groundField, solidPixels } from './surface';
import { drawnTextureField, textureDisplacement } from './textureLayout';
import { frameOffset, TEXTURE_LEVELS, TEXTURE_ZERO } from './texturePlanes';
import { vectorisePlanes, type VectoriseReport } from './vectorise';

/** What the worker drew for a part (worker.py, redraw): the planes of the whole frame, of which only the part is read,
 * and the scenery, colliders and spawn points inside it. */
export type DrawnPart=Pick<DrawnMap,'planes'|'props'|'colliders'|'spawns'>;
export interface RedrawReport extends VectoriseReport,
  Pick<AssembleReport,'missingPictures'|'barredProps'|'unsupportedProps'|'undrawnProps'|'coveringProps'|'movedSpawns'|'droppedSpawns'> {
  /** Polygons of the map that lay in the part, and those that were cut at its outline. */
  removed:number; cut:number;
  props:number; colliders:number; starts:number;
}
/** What stays as it is although it lies in the part: groups by their ids, levels of scenery, teams of spawn points, colliders.
 * Nothing new is put on a locked level either, and no collider when those are locked. */
export interface PartLocks { groups:readonly number[]; levels:readonly number[]; teams:readonly number[]; colliders:boolean }
const NO_LOCKS:PartLocks={groups:[],levels:[],teams:[],colliders:false};
type Placed={group?:number};
/** Of the things in the part that are no ground, whether one is drawn again. */
const givesWay=(part:readonly Point[],{groups,levels,teams,colliders}:PartLocks)=>{
  const free=({group}:Placed)=>group===undefined||!groups.includes(group),inside=(p:Point)=>pointInRing(p.x,p.y,part);
  return {prop:(p:PmsProp)=>p.active&&free(p)&&!levels.includes(p.level)&&propInPart(p,part),
    spawn:(s:PmsSpawnpoint)=>s.active&&free(s)&&!teams.includes(s.team)&&inside(s),
    collider:(c:PmsCollider)=>c.active&&free(c)&&!colliders&&inside(c)};
};

/** Within this distance of the outline of the part, in world units, the drawing gives way to the old ground: its
 * outlines, colours and texture then reach the border where the old ones do. */
const BAND=48;
/** Pixels around the part that take part in tracing it and in laying its texture. */
const AROUND=2*CELL_PIXELS;
/** How far along the border an outline of the drawing may be led to the corner of the old ground it goes on from. One that
 * reaches the border at a flat angle and is three units off can miss it by this much. */
const REACH=40;
/** Levels of colour (of 255) by which the border may be off between two corners. */
const BEND=6;
/** New ground that touches nothing and covers less than this, in square units, about what the game draws of a soldier, is left out. */
const CRUMB=300;
/** Clipper counts in whole numbers: steps per world unit. The mesh works on sixteenths. */
const STEPS=1024;
const snap=(n:number)=>Math.round(n*16)/16;
const step=({x,y}:Point):C.IntPoint=>({X:Math.round(x*STEPS),Y:Math.round(y*STEPS)});
const place=({X,Y}:C.IntPoint):Point=>({x:snap(X/STEPS),y:snap(Y/STEPS)});
const ringArea=(r:readonly Point[])=>r.reduce((sum,p,i)=>{const q=r[(i+1)%r.length];return sum+p.x*q.y-p.y*q.x;},0)/2;
const area=(shapes:C.ExPolygons)=>shapes.reduce((sum,{outer,holes})=>
  sum+Math.abs(C.Clipper.Area(outer))-holes.reduce((all,hole)=>all+Math.abs(C.Clipper.Area(hole)),0),0)/STEPS/STEPS;

/** The outline of a part as the join uses it: on the grid of the mesh, one simple ring that runs the way of the outlines of ground.
 * A lasso that crosses itself keeps its largest loop. `frame`: nothing is drawn outside it. */
export function partOutline(points:readonly Point[],{left,top,width,height}:RasterFrame):Point[] {
  const right=left+width*U,bottom=top+height*U,clipper=new C.Clipper(),loops:C.Paths=[];
  clipper.AddPath(points.map(p=>step({x:snap(p.x),y:snap(p.y)})),C.PolyType.ptSubject,true);
  clipper.AddPath([[left,top],[right,top],[right,bottom],[left,bottom]].map(([x,y])=>step({x,y})),C.PolyType.ptClip,true);
  clipper.Execute(C.ClipType.ctIntersection,loops,C.PolyFillType.pftNonZero,C.PolyFillType.pftNonZero);
  const [largest]=loops.sort((a,b)=>Math.abs(C.Clipper.Area(b))-Math.abs(C.Clipper.Area(a)));
  const ring=(largest??[]).map(place).filter((p,i,all)=>{const q=all[(i+1)%all.length];return p.x!==q.x||p.y!==q.y;});
  if(ring.length<3)throw Error('The part lies outside the map or has no area');
  return ringArea(ring)>0?ring:ring.reverse();
}

function cutAt(rings:readonly (readonly Point[])[],part:readonly Point[],inside:boolean):C.ExPolygons {
  const clipper=new C.Clipper(),tree=new C.PolyTree();
  clipper.PreserveCollinear=true;
  clipper.AddPaths(rings.map(ring=>ring.map(step)),C.PolyType.ptSubject,true);
  clipper.AddPath(part.map(step),C.PolyType.ptClip,true);
  clipper.Execute(inside?C.ClipType.ctIntersection:C.ClipType.ctDifference,tree,C.PolyFillType.pftEvenOdd,C.PolyFillType.pftEvenOdd);
  return C.JS.PolyTreeToExPolygons(tree).filter(({outer})=>outer.length>2);
}

/** What the part leaves of a polygon: all of it when it is `far` from the part or only touches it (`whole`), or its pieces. */
function cutter(part:readonly Point[]) {
  const low={x:Math.min(...part.map(p=>p.x)),y:Math.min(...part.map(p=>p.y))},high={x:Math.max(...part.map(p=>p.x)),y:Math.max(...part.map(p=>p.y))};
  return ({vertices}:PmsPolygon):'far'|'whole'|C.ExPolygons=>{
    const xs=vertices.map(v=>v.x),ys=vertices.map(v=>v.y);
    if(Math.max(...xs)<low.x-.1||Math.min(...xs)>high.x+.1||Math.max(...ys)<low.y-.1||Math.min(...ys)>high.y+.1)return 'far';
    // A hair's breadth on the wrong side is not worth a cut.
    if(area(cutAt([vertices],part,true))<.25)return 'whole';
    const pieces=cutAt([vertices],part,false);
    return area(pieces)<.25?[]:pieces;
  };
}

/** What is drawn again in the part, by its places in the lists of the map. A polygon counts when it reaches into it. */
export function drawnAgain(map:PmsMapData,part:readonly Point[],locks:PartLocks=NO_LOCKS) {
  const left=cutter(part),{prop,spawn,collider}=givesWay(part,locks);
  const places=<T,>(list:readonly T[],there:(item:T)=>boolean)=>list.flatMap((item,i)=>there(item)?[i]:[]);
  return {polygons:places(map.polygons,p=>typeof left(p)!=='string'),props:places(map.props,prop),spawns:places(map.spawnpoints,spawn),colliders:places(map.colliders,collider)};
}
/** Polygons that what is left of a cut one becomes, about: the drawing may add corners along the outline. */
const PIECES=4;
const facesOf=(pieces:readonly {outer:readonly unknown[];holes:readonly (readonly unknown[])[]}[])=>
  Math.max(PIECES,pieces.reduce((sum,{outer,holes})=>sum+outer.length-2+holes.reduce((all,hole)=>all+hole.length+2,0),0));
/** How many new polygons the game still allows in the part when the old ground there is gone. With `halves` the other half gets
 * the same. */
export function polygonRoom(map:PmsMapData,part:readonly Point[],halves:boolean) {
  const left=cutter(part),sides=halves?2:1;
  let stay=map.polygons.length;
  for(const polygon of map.polygons){const pieces=left(polygon);if(typeof pieces!=='string')stay+=sides*(pieces.length?facesOf(pieces):-1);}
  return Math.max(0,Math.floor((SOLDAT_MAP_LIMITS.maxPolys-stay)/sides));
}
/** The bot points that stand in the ground of `after` and stood in the open before. */
export function buriedWaypoints(before:PmsMapData,after:PmsMapData):number[] {
  const covered=({polygons}:PmsMapData,{x,y}:Point)=>polygons.some(({polyType,vertices:[a,b,c]})=>!visualType(polyType)&&pointInTriInclusive(x,y,a,b,c));
  return after.waypoints.flatMap((w,i)=>w.active&&covered(after,w)&&!covered(before,w)?[i]:[]);
}

/** The outline of the part as a ruler: every place on it has a number, the way from the first corner. */
class Rim {
  readonly edges:{a:Point;b:Point;start:number;end:number}[];
  readonly length:number;
  constructor(readonly part:readonly Point[]) {
    let end=0;
    this.edges=part.map((a,i)=>{const b=part[(i+1)%part.length],start=end;end=this.round(start+Math.hypot(b.x-a.x,b.y-a.y));return {a,b,start,end};});
    this.length=end;
  }
  round(t:number) { return Math.round(t*STEPS)/STEPS; }
  /** Undefined for a point beside the outline. Corners are rounded to the grid, so they may lie a little off a slanted edge. */
  at(p:Point):number|undefined {
    let best=.08,found:number|undefined;
    for(const {a,b,start,end} of this.edges){
      const {x,y,t}=closestOnSegment(p.x,p.y,a,b),d=Math.hypot(p.x-x,p.y-y);
      if(d<best){best=d;found=this.round(start+t*(end-start));}
    }
    return found===this.length?0:found;
  }
  /** The stretch of the outline between two points that follow one another in a ring, in the direction of the outline. */
  between(p:Point,q:Point):[number,number]|undefined {
    const from=this.at(p),to=this.at(q);
    if(from===undefined||to===undefined||this.at({x:(p.x+q.x)/2,y:(p.y+q.y)/2})===undefined)return;
    const ahead=this.way(from,to);
    return ahead?ahead>0?[from,to]:[to,from]:undefined;
  }
  /** The shorter way from one place to another: negative against the direction of the outline. */
  way(from:number,to:number) {
    const d=((to-from)%this.length+this.length)%this.length;
    return d>this.length/2?d-this.length:d;
  }
  /** Whether `t` lies between two places, on the way from the first to the second. */
  within(t:number,from:number,to:number) {
    const all=(to-from+this.length)%this.length||this.length,here=(t-from+this.length)%this.length;
    return here>0&&here<all;
  }
}

interface Stretch<T> { from:number; to:number; label:number; owner:T }
/** What lies on top along the rim, from its start to its end. `rank`: the higher one covers the lower. */
function onTop<T>(stretches:readonly (Stretch<T>&{rank:number})[],length:number):Stretch<T|undefined>[] {
  const pieces=stretches.flatMap(s=>s.from<s.to?[s]:[{...s,to:length},{...s,from:0}]).filter(s=>s.from<s.to).sort((a,b)=>a.from-b.from);
  const stops=[...new Set([0,length,...pieces.flatMap(s=>[s.from,s.to])])].sort((a,b)=>a-b),out:Stretch<T|undefined>[]=[];
  for(let i=1;i<stops.length;i++){
    let top:typeof pieces[number]|undefined;
    for(const s of pieces){if(s.from>=stops[i])break;if(s.to>=stops[i]&&(!top||s.rank>top.rank))top=s;}
    const last=out.at(-1);
    if(last&&last.owner===top?.owner)last.to=stops[i];
    else out.push({from:stops[i-1],to:stops[i],label:top?.label??0,owner:top?.owner});
  }
  return out;
}
interface Turn { t:number; from:number; to:number }
/** Where the kind of ground changes along the rim. A crack between two polygons of the map is no change. */
function turnsOf(stretches:readonly Stretch<unknown>[]):Turn[] {
  const wide=stretches.filter(s=>s.to-s.from>.1);
  return wide.flatMap((s,i)=>{const {label}=wide[(i+wide.length-1)%wide.length];return label===s.label?[]:[{t:s.from,from:label,to:s.label}];});
}
/** Which outline of the drawing goes on from which one of the old ground: in the same order around the part, as near to each
 * other as can be. */
function pairUp(drawn:readonly Turn[],old:readonly Turn[],rim:Rim):Map<number,number> {
  const all=[...drawn,...old].map(({t})=>t).sort((a,b)=>a-b),pairs=new Map<number,number>();
  if(!drawn.length||!old.length)return pairs;
  // The order around a ring has no first one. It is opened where the outlines are farthest apart.
  let widest=0,start=0;
  all.forEach((t,i)=>{const gap=(all[(i+1)%all.length]-t+rim.length)%rim.length;if(gap>widest){widest=gap;start=t+gap/2;}});
  const ordered=(turns:readonly Turn[])=>turns.map(turn=>({...turn,at:(turn.t-start+2*rim.length)%rim.length})).sort((a,b)=>a.at-b.at);
  const a=ordered(drawn),b=ordered(old),cost=(i:number,j:number)=>{
    const p=a[i],q=b[j],far=Math.abs(p.at-q.at);
    if(far>REACH||isSolid(p.from)!==isSolid(q.from)||isSolid(p.to)!==isSolid(q.to))return Infinity;
    return far+(p.from===q.from&&p.to===q.to?0:4);
  };
  const best=Array.from({length:a.length+1},()=>new Float64Array(b.length+1)),alone=REACH/2+2;
  for(let i=a.length;i>=0;i--)for(let j=b.length;j>=0;j--)if(i<a.length||j<b.length)best[i][j]=Math.min(
    i<a.length?alone+best[i+1][j]:Infinity,j<b.length?alone+best[i][j+1]:Infinity,i<a.length&&j<b.length?cost(i,j)+best[i+1][j+1]:Infinity);
  for(let i=0,j=0;i<a.length&&j<b.length;){
    if(best[i][j]===cost(i,j)+best[i+1][j+1])pairs.set(a[i++].t,b[j++].t);
    else if(best[i][j]===alone+best[i+1][j])i++;
    else j++;
  }
  // One that goes on from nothing stays where it is, and none is led past it.
  for(const {t} of drawn)if(!pairs.has(t))for(const [from,to] of pairs)
    if(rim.way(from,to)>0?rim.within(t,from,to):from!==to&&rim.within(t,to,from))pairs.delete(from);
  return pairs;
}

function valueAt({vertices:[a,b,c]}:PmsPolygon,{x,y}:Point) {
  const all=cross(a,b,c),m=all?((x-a.x)*(c.y-a.y)-(c.x-a.x)*(y-a.y))/all:0,k=all?((b.x-a.x)*(y-a.y)-(x-a.x)*(b.y-a.y))/all:0;
  const mix=(of:(v:PmsPolygon['vertices'][number])=>number)=>of(a)*(1-m-k)+of(b)*m+of(c)*k;
  return {color:{r:mix(v=>v.color.r),g:mix(v=>v.color.g),b:mix(v=>v.color.b),a:mix(v=>v.color.a)},u:mix(v=>v.u),v:mix(v=>v.v)};
}
const labelOfType=(type:number)=>visualType(type)?labelOf(0,type===3?DECOR_FRONT:type===24?DECOR_BACK:DECOR_FADE):type+1;

/** The pixels of the frame that `around` pixels around the part take in, whole cells: left, top, width, height. */
function windowOf(part:readonly Point[],frame:RasterFrame,around:number):[number,number,number,number] {
  const span=(axis:'x'|'y',start:number,size:number)=>{
    const all=part.map(p=>(p[axis]-start)/U/CELL_PIXELS);
    return [Math.max(0,Math.floor(Math.min(...all))*CELL_PIXELS-around),Math.min(size,Math.ceil(Math.max(...all))*CELL_PIXELS+around)];
  };
  const [x0,x1]=span('x',frame.left,frame.width),[y0,y1]=span('y',frame.top,frame.height);
  return [x0,y0,x1-x0,y1-y0];
}
/** Copies the pixels of a window, for every plane, between planes of the whole frame and planes of the window alone. */
function copyWindow([x0,y0,width,height]:readonly number[],frame:RasterFrame,count:number,copy:(whole:number,small:number,length:number)=>void) {
  for(let p=0;p<count;p++)for(let row=0;row<height;row++)
    copy((p*frame.height+y0+row)*frame.width+x0,(p*height+row)*width,width);
}
/** What the worker drew around the part, for the way to the page. Scenery reaches further than the ground is joined. */
export interface DrawnWindow { window:[number,number,number,number]; planes:Uint8Array }
export function cutDrawing(planes:Uint8Array,frame:RasterFrame,part:readonly Point[]):DrawnWindow {
  const window=windowOf(part,frame,4*AROUND),out=new Uint8Array(DRAWN_PLANE_COUNT*window[2]*window[3]);
  copyWindow(window,frame,DRAWN_PLANE_COUNT,(whole,small,length)=>out.set(planes.subarray(whole,whole+length),small));
  return {window,planes:out};
}
export function wholeDrawing({window,planes}:DrawnWindow,frame:RasterFrame):Uint8Array {
  const out=new Uint8Array(DRAWN_PLANE_COUNT*frame.width*frame.height);
  copyWindow(window,frame,DRAWN_PLANE_COUNT,(whole,small,length)=>out.set(planes.subarray(small,small+length),whole));
  return out;
}

/** A raster of the surroundings of the part: the map outside, the drawing inside, and in the band between them
 * outlines that move over from one to the other. With it the shift of its texture. */
function blend(map:PmsMapData,frame:RasterFrame,part:readonly Point[],drawn:Uint8Array) {
  const scales=textureScales(map),made=datasetPlanes(map,frame,()=>1,scales);
  if(!made)throw Error('The map has no ground');
  const box=windowOf(part,frame,AROUND),[x0,y0,width,height]=box,n=width*height;
  const view:RasterFrame={left:frame.left+x0*U,top:frame.top+y0*U,width,height};
  const window=(planes:Uint8Array,count:number)=>{
    const out=new Uint8Array(count*n);
    copyWindow(box,frame,count,(whole,small,length)=>out.set(planes.subarray(whole,whole+length),small));
    return out;
  };
  const old=window(made.planes,made.planes.length/frame.width/frame.height),fresh=window(drawn,DRAWN_PLANE_COUNT);
  const mapping={uvScale:scales[0],uvScaleY:scales[1],uvOffset:frameOffset(frame,scales).map((v,i)=>v+made.uvOffset[i]) as [number,number]};
  settle({...view,...mapping,planes:fresh.subarray(0,PLANE_COUNT*n)});
  const planes=old.slice(0,PLANE_COUNT*n),field=drawnTextureField(fresh.subarray(TEXTURE_PLANE_AT*n),width,height);
  const oldGround=groundField(old.subarray(0,n),view),newGround=groundField(fresh.subarray(0,n),view);
  // No further than the band is wide: ground that the drawing does not go on with ends within the band, not at the border.
  const depth=(field:typeof oldGround,x:number,y:number)=>Math.max(-BAND,Math.min(BAND,field.distance(x,y)));
  // The phases of the old ground, in the order of the drawn ones: the picture along u and v, then the displacement.
  const phases=[TEXTURE_PLANE_AT+4,TEXTURE_PLANE_AT+5,PLANE.du,PLANE.dv];
  for(let row=0,i=0;row<height;row++)for(let column=0;column<width;column++,i++){
    const x=view.left+(column+.5)*U,y=view.top+(row+.5)*U;
    let share=0;
    if(pointInRing(x,y,part)){
      let d=BAND;
      for(let k=0,j=part.length-1;k<part.length;j=k++){const p=closestOnSegment(x,y,part[j],part[k]);d=Math.min(d,Math.hypot(x-p.x,y-p.y));}
      share=d/BAND;share*=share*(3-2*share);
    }
    const kept=1-share;
    if(kept&&(old[PLANE.alpha*n+i]||old[i]||old[n+i])){
      for(let c=0;c<4;c++)field.slope[c*n+i]=kept*(old[(TEXTURE_PLANE_AT+c)*n+i]-TEXTURE_ZERO)/TEXTURE_LEVELS+share*field.slope[c*n+i];
      phases.forEach((plane,c)=>{
        const angle=old[plane*n+i]*Math.PI/128;
        field.phase[2*c*n+i]=kept*Math.cos(angle)+share*field.phase[2*c*n+i];
        field.phase[(2*c+1)*n+i]=kept*Math.sin(angle)+share*field.phase[(2*c+1)*n+i];
      });
    }
    if(!share)continue;
    if(!kept){for(let p=0;p<PLANE.du;p++)planes[p*n+i]=fresh[p*n+i];continue;}
    const distance=kept*depth(oldGround,x,y)+share*depth(newGround,x,y),ground=distance<0,nearer=kept>.5?old:fresh;
    // What was laid over ground goes with it where the outline moves on, and leaves no fringe in the air.
    const kind=!ground?0:nearer[i]||old[i]||fresh[i],decor=nearer[i]?0:nearer[n+i],plane=ground?0:1;
    planes[i]=kind;planes[n+i]=decor;
    planes[PLANE.cover*n+i]=Math.max(ground?128:0,Math.min(ground?255:127,Math.round(127.5-distance*255/U)));
    const seenOld=old[plane*n+i],seenNew=fresh[plane*n+i];
    for(let p=PLANE.red;p<=PLANE.alpha;p++)planes[p*n+i]=!kind&&!decor?0:
      seenOld&&seenNew?Math.round(kept*old[p*n+i]+share*fresh[p*n+i]):(seenOld?old:fresh)[p*n+i];
  }
  const raster:MapRaster={...view,...mapping,planes};
  return {raster,shift:textureDisplacement(raster,field).shift};
}

/** The regions without small pieces of ground that hang in the air. Regions that share a corner are one piece, and one that
 * is `held` at a corner goes on in the map. */
function withoutCrumbs(regions:Region[],held:(p:Point)=>boolean):Region[] {
  const piece=regions.map((_,i)=>i),root=(i:number):number=>piece[i]===i?i:piece[i]=root(piece[i]);
  const owner=new Map<string,number>(),size=regions.map(()=>0),fixed=new Set<number>(),corners=(r:Region)=>[r.outer,...r.holes].flat();
  regions.forEach((region,i)=>{if(isSolid(region.label))for(const {x,y} of corners(region)){
    const key=x+','+y,other=owner.get(key);
    if(other===undefined)owner.set(key,i);else piece[root(i)]=root(other);
  }});
  regions.forEach((region,i)=>{
    size[root(i)]+=[region.outer,...region.holes].reduce((sum,ring)=>sum+ringArea(ring),0);
    if(corners(region).some(held))fixed.add(root(i));
  });
  return regions.filter(({label},i)=>!isSolid(label)||fixed.has(root(i))||size[root(i)]>=CRUMB);
}

/** The ground of the map with the part drawn anew. The new polygons are the last ones. */
function redrawGround(map:PmsMapData,frame:RasterFrame,part:readonly Point[],drawn:Uint8Array,options:Pick<AssembleOptions,'maxPolygons'|'byHand'>) {
  const {raster,shift}=blend(map,frame,part,drawn),rim=new Rim(part);
  // What stays, and the pieces outside of what is cut. Corners of the file keep their place to the last bit.
  const left=cutter(part);
  const corners=new Map<number,Point>();
  const register=(p:Point)=>{const t=rim.at(p);if(t!==undefined&&!corners.has(t))corners.set(t,p);};
  const kept:{polygon:PmsPolygon;outside?:{outer:Point[];holes:Point[][]}[]}[]=[],border:(Stretch<PmsPolygon>&{rank:number})[]=[];
  let removed=0;
  map.polygons.forEach((polygon,index)=>{
    const {vertices,polyType}=polygon,pieces=left(polygon);
    if(pieces==='far'){kept.push({polygon});return;}
    const whole=pieces==='whole';
    if(!whole&&!pieces.length){removed++;return;}
    const own=vertices.map(step),exact=(q:C.IntPoint):Point=>vertices[own.findIndex(o=>o.X===q.X&&o.Y===q.Y)]??place(q);
    const outside=whole?[{outer:[...vertices] as Point[],holes:[]}]:pieces.map(({outer,holes})=>({outer:outer.map(exact),holes:holes.map(hole=>hole.map(exact))}));
    kept.push(whole?{polygon}:{polygon,outside});
    const rank=index+(backgroundType(polyType)?0:visualType(polyType)?map.polygons.length:2*map.polygons.length);
    for(const {outer,holes} of outside)for(const ring of [outer,...holes])ring.forEach((p,i)=>{
      const q=ring[(i+1)%ring.length],along=rim.between(p,q);
      if(!along)return;
      register(p);register(q);
      border.push({from:along[0],to:along[1],label:labelOfType(polyType),rank,owner:polygon});
    });
  });
  const old=onTop(border,rim.length),oldTurns=turnsOf(old),overlays=border.filter(s=>s.owner.polyType===3);
  /** Whether something lies over a place of the rim. Two that meet there both count when they are opaque; of haze only one, or it would
   * be mixed in twice. The ends of a stretch are rounded, each for itself. */
  const covers=({from,to,owner}:Stretch<PmsPolygon>,t:number)=>t===from||rim.within(t,from,to)||
    owner.vertices.every(v=>v.color.a===255)&&Math.min(Math.abs(rim.way(t,from)),Math.abs(rim.way(t,to)))<.1;
  /** The colour of the old ground at a place of the rim as it shows: a drawing has one layer, so what the map lays over its ground is
   * mixed into it. */
  const shown=(from:PmsPolygon,t:number,p:Point)=>{
    const {color,...rest}=valueAt(from,p),above=map.polygons.indexOf(from);
    for(const s of visualType(from.polyType)?[]:overlays)if(map.polygons.indexOf(s.owner)>above&&covers(s,t)){
      const over=valueAt(s.owner,p).color,k=over.a/255;
      for(const c of ['r','g','b'] as const)color[c]+=(over[c]-color[c])*k;
      color.a+=(255-color.a)*k;
    }
    return {color,...rest};
  };
  /** The places where what lies over the old ground has a corner and its colour bends. Every further corner on the rim would cut the
   * new ground into one more splinter, and the ground below closes the hairline that is left without it. */
  const bends=():number[]=>{
    const out:number[]=[],places=[...new Set(overlays.flatMap(s=>[s.from,s.to]))].sort((a,b)=>a-b).flatMap(t=>{
      const ground=old.find(s=>t>=s.from&&t<=s.to&&s.owner&&isSolid(s.label))?.owner,edge=rim.edges.find(e=>t>=e.start&&t<=e.end)!,k=(t-edge.start)/(edge.end-edge.start);
      if(!ground){out.push(t);return [];}
      const {r,g,b,a}=shown(ground,t,{x:edge.a.x+k*(edge.b.x-edge.a.x),y:edge.a.y+k*(edge.b.y-edge.a.y)}).color;
      return [{t,colour:[r,g,b,a]}];
    });
    for(let from=0;from<places.length;){
      let to=from+1;
      const straight=(end:number)=>places.slice(from+1,end).every(({t,colour})=>{
        const p=places[from],q=places[end],k=(t-p.t)/(q.t-p.t);
        return colour.every((value,c)=>Math.abs(value-p.colour[c]-k*(q.colour[c]-p.colour[c]))<BEND);
      });
      while(to+1<places.length&&straight(to+1))to++;
      out.push(places[from].t);from=to;
    }
    return out;
  };
  // Corners of the new ground on the rim, by their place on the grid of the mesh: where they lie in the file and on the rim.
  let seams=new Map<string,{t:number;exact:Point}>();

  /** Cut the outlines of the drawing at the rim and give them the corners of the old ground. */
  const join=(regions:Region[]):Region[]=>{
    seams=new Map();
    const points=new Map<string,Point>(),share=(p:Point)=>{const key=p.x+','+p.y,known=points.get(key);if(known)return known;points.set(key,p);return p;};
    const tidy=(ring:Point[])=>ring.map(share).filter((p,i,all)=>p!==all[(i+1)%all.length]);
    const inside=regions.flatMap(region=>cutAt([region.outer,...region.holes],part,true).map(({outer,holes}):Region=>
      ({...region,outer:tidy(outer.map(place)),holes:holes.map(hole=>tidy(hole.map(place))).filter(hole=>hole.length>2)})).filter(({outer})=>outer.length>2));
    for(const region of inside)if(ringArea(region.outer)<0)region.outer.reverse();
    const reached=onTop(inside.flatMap(owner=>owner.outer.flatMap((p,i)=>{
      const along=rim.between(p,owner.outer[(i+1)%owner.outer.length]);
      return along?[{from:along[0],to:along[1],label:owner.label,rank:0,owner}]:[];
    })),rim.length),led=pairUp(turnsOf(reached),oldTurns,rim),
      stops=[...new Set([...old.map(s=>s.from),...bends(),...rim.edges.map(e=>e.start)])];
    // A place on the rim as a corner of the mesh.
    const corner=(t:number,own?:Point)=>{
      const exact=corners.get(t)??own??part[rim.edges.findIndex(e=>e.start===t)],p=share({x:snap(exact.x),y:snap(exact.y)});
      seams.set(p.x+','+p.y,{t,exact:corners.has(t)?exact:p});
      return p;
    };
    const joined=inside.map((region):Region=>{
      const ring=region.outer,size=ring.length,rides=ring.map((p,i)=>rim.between(p,ring[(i+1)%size])!==undefined),outer:Point[]=[];
      const goal=(p:Point)=>{const t=rim.at(p)!;return led.get(t)??t;};
      const inOrder=(from:number,to:number)=>stops.filter(t=>rim.within(t,from,to)).sort((a,b)=>(a-from+rim.length)%rim.length-(b-from+rim.length)%rim.length);
      // Either the whole part or a sliver that lies along its outline.
      if(rides.every(Boolean))return {...region,outer:2*ringArea(ring)<ringArea(part)?[]:tidy([...stops].sort((a,b)=>a-b).map(t=>corner(t)))};
      const first=rides.findIndex((ride,i)=>!rides[(i+size-1)%size]&&ride);
      if(first<0)return {...region,outer:ring.map(p=>{const t=rim.at(p);return t!==undefined&&led.has(t)?corner(led.get(t)!,p):p;})};
      for(let k=0;k<size;k++){
        const i=(first+k)%size,p=ring[i];
        if(!rides[i]){const t=rim.at(p);outer.push(t!==undefined&&led.has(t)?corner(led.get(t)!,p):p);continue;}
        // The whole stretch along the rim is made anew, from one led end to the other.
        while(rides[(first+k)%size])k++;
        const last=ring[(first+k)%size],from=goal(p),to=goal(last),length=(a:number,b:number)=>(b-a+rim.length)%rim.length;
        outer.push(corner(from,p));
        // A stretch so short that its ends were led past each other is gone.
        if(length(from,to)<=length(rim.at(p)!,rim.at(last)!)+2*REACH)outer.push(...inOrder(from,to).map(t=>corner(t)),corner(to,last));
      }
      return {...region,outer:tidy(outer)};
    }).filter(({outer})=>outer.length>2&&ringArea(outer)>0);
    for(const region of joined)region.holes=region.holes.map(hole=>ringArea(hole)<0?hole:hole.reverse());
    return withoutCrumbs(joined,p=>rim.at(p)!==undefined);
  };
  const stay=kept.length,{polygons,report}=vectorisePlanes(raster,{shift,byHand:options.byHand,outlines:join,
    maxPolygons:Math.max(0,Math.min(options.maxPolygons??Infinity,SOLDAT_MAP_LIMITS.maxPolys-stay-kept.reduce((sum,{outside})=>sum+(outside?facesOf(outside):0),0)))});

  /** The old ground at a place of the rim, for a polygon of the new one. A shade goes on from the opaque one laid there last. */
  const oldAt=(t:number,like:PmsPolygon,shade:boolean)=>
    shade&&overlays.filter(s=>covers(s,t)&&s.owner.vertices.every(v=>v.color.a===255)).at(-1)?.owner||
    old.filter(s=>s.owner&&(t>=s.from&&t<=s.to||!t&&s.to===rim.length))
      .map(s=>s.owner!).find(p=>visualType(p.polyType)===(!shade&&visualType(like.polyType)));
  const made=polygons.map((polygon,index)=>{
    const shade=index>=polygons.length-report.shades,seam=polygon.vertices.map(v=>seams.get(v.x+','+v.y));
    if(!seam.some(Boolean))return polygon;
    // The old polygon at the side of the new one that lies on the rim. A third corner on another side of the part has its own.
    let beside:PmsPolygon|undefined,middle:number|undefined,first=-1;
    for(let i=0;i<3&&!beside;i++){
      const a=polygon.vertices[i],b=polygon.vertices[(i+1)%3];
      if(!seam[i]||!seam[(i+1)%3]||!rim.between(a,b))continue;
      middle=rim.at({x:(a.x+b.x)/2,y:(a.y+b.y)/2})!;
      beside=oldAt(middle,polygon,shade);first=i;
    }
    const along=(i:number)=>!!beside&&(i===first||i===(first+1)%3);
    const values=polygon.vertices.map((v,i)=>{
      const from=seam[i]&&(along(i)?beside:oldAt(seam[i]!.t,polygon,shade)),value=from&&shown(from,along(i)?middle!:seam[i]!.t,seam[i]!.exact);
      return value&&{...value,offU:v.u-value.u,offV:v.v-value.v};
    });
    // A whole repeat of the texture does not show. Along the border it is the same one at both ends, or the edge would show one more.
    const repeats=(axis:'offU'|'offV',i:number)=>{
      const all=values.flatMap((value,k)=>value&&(k===i||along(i)&&along(k))?[value[axis]]:[]);
      return Math.round(all.reduce((sum,off)=>sum+off,0)/all.length);
    };
    return rebuildPolygonGeometry({...polygon,vertices:polygon.vertices.map((v,i)=>{
      if(!seam[i])return v;
      const {x,y}=seam[i]!.exact,value=values[i];
      return value?{...v,x,y,color:value.color,u:value.u+repeats('offU',i),v:value.v+repeats('offV',i)}:{...v,x,y};
    }) as PmsPolygon['vertices']});
  });

  const stops=[...seams.values()],outside=kept.flatMap(({polygon,outside})=>{
    if(!outside)return [polygon];
    return outside.flatMap(({outer,holes})=>{
      const same=new Map<string,Point>(),one=(p:Point)=>{const key=p.x+','+p.y,known=same.get(key);if(known)return known;same.set(key,p);return p;};
      const rings=[outer,...holes].map((ring,index)=>{
        const full=ring.flatMap((p,i)=>{
          const along=rim.between(p,ring[(i+1)%ring.length]);
          if(!along)return [p];
          const between=stops.filter(s=>rim.within(s.t,along[0],along[1])).sort((a,b)=>rim.way(along[0],a.t)-rim.way(along[0],b.t)).map(s=>s.exact);
          return [p,...(rim.at(p)===along[0]?between:between.reverse())];
        }).map(one).filter((p,i,all)=>p!==all[(i+1)%all.length]);
        return ringArea(full)>0===!index?full:full.reverse();
      }).filter(ring=>ring.length>2);
      if(!rings.length)return [];
      const {points,faces}=triangulate({id:0,label:0,outer:rings[0],holes:rings.slice(1)});
      return faces.flatMap(face=>{
        const [a,b,c]=face.map(i=>points[i]);
        if(cross(a,b,c)<.2*Math.max(1,Math.hypot(a.x-b.x,a.y-b.y),Math.hypot(b.x-c.x,b.y-c.y),Math.hypot(c.x-a.x,c.y-a.y)))return [];
        return [rebuildPolygonGeometry({...polygon,vertices:[a,b,c].map(p=>polygon.vertices.find(v=>v.x===p.x&&v.y===p.y)??
          {...polygon.vertices[0],...valueAt(polygon,p),x:p.x,y:p.y}) as PmsPolygon['vertices']})];
      });
    });
  });
  return {outside,made,report:{...report,removed,cut:kept.filter(k=>k.outside).length}};
}

/** Whether at least half of a picture lies in the part: it is then one of the things that are drawn anew. */
export function propInPart(prop:PmsProp,part:readonly Point[]) {
  const c=computePropCorners(prop.x,prop.y,prop.width,prop.height,prop.scaleX,prop.scaleY,prop.rotation);
  const box=[0,2,4,6].map(i=>({x:c[i],y:c[i+1]}));
  if(!c.every(Number.isFinite))return false;
  return 2*area(cutAt([box],part,true))>=Math.max(1,Math.abs(ringArea(box)));
}

/** How much larger or smaller than anywhere in the map a picture may be written, in width and height together. */
const OTHER_SIZE=4;
/** The written scenery as the map wears it. The network knows which pictures go where and little of what they are in this map: a
 * beam of light that is nearly transparent, or a plain black picture pulled over half the map. So a picture the map has already takes
 * size, colour, transparency and layer from the one of the map nearest to it in size, and is left out when none is near. */
function dressed(map:PmsMapData,props:readonly DrawnProp[]):DrawnProp[] {
  const own=new Map<string,PmsProp[]>();
  for(const p of map.props){
    const file=p.active&&map.scenery[p.style-1]?.filename.toLowerCase();
    if(file)own.set(file,[...own.get(file)??[],p]);
  }
  return props.flatMap(prop=>{
    const same=own.get(prop.file.toLowerCase());
    if(!same)return [prop];
    const size=(p:{width?:number;height?:number;scaleX:number;scaleY:number})=>Math.log(Math.max(1,Math.abs((p.width||1)*(p.height||1)*p.scaleX*p.scaleY)));
    const far=(p:PmsProp)=>Math.abs(size(p)-size(prop)),like=same.reduce((a,b)=>far(b)<far(a)?b:a);
    if(far(like)>Math.log(OTHER_SIZE))return [];
    const {width,height,scaleX,scaleY,alpha,level,color:{r,g,b}}=like;
    return [{...prop,width,height,scaleX:Math.abs(scaleX)*Math.sign(prop.scaleX),scaleY:Math.abs(scaleY)*Math.sign(prop.scaleY),alpha,level,colour:[r,g,b] as [number,number,number]}];
  });
}

type RedrawOptions=Pick<AssembleOptions,'maxPolygons'|'byHand'|'pictureSize'|'barred'>&{locks?:PartLocks};
type Lists=Pick<PmsMapData,'polygons'|'props'|'scenery'|'colliders'|'spawnpoints'>;
function exchange(map:PmsMapData,frame:RasterFrame,part:readonly Point[],drawn:DrawnPart,options:RedrawOptions):{lists:Lists;report:RedrawReport} {
  const {outside,made,report}=redrawGround(map,frame,part,drawn.planes,options),polygons=[...outside,...made],{locks=NO_LOCKS}=options,goes=givesWay(part,locks);
  const props=map.props.filter(p=>!goes.prop(p)),colliders=map.colliders.filter(c=>!goes.collider(c));
  const kind=solidPixels(polygons,frame),planes=drawn.planes.slice();
  planes.set(kind);
  const wanted=dressed(map,drawn.props).filter(p=>!locks.levels.includes(p.level)).slice(0,Math.max(0,SOLDAT_MAP_LIMITS.maxProps-props.length));
  const placed=placeScenery({...frame,planes,props:wanted,colliders:drawn.colliders},polygons,kind,options);
  const fresh=locks.colliders?[]:placed.colliders.slice(0,Math.max(0,SOLDAT_MAP_LIMITS.maxColliders-colliders.length));
  // A picture the map lists already goes by the name it has there.
  const names=new Map(map.scenery.map(({filename})=>[filename.toLowerCase(),filename]));
  let scenery=map.scenery;
  for(const prop of placed.props){
    const {filename}=placed.scenery[prop.style-1],entry=ensureSceneryEntry(scenery,names.get(filename.toLowerCase())??filename);
    scenery=entry.scenery;props.push({...prop,style:entry.style});
  }
  const stood=standSpawns(drawn.spawns,polygons,frame,kind);
  return {lists:{polygons,scenery,props,colliders:[...colliders,...fresh],spawnpoints:[...map.spawnpoints.filter(s=>!goes.spawn(s)),...stood.spawnpoints]},
    report:{...report,...placed.left,props:placed.props.length,colliders:fresh.length,
      starts:stood.spawnpoints.filter(s=>s.team<=4).length,movedSpawns:stood.movedSpawns,droppedSpawns:stood.droppedSpawns}};
}

/** Put a drawing of a part into the map. `part`: from `partOutline`. `frame`: of the planes the worker read and drew. With
 * `mirror` its mirror image goes to the other half: the drawing is joined there to the ground of that half. */
export function redrawPart(map:PmsMapData,frame:RasterFrame,part:readonly Point[],drawn:DrawnPart,options:RedrawOptions,
  mirror?:HalvesMirror):{map:PmsMapData;report:RedrawReport} {
  let {lists,report}=exchange(map,frame,part,drawn,options);
  if(mirror){
    const images:Pick<PmsMapData,'polygons'|'props'|'colliders'|'spawnpoints'>={polygons:lists.polygons.map(p=>mirrorPolygon(p,mirror,mirror.swapTeams)),props:lists.props.map(p=>mirrorProp(p,mirror)),
      colliders:lists.colliders.map(c=>mirrorCollider(c,mirror)),spawnpoints:lists.spawnpoints.map(s=>mirrorSpawn(s,mirror,mirror.swapTeams))};
    const turned={...map,scenery:lists.scenery,...images},teams=(options.locks??NO_LOCKS).teams;
    const other=exchange({...turned,...computeMapBounds(turned)},frame,part,drawn,
      {...options,locks:{...NO_LOCKS,...options.locks,teams:mirror.swapTeams?teams.map(swapTeamSpawnType):teams}});
    // What was not touched is the object it was before it was mirrored.
    const back=<T extends object>(after:readonly T[],image:readonly T[],was:readonly T[],turn:(item:T)=>T)=>{
      const places=new Map(image.map((item,i)=>[item,was[i]]));
      return after.map(item=>places.get(item)??turn(item));
    };
    const both=other.lists;
    lists={scenery:both.scenery,polygons:back(both.polygons,images.polygons,lists.polygons,p=>mirrorPolygon(p,mirror,mirror.swapTeams)),
      props:back(both.props,images.props,lists.props,p=>mirrorProp(p,mirror)),colliders:back(both.colliders,images.colliders,lists.colliders,c=>mirrorCollider(c,mirror)),
      spawnpoints:back(both.spawnpoints,images.spawnpoints,lists.spawnpoints,s=>mirrorSpawn(s,mirror,mirror.swapTeams))};
    report={...report,dropped:report.dropped+other.report.dropped,unfit:(report.unfit??0)+(other.report.unfit??0)};
  }
  // The number of pieces around the part is only known now.
  const over=lists.polygons.length-SOLDAT_MAP_LIMITS.maxPolys;
  if(over>0)report={...report,unfit:(report.unfit??0)+over};
  const placed=<T extends {index:number}>(list:readonly T[])=>list.map((item,index)=>item.index===index?item:{...item,index});
  const next:PmsMapData={...map,polygons:lists.polygons,scenery:lists.scenery,props:placed(lists.props),colliders:placed(lists.colliders),spawnpoints:placed(lists.spawnpoints),
    ...compileMapSectors(lists.polygons,{sectorsNum:map.sectorsNum||25})};
  return {map:{...next,...computeMapBounds(next)},report};
}
