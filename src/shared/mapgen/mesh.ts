import earcut from 'earcut';
import { cross, dist2, isSolid, type Point, type Region } from './contours';
import { PLANE, UNITS_PER_PIXEL as U, type MapRaster } from './raster';
import type { TextureShift } from './textureLayout';
import { createPolygonFromPoints } from '../pmsCompiler';
import type { PmsPolygon } from '../pmsParser';

type Face=[number,number,number];
export interface Patch { region:Region; points:Point[]; faces:Face[]; area:number }
const key=(a:number,b:number)=>a*0x4000000+b;

export function triangulate(region:Region):Patch {
  const coords:number[]=[],holes:number[]=[],points:Point[]=[],index=new Map<Point,number>();
  const indices:number[]=[],boundary=new Set<number>();
  for(const ring of [region.outer,...region.holes]){
    if(indices.length)holes.push(indices.length);
    let prev=-1;
    for(const p of ring){
      if(!index.has(p)){index.set(p,points.length);points.push(p);}
      const id=index.get(p)!;
      if(prev>=0)boundary.add(key(prev,id));
      prev=id;indices.push(id);coords.push(p.x,p.y);
    }
    boundary.add(key(prev,index.get(ring[0])!));
  }
  const ids=earcut(coords,holes).map(i=>indices[i]),edges=new Set<number>();
  let area=0;
  for(let i=0;i<ids.length;i+=3){
    const a=ids[i],b=ids[i+1],c=ids[i+2];
    edges.add(key(a,b));edges.add(key(b,c));edges.add(key(c,a));
    area+=cross(points[a],points[b],points[c])/2;
  }
  const faces:Face[]=[];
  // Earcut can filter collinear nodes while bridging holes. Reinsert them before flipping.
  function add(a:number,b:number,c:number){
    const tri:Face=[a,b,c];
    for(let i=0;i<3;i++){
      const u=tri[i],v=tri[(i+1)%3],w=tri[(i+2)%3];
      if(boundary.has(key(u,v))||edges.has(key(v,u)))continue;
      const p=points[u],q=points[v];
      const j=points.findIndex(r=>r!==p&&r!==q&&!cross(p,q,r)&&(r.x-p.x)*(r.x-q.x)+(r.y-p.y)*(r.y-q.y)<0);
      if(j>=0){
        edges.add(key(j,w));edges.add(key(w,j));
        add(u,j,w);add(j,v,w);return;
      }
    }
    faces.push(tri);
  }
  for(let i=0;i<ids.length;i+=3)add(ids[i],ids[i+1],ids[i+2]);
  return {region,points,faces,area};
}

// The translated differences are exact on the 1/16 grid. Resolve cancellation with integer arithmetic.
function insideCircle(a:Point,b:Point,c:Point,d:Point){
  const x=a.x-d.x,y=a.y-d.y,u=b.x-d.x,v=b.y-d.y,s=c.x-d.x,t=c.y-d.y;
  const aa=x*x+y*y,bb=u*u+v*v,cc=s*s+t*t;
  const det=aa*(u*t-v*s)+bb*(s*y-t*x)+cc*(x*v-y*u);
  const bound=aa*(Math.abs(u*t)+Math.abs(v*s))+bb*(Math.abs(s*y)+Math.abs(t*x))+cc*(Math.abs(x*v)+Math.abs(y*u));
  if(Math.abs(det)>bound*1e-14)return det>0;
  const [X,Y,U,V,S,T]=[x,y,u,v,s,t].map(n=>BigInt(n*16));
  return (X*X+Y*Y)*(U*T-V*S)+(U*U+V*V)*(S*Y-T*X)+(S*S+T*T)*(X*V-Y*U)>0n;
}

interface Vertex extends Point { id:number; region:Region; r:number; g:number; b:number; a:number; u:number; v:number }
const wrap=(n:number)=>n-Math.round(n);
const whole=(n:number)=>n;
const byte=(n:number)=>Math.min(255,Math.round(n));

