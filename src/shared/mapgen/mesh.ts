import earcut from 'earcut';
import { cross, dist2, type Point, type Region } from './contours';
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

interface Triangle { vertices:[Vertex,Vertex,Vertex]; live:boolean }
interface Candidate extends Point { triangle:Triangle; error:number; edge:number }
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

/** `shift` is the texture displacement of a drawing in repeats, whole repeats included. Without it
 * the byte planes of the raster are read, which know it only within one repeat: neighbours are then
 * taken to be less than half a repeat apart. `visible`: the error from which a point is added. */
export function mesh(patches:Patch[],raster:MapRaster,regions:Int32Array,budget:number,shift?:TextureShift,visible=10){
  const {planes:p,width:w,height:h,uvScale,left,top}=raster,n=w*h,turn=shift?whole:wrap;
  const [us,vs]=shift??[PLANE.du,PLANE.dv].map(plane=>Float32Array.from(p.subarray(plane*n,(plane+1)*n),byte=>byte/256));
  const sample=sampler(raster,regions,[us,vs],turn),faces=new Set<Triangle>(),edges=new Map<number,Triangle>();
  const pending:Triangle[]=[],queue=new Queue();
  const adjacent=(a:Vertex,b:Vertex)=>edges.get(key(b.id,a.id));
  function add(a:Vertex,b:Vertex,c:Vertex){
    const t:Triangle={vertices:[a,b,c],live:true};
    faces.add(t);pending.push(t);
    edges.set(key(a.id,b.id),t);edges.set(key(b.id,c.id),t);edges.set(key(c.id,a.id),t);
  }
  function remove(t:Triangle){
    const [a,b,c]=t.vertices;
    t.live=false;faces.delete(t);
    edges.delete(key(a.id,b.id));edges.delete(key(b.id,c.id));edges.delete(key(c.id,a.id));
  }
  function legalise(){
    for(let j=0;j<pending.length;j++){
      const t=pending[j];
      if(!t.live)continue;
      for(let i=0;i<3;i++){
        const a=t.vertices[i],b=t.vertices[(i+1)%3],c=t.vertices[(i+2)%3],pair=adjacent(a,b);
        if(!pair)continue; // Ring edges have no twin, even where another region touches.
        const d=other(pair,a,b);
        if(cross(c,d,b)<=0||cross(d,c,a)<=0||!insideCircle(a,b,c,d))continue;
        remove(t);remove(pair);
        add(c,d,b);add(d,c,a);break;
      }
    }
    if(faces.size+2<=budget)for(const t of pending)if(t.live)score(t);
    pending.length=0;
  }
  function score(triangle:Triangle){
    const [a,b,c]=triangle.vertices,area=cross(a,b,c);
    if(area<2*minArea2)return;
    const bu=turn(b.u-a.u),cu=turn(c.u-a.u),bv=turn(b.v-a.v),cv=turn(c.v-a.v);
    const lengths=[dist2(a,b),dist2(b,c),dist2(c,a)].map(l=>U*Math.sqrt(l));
    const y0=Math.max(0,Math.ceil((Math.min(a.y,b.y,c.y)-top)/U-.5));
    const y1=Math.min(h-1,Math.floor((Math.max(a.y,b.y,c.y)-top)/U-.5));
    const x0=Math.max(0,Math.ceil((Math.min(a.x,b.x,c.x)-left)/U-.5));
    const x1=Math.min(w-1,Math.floor((Math.max(a.x,b.x,c.x)-left)/U-.5));
    const best:Candidate={triangle,x:0,y:0,error:0,edge:-1};
    for(let row=y0;row<=y1;row++){
      const y=top+U*(row+.5);
      for(let col=x0,i=row*w+x0;col<=x1;col++,i++){
        if(regions[i]!==a.region.id)continue;
        const x=left+U*(col+.5);
        const ab=(b.x-a.x)*(y-a.y)-(b.y-a.y)*(x-a.x),ca=(x-a.x)*(c.y-a.y)-(y-a.y)*(c.x-a.x);
        const bc=area-ab-ca;
        if(ab<0||bc<0||ca<0)continue;
        const l=bc/area,m=ca/area,k=ab/area,alpha=p[i+PLANE.alpha*n],scale=alpha?255/alpha:0;
        const opacity=a.a*l+b.a*m+c.a*k,seen=Math.max(alpha,opacity)/255;
        const colour=Math.max(Math.abs(a.r*l+b.r*m+c.r*k-p[i+3*n]*scale),
          Math.abs(a.g*l+b.g*m+c.g*k-p[i+4*n]*scale),Math.abs(a.b*l+b.b*m+c.b*k-p[i+5*n]*scale));
        const texture=Math.max(Math.abs(turn(a.u+bu*m+cu*k-us[i])),Math.abs(turn(a.v+bv*m+cv*k-vs[i])));
        // Colour and picture count as far as they can be seen: the colour of faint haze is rounded
        // to a few steps, and nobody sees which.
        const error=Math.max((colour+255*texture)*seen,Math.abs(opacity-alpha));
        if(error<visible||error<=best.error)continue;
        const edge:number=ab<=lengths[0]&&adjacent(a,b)?0:bc<=lengths[1]&&adjacent(b,c)?1:ca<=lengths[2]&&adjacent(c,a)?2:-1;
        if((edge!==0&&ab<minArea2)||(edge!==1&&bc<minArea2)||(edge!==2&&ca<minArea2))continue;
        if(edge>=0){
          const u=triangle.vertices[edge],v=triangle.vertices[(edge+1)%3],d=other(adjacent(u,v)!,u,v);
          if(cross(u,d,{x,y})<minArea2||cross(d,v,{x,y})<minArea2)continue;
        }
        best.x=x;best.y=y;best.error=error;best.edge=edge;
      }
    }
    // Give errors spread over large faces more of a limited budget. The stop threshold stays in levels.
    if(best.error){best.error*=Math.sqrt(area);queue.push(best);}
  }

  for(const patch of patches){
    const v=patch.points.map(p=>sample(p,patch.region));
    for(const [a,b,c] of patch.faces)add(v[a],v[b],v[c]);
  }
  legalise();
  let steiner=0,dropped=0;
  while(faces.size+2<=budget&&queue.items.length){
    const point=queue.pop(),{triangle:t,edge}=point;
    if(!t.live)continue;
    const i=Math.max(0,edge),a=t.vertices[i],b=t.vertices[(i+1)%3],c=t.vertices[(i+2)%3];
    const v=sample(point,a.region);
    if(edge>=0){
      const pair=adjacent(a,b)!,d=other(pair,a,b);
      if(cross(a,d,v)<minArea2||cross(d,b,v)<minArea2){score(t);continue;}
      remove(t);remove(pair);add(a,d,v);add(d,b,v);
    }else {remove(t);add(a,b,v);}
    add(b,c,v);add(c,a,v);
    steiner++;
    legalise();
  }

  const [u0,v0]=raster.uvOffset??[0,0];
  const polygons:PmsPolygon[]=[];
  for(const {vertices} of faces){
    const [a,b,c]=vertices,s=cross(a,b,c);
    if(s<1||s<.2*Math.sqrt(Math.max(dist2(a,b),dist2(b,c),dist2(c,a)))){dropped++;continue;}
    // Library median from roundtrip.ts --bounciness (77,423 type-18 polygons).
    const poly=createPolygonFromPoints(vertices,{polyType:a.region.label-1,bounciness:3});
    for(let i=0;i<3;i++){
      const src=vertices[i],v=poly.vertices[i];
      v.color={r:src.r,g:src.g,b:src.b,a:src.a};
      v.u=src.x/uvScale+u0+a.u+turn(src.u-a.u);
      v.v=src.y/(raster.uvScaleY??uvScale)+v0+a.v+turn(src.v-a.v);
    }
    polygons.push(poly);
  }
  return {polygons,steiner,dropped};
}