function sampler(raster:MapRaster,regions:Int32Array,[us,vs]:TextureShift,turn:(n:number)=>number){
  const {width:w,height:h,left,top,planes:p}=raster,n=w*h;
  let next=0;
  return ({x,y}:Point,region:Region):Vertex=>{
    const col=Math.floor((x-left)/U),row=Math.floor((y-top)/U);
    let count=0,r=0,g=0,b=0,a=0,u=0,v=0,su=0,sv=0;
    function take(i:number){
      if(!count++){u=us[i];v=vs[i];}
      r+=p[i+3*n];g+=p[i+4*n];b+=p[i+5*n];a+=p[i+6*n];
      su+=turn(us[i]-u);sv+=turn(vs[i]-v);
    }
    for(let j=Math.max(0,row-1);j<=Math.min(h-1,row+1);j++)
      for(let k=Math.max(0,col-1);k<=Math.min(w-1,col+1);k++)if(regions[j*w+k]===region.id)take(j*w+k);
    if(!count){
      let min=Infinity,nearest=0;
      for(let radius=2;(radius-.5)**2<min;radius++){
        for(let j=Math.max(0,row-radius);j<=Math.min(h-1,row+radius);j++)
          for(let k=Math.max(0,col-radius);k<=Math.min(w-1,col+radius);k++)if(regions[j*w+k]===region.id){
            const d=(j+.5-(y-top)/U)**2+(k+.5-(x-left)/U)**2;
            if(d<min){min=d;nearest=j*w+k;}
          }
      }
      take(nearest);
    }
    const scale=a?255/a:0;
    return {x,y,id:next++,region,r:byte(r*scale),g:byte(g*scale),b:byte(b*scale),a:byte(a/count),
      u:u+su/count,v:v+sv/count};
  };
}

/** `shade`: it lies over solid ground for its colours only, and nothing collides with it. `covered`: such a one lies over it.
 * `clear`: one can see through it somewhere. */
interface Triangle { vertices:[Vertex,Vertex,Vertex]; live:boolean; shade:boolean; covered:boolean; clear:boolean }
/** `over`: the triangle of the ground that needs a shade over it before a point can stand there. */
interface Candidate extends Point { triangle:Triangle; error:number; edge:number; over?:Triangle }
class Queue {
  items:Candidate[]=[];
  push(item:Candidate){
    const q=this.items;
    let i=q.length;
    while(i&&q[(i-1)>>1].error<item.error){q[i]=q[(i-1)>>1];i=(i-1)>>1;}
    q[i]=item;
  }
  pop(){
    const q=this.items,first=q[0],last=q.pop()!;
    if(q.length){
      let i=0;
      while(2*i+1<q.length){
        let j=2*i+1;
        if(j+1<q.length&&q[j+1].error>q[j].error)j++;
        if(q[j].error<=last.error)break;
        q[i]=q[j];i=j;
      }
      q[i]=last;
    }
    return first;
  }
}

const other=(t:Triangle,a:Vertex,b:Vertex)=>t.vertices.find(v=>v!==a&&v!==b)!;
const minArea2=300;

/** How deep a soldier's feet are in the ground when he lands, in world units. */
const DEEP=4;
/** Which side of the ground a soldier meets with his feet is walked on all the time, the others he only bumps into. */
const BUMPED=.15;
/** The length of an edge of the ground, in quarters of a world unit, along which another edge of its triangle is nearer to a
 * point DEEP inside. The game pushes a foot out of the ground through the nearest edge of the one triangle it is in: through an
 * edge inside the ground the soldier goes in deeper, sticks and is thrown back. `weights` are those of the two corners. */
export function shallow(a:Point,b:Point,c:Point,weights:readonly [number,number]) {
  // The cotangent of half the angle at p.
  const half=(p:Point,q:Point,r:Point)=>{
    const x=q.x-p.x,y=q.y-p.y,u=r.x-p.x,v=r.y-p.y;
    return (Math.sqrt((x*x+y*y)*(u*u+v*v))+x*u+y*v)/Math.abs(x*v-y*u);
  };
  const lost=DEEP*(weights[0]*half(a,b,c)+weights[1]*half(b,a,c)),length=Math.sqrt(dist2(a,b));
  return Math.round(4*lost*length/(lost+length));
}
/** The edges of a patch with air on the other side, by the places of their ends in its points, and the weight of each end: up to
 * twice as much where the ground turns up, because he runs into it there. `sides`: every edge of solid ground. */
function openSides({region,points}:Patch,sides:ReadonlySet<string>) {
  const open:[number,number,[number,number]][]=[],index=new Map(points.map((p,i)=>[p,i]));
  for(const ring of [region.outer,...region.holes])ring.forEach((a,i)=>{
    const b=ring[(i+1)%ring.length];
    if(sides.has(way(b,a)))return;
    const walked=b.x-a.x>.8*Math.abs(b.y-a.y)?1:BUMPED;
    const weight=(p:Point,q:Point,r:Point)=>walked*(1+Math.min(1,3*Math.max(0,-Math.atan2(cross(p,q,r),(q.x-p.x)*(r.x-q.x)+(q.y-p.y)*(r.y-q.y)))));
    open.push([index.get(a)!,index.get(b)!,[weight(ring[(i+ring.length-1)%ring.length],a,b),weight(a,b,ring[(i+2)%ring.length])]]);
  });
  return open;
}
const way=(a:Point,b:Point)=>`${a.x},${a.y},${b.x},${b.y}`;

/** `shift` is the texture displacement of a drawing in repeats, whole repeats included. Without it
 * the byte planes of the raster are read, which know it only within one repeat: neighbours are then
 * taken to be less than half a repeat apart. `visible`: the error from which a point is added.
 *
 * Solid ground gets the triangles that carry a soldier best. Where its colours need a point that would make one of them too
 * shallow, the triangle stays and shades without collision are laid over it. */
export function mesh(patches:Patch[],raster:MapRaster,regions:Int32Array,budget:number,shift?:TextureShift,visible=10,shades=true){
  const {planes:p,width:w,height:h,uvScale,left,top}=raster,n=w*h,turn=shift?whole:wrap;
  const [us,vs]=shift??[PLANE.du,PLANE.dv].map(plane=>Float32Array.from(p.subarray(plane*n,(plane+1)*n),byte=>byte/256));
  const sample=sampler(raster,regions,[us,vs],turn),faces=new Set<Triangle>(),edges=[new Map<number,Triangle>(),new Map<number,Triangle>()];
  const pending:Triangle[]=[],queue=new Queue(),open=new Map<number,[number,number]>();
  /** The triangle of the same layer at the other side of an edge, unless it has to stay as it is. */
  const adjacent=(t:Triangle,a:Vertex,b:Vertex)=>{const pair=edges[+t.shade].get(key(b.id,a.id));return pair?.covered?undefined:pair;};
  const footing=(...t:[Vertex,Vertex,Vertex])=>open.size?t.reduce((sum,a,i)=>{
    const b=t[(i+1)%3],weights=open.get(key(a.id,b.id));
    return weights?sum+shallow(a,b,t[(i+2)%3],weights):sum;
  },0):0;
  /** How much more ground is shallow with a new point in a triangle or on one of its edges. */
  function spoils(t:Triangle,p:Point,edge:number){
    if(t.shade)return 0;
    const at={...p,id:-1} as Vertex,i=Math.max(0,edge),a=t.vertices[i],b=t.vertices[(i+1)%3],c=t.vertices[(i+2)%3];
    const rest=footing(b,c,at)+footing(c,a,at)-footing(a,b,c);
    if(edge<0)return rest+footing(a,b,at);
    const d=other(adjacent(t,a,b)!,a,b);
    return rest+footing(a,d,at)+footing(d,b,at)-footing(b,a,d);
  }
  /** The triangle that needs a shade for a point on an edge that has the ground of a shade on one side and bare ground on the other. */
  function bare(t:Triangle,edge:number){
    const pair=shades&&edge>=0&&edges[0].get(key(t.vertices[(edge+1)%3].id,t.vertices[edge].id));
    if(pair&&t.shade===!pair.covered)return t.shade?pair:t;
  }
  function add(a:Vertex,b:Vertex,c:Vertex,shade:boolean){
    const t:Triangle={vertices:[a,b,c],live:true,shade,covered:false,clear:false},of=edges[+shade];
    faces.add(t);pending.push(t);
    of.set(key(a.id,b.id),t);of.set(key(b.id,c.id),t);of.set(key(c.id,a.id),t);
  }
  function remove(t:Triangle){
    const [a,b,c]=t.vertices,of=edges[+t.shade];
    t.live=false;faces.delete(t);
    of.delete(key(a.id,b.id));of.delete(key(b.id,c.id));of.delete(key(c.id,a.id));
  }
  /** Too small or, at under two pixels, too thin for points of its own. */
  const splinter=({vertices:[a,b,c]}:Triangle)=>cross(a,b,c)<Math.max(2*minArea2,2*U*Math.sqrt(Math.max(dist2(a,b),dist2(b,c),dist2(c,a))));
  function cover(t:Triangle){
    t.covered=true;add(...t.vertices,true);
    for(let i=0;i<3;i++){
      const back=key(t.vertices[(i+1)%3].id,t.vertices[i].id),ground=edges[0].get(back),shade=edges[1].get(back);
      // The shade beside it can have points on the edge between them.
      if(shade)pending.push(shade);
      // A splinter would show as a line between two shades.
      if(ground&&!ground.covered&&splinter(ground)&&faces.size<budget)cover(ground);
    }
  }
  function legalise(){
    for(let j=0;j<pending.length;j++){
      const t=pending[j];
      if(!t.live)continue;
      for(let i=0;i<3;i++){
        const a=t.vertices[i],b=t.vertices[(i+1)%3],c=t.vertices[(i+2)%3],pair=adjacent(t,a,b);
        if(!pair)continue; // Ring edges have no twin, even where another region touches.
        const d=other(pair,a,b);
        if(cross(c,d,b)<=0||cross(d,c,a)<=0)continue;
        const better=t.shade?0:footing(a,b,c)+footing(b,a,d)-footing(c,d,b)-footing(d,c,a);
        if(better<0||(!better&&!insideCircle(a,b,c,d)))continue;
        remove(t);remove(pair);
        add(c,d,b,t.shade);add(d,c,a,t.shade);break;
      }
    }
    if(faces.size+2<=budget)for(const t of pending)if(t.live)score(t);
    pending.length=0;
  }
  function score(triangle:Triangle){
    const [a,b,c]=triangle.vertices,area=cross(a,b,c);
    const thin=shades&&!triangle.shade&&isSolid(a.region.label)&&splinter(triangle);
    if(area<2*minArea2&&!thin)return;
    const bu=turn(b.u-a.u),cu=turn(c.u-a.u),bv=turn(b.v-a.v),cv=turn(c.v-a.v);
    const lengths=[dist2(a,b),dist2(b,c),dist2(c,a)].map(l=>U*Math.sqrt(l));
    const y0=Math.max(0,Math.ceil((Math.min(a.y,b.y,c.y)-top)/U-.5));
    const y1=Math.min(h-1,Math.floor((Math.max(a.y,b.y,c.y)-top)/U-.5));
    const x0=Math.max(0,Math.ceil((Math.min(a.x,b.x,c.x)-left)/U-.5));
    const x1=Math.min(w-1,Math.floor((Math.max(a.x,b.x,c.x)-left)/U-.5));
    const best:Candidate={triangle,x:0,y:0,error:0,edge:-1};
    triangle.clear=Math.min(a.a,b.a,c.a)<255;
    for(let row=y0;row<=y1;row++){
      const y=top+U*(row+.5);
      for(let col=x0,i=row*w+x0;col<=x1;col++,i++){
        if(regions[i]!==a.region.id)continue;
        const x=left+U*(col+.5);
        const ab=(b.x-a.x)*(y-a.y)-(b.y-a.y)*(x-a.x),ca=(x-a.x)*(c.y-a.y)-(y-a.y)*(c.x-a.x);
        const bc=area-ab-ca;
        if(ab<0||bc<0||ca<0)continue;
        const l=bc/area,m=ca/area,k=ab/area,alpha=p[i+PLANE.alpha*n],scale=alpha?255/alpha:0;
        if(alpha<255)triangle.clear=true;
        const opacity=a.a*l+b.a*m+c.a*k,seen=Math.max(alpha,opacity)/255;
        const colour=Math.max(Math.abs(a.r*l+b.r*m+c.r*k-p[i+3*n]*scale),
          Math.abs(a.g*l+b.g*m+c.g*k-p[i+4*n]*scale),Math.abs(a.b*l+b.b*m+c.b*k-p[i+5*n]*scale));
        const texture=Math.max(Math.abs(turn(a.u+bu*m+cu*k-us[i])),Math.abs(turn(a.v+bv*m+cv*k-vs[i])));
        // Colour and picture count as far as they can be seen: the colour of faint haze is rounded
        // to a few steps, and nobody sees which.
        const error=Math.max((colour+255*texture)*seen,Math.abs(opacity-alpha));
        if(error<visible||error<=best.error)continue;
        const edge:number=ab<=lengths[0]&&adjacent(triangle,a,b)?0:bc<=lengths[1]&&adjacent(triangle,b,c)?1:ca<=lengths[2]&&adjacent(triangle,c,a)?2:-1;
        const close=edge!==0&&ab<minArea2?0:edge!==1&&bc<minArea2?1:edge!==2&&ca<minArea2?2:-1,over=thin?triangle:bare(triangle,close);
        if(close>=0&&!over)continue;
        if(edge>=0&&!over){
          const u=triangle.vertices[edge],v=triangle.vertices[(edge+1)%3],d=other(adjacent(triangle,u,v)!,u,v);
          if(cross(u,d,{x,y})<minArea2||cross(d,v,{x,y})<minArea2)continue;
        }
        // Without shades a level of the error is worth a unit of shallow ground.
        if(!shades&&spoils(triangle,{x,y},edge)>4*(error-visible))continue;
        best.x=x;best.y=y;best.error=error;best.edge=edge;best.over=over;
      }
    }
    // Give errors spread over large faces more of a limited budget. The stop threshold stays in levels.
    if(best.error){
      if(shades&&!best.over&&spoils(triangle,best,best.edge)>0)best.over=triangle;
      // The error of a splinter shows as a line.
      best.error*=thin?Math.max(...lengths)/U:Math.sqrt(area);queue.push(best);
    }
  }

  const solid=patches.filter(({region})=>isSolid(region.label)),sides=new Set<string>();
  for(const {region} of solid)for(const ring of [region.outer,...region.holes])ring.forEach((p,i)=>sides.add(way(p,ring[(i+1)%ring.length])));
  for(const patch of patches){
    const v=patch.points.map(p=>sample(p,patch.region));
    if(isSolid(patch.region.label))for(const [a,b,weights] of openSides(patch,sides))open.set(key(v[a].id,v[b].id),weights);
    for(const [a,b,c] of patch.faces)add(v[a],v[b],v[c],false);
  }
  legalise();
  let steiner=0,dropped=0;
  while(faces.size+2<=budget&&queue.items.length){
    const point=queue.pop(),{triangle:t,edge}=point;
    if(!t.live||t.covered)continue;
    if(point.over){
      if(point.over.live&&!point.over.covered){cover(point.over);legalise();}
      else score(t);
      continue;
    }
    const i=Math.max(0,edge),a=t.vertices[i],b=t.vertices[(i+1)%3],c=t.vertices[(i+2)%3];
    const v=sample(point,a.region);
    if(edge>=0){
      const pair=adjacent(t,a,b),d=pair&&other(pair,a,b);
      if(!d||cross(a,d,v)<minArea2||cross(d,b,v)<minArea2){score(t);continue;}
      remove(t);remove(pair);add(a,d,v,t.shade);add(d,b,v,t.shade);
    }else {remove(t);add(a,b,v,t.shade);}
    add(b,c,v,t.shade);add(c,a,v,t.shade);
    steiner++;
    legalise();
  }

  const [u0,v0]=raster.uvOffset??[0,0];
  const polygons:PmsPolygon[]=[];
  let laid=0;
  for(const {vertices,shade,covered,clear} of [...faces].sort((a,b)=>+a.shade-+b.shade)){
    const [a,b,c]=vertices,s=cross(a,b,c);
    if(s<1||s<.2*Math.sqrt(Math.max(dist2(a,b),dist2(b,c),dist2(c,a)))){dropped++;continue;}
    // Library median from roundtrip.ts --bounciness (77,423 type-18 polygons).
    const poly=createPolygonFromPoints(vertices,{polyType:shade?3:a.region.label-1,bounciness:3});
    for(let i=0;i<3;i++){
      const src=vertices[i],v=poly.vertices[i];
      // What is laid over ground one can see through has to be all that shows.
      v.color={r:src.r,g:src.g,b:src.b,a:covered&&clear?0:src.a};
      v.u=src.x/uvScale+u0+a.u+turn(src.u-a.u);
      v.v=src.y/(raster.uvScaleY??uvScale)+v0+a.v+turn(src.v-a.v);
    }
    polygons.push(poly);
    if(shade)laid++;
  }
  return {polygons,steiner,dropped,shades:laid};
}
