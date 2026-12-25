import { PLANE, UNITS_PER_PIXEL as U, type MapRaster } from './raster';

export interface Point { x:number; y:number }
export interface Region { id:number; label:number; outer:Point[]; holes:Point[][] }
export const labelOf=(kind:number,decor:number)=>kind||(decor&1?4:decor&2?25:decor&4?26:0);
/** Whether a label is ground that something can touch, and not one of the visual kinds. */
export const isSolid=(l:number)=>l>0&&l<=24&&l!==4;
export const cross=(a:Point,b:Point,c:Point)=>(b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);
export const dist2=(a:Point,b:Point)=>(b.x-a.x)**2+(b.y-a.y)**2;
const snap=(x:number)=>Math.round(x*16)/16;

// Keep component numbers for sampling. Two islands of the same kind may have different colours.
// A component of fewer than `least` pixels joins the ground that surrounds it, and a pocket of air
// that small is filled. The smallest go first, so that two specks side by side both go. Only a
// component under three pixels can vanish into the air: a map may be made of small islands.
function components({width:w,height:h,planes:p}:MapRaster,least:number){
  const n=w*h,labels=new Uint8Array(n),ids=new Int32Array(n),queue=new Int32Array(n);
  for(let i=0;i<n;i++)labels[i]=labelOf(p[i],p[n+i]);
  const kinds=[0],border=new Int32Array(256),sizes=[Math.min(3,least)];
  while(sizes.at(-1)!<least)sizes.push(Math.min(least,2*sizes.at(-1)!));
  // The last pass, size zero, numbers what is left.
  for(const size of [...sizes,0]){
    ids.fill(0);
    for(let i=0;i<n;i++){
      const label=labels[i];
      if(ids[i]||(!label&&!size))continue;
      const id=size?1:kinds.push(label)-1;
      let count=1;
      ids[i]=id;queue[0]=i;
      for(let j=0;j<count;j++){
        const k=queue[j],x=k%w;
        if(x&&labels[k-1]===label&&!ids[k-1]){ids[k-1]=id;queue[count++]=k-1;}
        if(x+1<w&&labels[k+1]===label&&!ids[k+1]){ids[k+1]=id;queue[count++]=k+1;}
        if(k>=w&&labels[k-w]===label&&!ids[k-w]){ids[k-w]=id;queue[count++]=k-w;}
        if(k<n-w&&labels[k+w]===label&&!ids[k+w]){ids[k+w]=id;queue[count++]=k+w;}
      }
      if(!size||count>=size)continue;
      border.fill(0);
      for(let j=0;j<count;j++){
        const k=queue[j],x=k%w;
        for(const v of [x?labels[k-1]:0,x+1<w?labels[k+1]:0,labels[k-w]??0,labels[k+w]??0])
          if(v!==label)border[v]++;
      }
      let best=0;
      for(let v=1;v<256;v++)if(border[v]>border[best])best=v;
      if(!best&&count>=3)continue;
      for(let j=0;j<count;j++)labels[queue[j]]=best;
    }
  }
  return {ids,kinds};
}

interface Corner extends Point { smooth:Point; original:Point; edges:Edge[]; outgoing:Side[] }
interface Edge { a:Corner; b:Corner; right:number; left:number; used:boolean }
/** `at` is the place in `raw` of every one of the `points`. Where a loop does not start at its first
 * corner any more, its last place lies beyond the end of `raw` and counts on from the start. */
interface Arc { raw:Corner[]; anchors:number[]; points:Point[]; at:number[]; tolerance:number; surface:boolean; floor:number }
interface Side { arc:Arc; reverse:boolean; id:number; used:boolean }
/** `size` is the area inside the outline before it was simplified. */
interface Ring { sides:Side[]; id:number; sign:number; size:number; points:Point[] }
const start=(s:Side)=>s.reverse?s.arc.raw.at(-1)!:s.arc.raw[0];
const end=(s:Side)=>s.reverse?s.arc.raw[0]:s.arc.raw.at(-1)!;
const direction=(s:Side,atEnd:boolean)=>{
  const raw=s.arc.raw,i=atEnd!==s.reverse?raw.length-1:0;
  const a=raw[i].original,b=raw[i?i-1:1].original;
  const d=a.x<b.x?0:a.y<b.y?1:a.x>b.x?2:3;
  return atEnd?(d+2)%4:d;
};
function area(r:Point[]){
  let sum=0;
  for(let i=0,j=r.length-1;i<r.length;j=i++)sum+=r[j].x*r[i].y-r[j].y*r[i].x;
  return sum/2;
}

/** The outlines of a raster. `least`: components of fewer pixels are not traced; they join what
 * surrounds them. */
export function trace(raster:MapRaster,least=3){
  const {width:w,height:h,left,top,planes}=raster,{ids,kinds}=components(raster,least);
  const corners=new Map<number,Corner>(),cover=planes.subarray(PLANE.cover*w*h);
  const get=(x:number,y:number)=>x>=0&&x<w&&y>=0&&y<h?y*w+x:-1;
  function corner(x:number,y:number){
    const key=y*(w+1)+x,known=corners.get(key);
    if(known)return known;
    const original={x:left+x*U,y:top+y*U};
    const c:Corner={...original,smooth:original,original,edges:[],outgoing:[]};
    const adjacent=[get(x-1,y-1),get(x,y-1),get(x-1,y),get(x,y)];
    const count=adjacent.filter(i=>isSolid(kinds[ids[i]])).length;
    if(count&&count<4){
      const [a,b,d,e]=adjacent.map(i=>cover[i]??0);
      const gx=(b+e-a-d)/2,gy=(d+e-a-b)/2,len=Math.hypot(gx,gy);
      if(len){
        const t=U*Math.max(-.75,Math.min(.75,(127.5-(a+b+d+e)/4)/len))/len;
        c.smooth={x:snap(c.x+gx*t),y:snap(c.y+gy*t)};
      }
    }
    corners.set(key,c);
    return c;
  }
  function link(a:Corner,b:Corner,right:number,left:number){
    const e={a,b,right,left,used:false};
    a.edges.push(e);b.edges.push(e);
  }
  for(let y=0;y<=h;y++)for(let x=0;x<=w;x++){
    const i=y*w+x,id=x<w&&y<h?ids[i]:0;
    const above=y&&x<w?ids[i-w]:0,before=x&&y<h?ids[i-1]:0;
    if(id!==above)link(corner(x,y),corner(x+1,y),id,above);
    if(id!==before)link(corner(x,y),corner(x,y+1),before,id);
  }

  const arcs:Arc[]=[],sides:Side[]=[];
  // Degree four includes checkerboard saddles. Leave isolated loops for the second pass.
  for(const loop of [false,true])for(const c of corners.values()){
    if((c.edges.length===2)!==loop)continue;
    for(const first of c.edges){
      if(first.used)continue;
      const raw=[c],right=c===first.a?first.right:first.left,l=c===first.a?first.left:first.right;
      let e=first,v=c;
      do{
        e.used=true;
        v=v===e.a?e.b:e.a;raw.push(v);
        if(v.edges.length!==2)break;
        e=v.edges[0]===e?v.edges[1]:v.edges[0];
      }while(!e.used);
      // Keep both sides of a sudden transition to invisible collision geometry. Otherwise
      // interpolating alpha from a visible endpoint can paint the entire length of a wall.
      const anchors:number[]=[];
      let previous=-1;
      for(let j=1;j<raw.length;j++){
        const a=raw[j-1].original,b=raw[j].original;
        const x=(a.x+b.x-2*left)/(2*U),y=(a.y+b.y-2*top)/(2*U);
        const mask=(col:number,row:number)=>{
          const i=get(Math.floor(col),Math.floor(row));
          return i>=0&&ids[i]&&planes[PLANE.alpha*w*h+i]<8?1:0;
        };
        const dx=(b.y-a.y)/(2*U),dy=(a.x-b.x)/(2*U);
        const invisible=mask(x+dx,y+dy)+2*mask(x-dx,y-dy);
        if(previous>=0&&previous!==invisible){
          for(const k of [j-3,j+1])if(k>0&&k<raw.length-1)anchors.push(k);
        }
        previous=invisible;
      }
      const arc:Arc={raw,anchors,points:[],at:[],tolerance:0,surface:isSolid(kinds[right])!==isSolid(kinds[l]),floor:+isSolid(kinds[right])-+isSolid(kinds[l])};
      arcs.push(arc);
      for(const reverse of [false,true]){
        const id=reverse?l:right;
        if(!id)continue;
        const s={arc,id,reverse,used:false};
        start(s).outgoing.push(s);sides.push(s);
      }
    }
  }

  const rings:Ring[]=[];
  for(const first of sides){
    if(first.used)continue;
    const path:Side[]=[],seen=new Map<Corner,number>();
    let s=first;
    while(!s.used){
      seen.set(start(s),path.length);
      s.used=true;path.push(s);
      const v=end(s),index=seen.get(v);
      // A hole touching the outer ring at one saddle still needs its own winding.
      if(index!==undefined){
        const part=path.splice(index);
        let sum=0;
        for(const t of part){
          seen.delete(start(t));
          const p=t.arc.raw;
          for(let i=1;i<p.length;i++){
            const a=p[i-1].original,b=p[i].original;
            sum+=(t.reverse?-1:1)*(a.x*b.y-a.y*b.x);
          }
        }
        rings.push({sides:part,id:s.id,sign:Math.sign(sum),size:0,points:[]});
      }
      const d=direction(s,true);
      let best=5;
      for(const next of v.outgoing)if(next.id===first.id){
        const rank=(d+5-direction(next,false))%4;
        if(rank<best){best=rank;s=next;}
      }
    }
  }
  /** `exact`: floors are held to the tolerance like everything else, because they have to meet ground that is there. */
  return {ids,simplify:(tol:number,exact=false)=>simplify(arcs,rings,kinds,tol,exact?1:Math.max(1,Math.min(2,FLOOR/tol)),raster)};
}

/** A corner is kept to follow the outline better when that saves the squared distance of this many
 * corners as far off as the tolerance allows. */
const CORNER_WORTH=3;
/** How far a floor may leave the drawn one, in world units, when that is at most twice the tolerance: every corner on it is one
 * more place to trip over. */
const FLOOR=6;
/** Sums over the corners of an outline before each one: x, y, xx, xy, yy, from its first corner. */
function sumsOf(raw:Corner[]){
  const sums=Array.from({length:5},()=>new Float64Array(raw.length+1)),o=raw[0];
  raw.forEach((c,i)=>{
    const x=c.x-o.x,y=c.y-o.y;
    [x,y,x*x,x*y,y*y].forEach((value,k)=>{sums[k][i+1]=sums[k][i]+value;});
  });
  return sums;
}
/** Keep the fewest corners that leave every corner between two kept ones within the tolerance of
 * the line through them, and of all such choices the one that follows the outline best. Taking the
 * farthest corner first, as Douglas and Peucker do, keeps the tips of every tremble. `wide`: how many times the tolerance a
 * floor may use. */
function reduce(arc:Arc,[sx,sy,sxx,sxy,syy]:Float64Array[],wide:number){
  const {raw:r}=arc,last=r.length-1,o=r[0];
  const cost=new Float64Array(last+1).fill(Infinity),from=new Int32Array(last+1);
  const stops=[...new Set([0,...arc.anchors,last])].sort((a,b)=>a-b);
  cost[0]=0;
  for(let s=1;s<stops.length;s++)for(let i=stops[s-1];i<stops[s];i++)for(const floor of arc.floor&&arc.tolerance&&wide>1?[false,true]:[false]){
    const a=r[i],ax=a.x-o.x,ay=a.y-o.y,t=floor?wide*arc.tolerance:arc.tolerance;
    // The directions from here that pass every corner so far within the tolerance lie between two.
    let lx=0,ly=0,rx=0,ry=0,narrowed=false,reach=0;
    for(let j=i+1;j<=stops[s];j++){
      const x=r[j].x-a.x,y=r[j].y-a.y,d=Math.hypot(x,y);
      if((d>0||j===i+1)&&d>=reach-t&&(!floor||arc.floor*x>Math.abs(y))&&
        (!narrowed||(lx*y-ly*x<=0&&rx*y-ry*x>=0&&(lx+rx)*x+(ly+ry)*y>0))){
        const nx=-y/d,ny=x/d,c=nx*ax+ny*ay;
        const off=t&&d&&nx*nx*(sxx[j]-sxx[i])+2*nx*ny*(sxy[j]-sxy[i])+ny*ny*(syy[j]-syy[i])-
          2*c*(nx*(sx[j]-sx[i])+ny*(sy[j]-sy[i]))+(j-i)*c*c;
        const total=cost[i]+1+(t&&Math.max(0,off)/(CORNER_WORTH*t*t));
        if(total<cost[j]){cost[j]=total;from[j]=i;}
      }
      if(d>reach)reach=d;
      if(d<=t)continue;
      // Not divided by the distance, so that without a tolerance the signs are exact.
      const across=t/d,along=Math.sqrt(1-across*across);
      const x0=x*along-y*across,y0=y*along+x*across,x1=x*along+y*across,y1=y*along-x*across;
      if(!narrowed||lx*y0-ly*x0<0){lx=x0;ly=y0;}
      if(!narrowed||rx*y1-ry*x1>0){rx=x1;ry=y1;}
      narrowed=true;
      if(rx*ly-ry*lx<0)break;
    }
  }
  arc.at=[last];
  while(arc.at[0])arc.at.unshift(from[arc.at[0]]);
  arc.points=arc.at.map(i=>r[i]);
}

interface Segment { a:Point; b:Point; arc:Arc; index:number }
function conflicts({a,b}:Segment,{a:c,b:d}:Segment){
  if(Math.max(a.x,b.x)<Math.min(c.x,d.x)||Math.max(a.y,b.y)<Math.min(c.y,d.y)||
    Math.max(c.x,d.x)<Math.min(a.x,b.x)||Math.max(c.y,d.y)<Math.min(a.y,b.y))return false;
  if(a===c||a===d||b===c||b===d){
    const p=a===c||a===d?a:b,q=p===a?b:a,r=p===c?d:c;
    return !cross(p,q,r)&&(q.x-p.x)*(r.x-p.x)+(q.y-p.y)*(r.y-p.y)>0;
  }
  return cross(a,b,c)*cross(a,b,d)<=0&&cross(c,d,a)*cross(c,d,b)<=0;
}

// A corner's cover is influenced by both adjoining edges. On long straight runs, fit the
// integrated coverage across the edge so a corner bias cannot propagate down the entire run.
function fit(a:Point,b:Point,{width:w,height:h,left,top,planes:p}:MapRaster){
  const vertical=Math.abs(b.y-a.y)>Math.abs(b.x-a.x);
  const x0=vertical?top:left,y0=vertical?left:top;
  const ax=vertical?a.y:a.x,ay=vertical?a.x:a.y,bx=vertical?b.y:b.x,by=vertical?b.x:b.y;
  if(Math.abs(bx-ax)<6*U)return;
  let n=0,sx=0,sy=0,xx=0,xy=0,yy=0;
  const cover=(i:number,j:number)=>i<0||j<0||i>=(vertical?h:w)||j>=(vertical?w:h)?0:
    p[PLANE.cover*w*h+(vertical?i*w+j:j*w+i)]/255;
  for(let i=Math.ceil((Math.min(ax,bx)-x0)/U+1);i<(Math.max(ax,bx)-x0)/U-1.5;i++){
    const x=x0+(i+.5)*U-ax,y=ay+x*(by-ay)/(bx-ax);
    const j=Math.round((y-y0)/U);
    const first=cover(i,j-2),last=cover(i,j+1);
    if(Math.abs(first-last)<.9)continue;
    const sum=first+last+cover(i,j-1)+cover(i,j);
    const offset=y0+(j+(first>last?sum-2:2-sum))*U-y;
    if(Math.abs(offset)>2.5)continue;
    n++;sx+=x;sy+=offset;xx+=x*x;xy+=x*offset;yy+=offset*offset;
  }
  if(n<3)return;
  const slope=(n*xy-sx*sy)/(n*xx-sx*sx),delta=(sy-slope*sx)/n;
  if(yy-slope*xy-delta*sy>n*.25)return;
  const m=(by-ay)/(bx-ax)+slope;
  return {x:vertical?1:-m,y:vertical?-m:1,z:ay+delta-m*ax};
}
// Test both possible filled sides of the two fitted lines against the 4x4 samples.
// This distinguishes a clipped tip from a deliberate bevel, even off the pixel grid.
function matchesCorner(u:Point,q:Point,v:Point,r:MapRaster){
  const {left,top,width:w,height:h,planes}=r;
  const x=Math.round((q.x-left)/U),y=Math.round((q.y-top)/U);
  const sign=Math.sign(cross(u,q,v));
  let inside=0,outside=0;
  for(let row=y-1;row<=y;row++)for(let col=x-1;col<=x;col++){
    const value=row>=0&&row<h&&col>=0&&col<w?planes[PLANE.cover*w*h+row*w+col]:0;
    let count=0;
    for(let i=0;i<16;i++){
      const p={x:left+col*U+(i%4+.5)*U/4,y:top+row*U+((i>>2)+.5)*U/4};
      if(sign*cross(u,q,p)>=0&&sign*cross(q,v,p)>=0)count++;
    }
    inside+=Math.abs(value-count*255/16);
    outside+=Math.abs(value-(16-count)*255/16);
  }
  return Math.min(inside,outside)<40;
}
/** The line nearest to the corners `i` to `j` of an outline, by least squares. */
function through(o:Point,sums:Float64Array[],i:number,j:number){
  const n=j-i+1;
  if(n<4)return;
  const [x,y,xx,xy,yy]=sums.map(s=>(s[j+1]-s[i])/n),angle=Math.atan2(2*(xy-x*y),xx-x*x-yy+y*y)/2;
  const nx=-Math.sin(angle),ny=Math.cos(angle);
  return {x:nx,y:ny,z:nx*(x+o.x)+ny*(y+o.y)};
}
function straighten(arc:Arc,sums:Float64Array[],raster:MapRaster){
  const p=arc.points,last=p.length-1,loop=p[0]===p[last]&&arc.raw[0].edges.length===2,reach=Math.max(2.5,arc.tolerance)**2;
  const lines=p.slice(1).map((b,i)=>(arc.surface?fit(p[i],b,raster):undefined)??through(arc.raw[0],sums,arc.at[i],arc.at[i+1]));
  for(let i=loop?0:1;i<last;i++){
    // The place nearest to both lines. The small weight of where the corner stands decides where
    // along two lines of nearly one direction it goes.
    let xx=.05,xy=0,yy=.05,x=0,y=0;
    for(const l of [lines[i-1]??(i?undefined:lines[last-1]),lines[i]])if(l){
      const n=l.x*l.x+l.y*l.y,d=(l.z-l.x*p[i].x-l.y*p[i].y)/n;
      xx+=l.x*l.x/n;xy+=l.x*l.y/n;yy+=l.y*l.y/n;x+=l.x*d;y+=l.y*d;
    }
    const det=xx*yy-xy*xy,u=(x*yy-y*xy)/det,v=(y*xx-x*xy)/det;
    if((u||v)&&u*u+v*v<=reach)p[i]={x:snap(p[i].x+u),y:snap(p[i].y+v)};
  }
  // A one-pixel bevel can be a sampling artefact. Restore the intersection only if the
  // extra wedge agrees with the measured cover. Never replace a junction.
  const remove=new Set<number>();
  for(let i=loop?0:1;i<(loop?last:last-1);i++){
    const j=(i+1)%last,a=lines[(i+last-1)%last],b=lines[j];
    if(remove.has(i)||remove.has(j)||!a||!b||dist2(p[i],p[j])>12**2)continue;
    const d=a.x*b.y-b.x*a.y;
    if(Math.abs(d)<.25)continue;
    const q={x:snap((a.z*b.y-b.z*a.y)/d),y:snap((a.x*b.z-b.x*a.z)/d)};
    if(Math.max(dist2(q,p[i]),dist2(q,p[j]))>14**2)continue;
    const u=p[(i+last-1)%last],v=p[j+1];
    if(dist2(u,q)<dist2(u,p[i])||dist2(v,q)<dist2(v,p[j]))continue;
    if(matchesCorner(u,q,v,raster)){p[i]=q;remove.add(j);}
  }
  if(loop)p[last]=p[0];
  if(remove.size){
    const kept=(_:unknown,i:number)=>!remove.has(i)&&(!loop||i!==last);
    arc.points=p.filter(kept);arc.at=arc.at.filter(kept);
    if(loop){arc.points.push(arc.points[0]);arc.at.push(arc.at[0]+arc.raw.length-1);}
  }
}
function draw(arc:Arc,raster:MapRaster,wide:number){
  const sums=sumsOf(arc.raw);
  reduce(arc,sums,wide);
  if(arc.tolerance)straighten(arc,sums,raster);
}
// Undo the simplification of single segments and leave the rest of the outline alone: first every
// corner between the two ends comes back, then the ends of what still crosses go to the pixel grid.
function restore(arc:Arc,segments:Set<number>){
  const {raw,points,at}=arc,last=points.length-1,loop=points[0]===points[last];
  const corner=(j:number)=>raw[j]??raw[j-raw.length+1];
  const ends=new Set<number>();
  for(const k of segments)if(at[k+1]-at[k]===1){
    ends.add(k).add(k+1);
    if(loop&&!k)ends.add(last);
    if(loop&&k===last-1)ends.add(0);
  }
  arc.points=[];arc.at=[];
  for(let k=0;k<=last;k++){
    const c=corner(at[k]);
    arc.points.push(ends.has(k)?Object.assign(c,c.original):points[k]);arc.at.push(at[k]);
    if(segments.has(k))for(let j=at[k]+1;j<at[k+1];j++){arc.points.push(corner(j));arc.at.push(j);}
  }
}

function contains(ring:Point[],p:Point){
  let inside=false;
  for(let i=0,j=ring.length-1;i<ring.length;j=i++){
    const a=ring[j],b=ring[i];
    if((a.y>p.y)!==(b.y>p.y)&&p.x<a.x+(b.x-a.x)*(p.y-a.y)/(b.y-a.y))inside=!inside;
  }
  return inside;
}

/** Share of the length of all outlines whose ends were both put back on the pixel grid: there the
 * outline shows the steps of the drawing in place of its smooth edge. */
function stepShare(arcs:Arc[]){
  let steps=0,all=0;
  const reset=(p:Point)=>{
    const {smooth,original}=p as Partial<Corner>;
    if(!smooth||!original||p.x!==original.x||p.y!==original.y)return;
    return smooth.x!==original.x||smooth.y!==original.y;
  };
  for(const {points} of arcs)for(let i=1;i<points.length;i++){
    const length=Math.sqrt(dist2(points[i-1],points[i])),a=reset(points[i-1]),b=reset(points[i]);
    all+=length;
    if(a!==undefined&&b!==undefined&&(a||b))steps+=length;
  }
  return all?steps/all:0;
}

function simplify(arcs:Arc[],rings:Ring[],kinds:number[],tolerance:number,wide:number,raster:MapRaster){
  // An earlier, tighter attempt may have left corners on the pixel grid.
  for(const arc of arcs)for(const c of arc.raw)Object.assign(c,c.smooth);
  const around=({sides}:Ring,outline:(arc:Arc)=>Point[])=>sides.flatMap(({arc,reverse})=>{
    const p=outline(arc);
    return reverse?p.slice(1).reverse():p.slice(0,-1);
  });
  for(const ring of rings)ring.size=Math.abs(area(around(ring,arc=>arc.raw)));
  for(const arc of arcs){arc.tolerance=tolerance;draw(arc,raster,wide);}
  // Validate across regions too, since even two simple rings can cross one another.
  for(let pass=0;;pass++){
    const bad=new Set<Arc>(),crossing=new Map<Arc,Set<number>>(),bins=new Map<number,Segment[]>();
    const report=(arc:Arc,index:number)=>{
      const known=crossing.get(arc);
      if(known)known.add(index);else crossing.set(arc,new Set([index]));
    };
    for(const arc of arcs)for(let i=1;i<arc.points.length;i++){
      const a=arc.points[i-1],b=arc.points[i],edge={a,b,arc,index:i-1};
      if(!dist2(a,b)){report(arc,i-1);continue;}
      for(let y=Math.floor(Math.min(a.y,b.y)/64);y<=Math.floor(Math.max(a.y,b.y)/64);y++)
        for(let x=Math.floor(Math.min(a.x,b.x)/64);x<=Math.floor(Math.max(a.x,b.x)/64);x++){
          const key=y*65536+x;
          let list=bins.get(key);
          if(!list)bins.set(key,list=[]);
          for(const other of list)if(conflicts(edge,other)){report(arc,edge.index);report(other.arc,other.index);}
          list.push(edge);
        }
    }
    const outer=new Map<number,Ring>();
    for(const ring of rings){
      const p=ring.points=around(ring,arc=>arc.points),size=area(p)*ring.sign;
      if(ring.sign>0)outer.set(ring.id,ring);
      // While there is a tolerance to tighten, a small island or hole also keeps its size.
      if(p.length<3||size<=0||(pass<5&&Math.abs(size-ring.size)>.1*ring.size))for(const s of ring.sides)bad.add(s.arc);
    }
    // A long shortcut can jump completely over a small hole without crossing its edges.
    // One that crosses the outline around it is repaired as a crossing first.
    for(const hole of rings)if(hole.sign<0&&hole.points.length>=3&&!hole.sides.some(s=>crossing.has(s.arc))){
      const shell=outer.get(hole.id)!;
      const [a,b]=hole.points;
      if(!contains(shell.points,{x:(a.x+b.x)/2,y:(a.y+b.y)/2})){
        for(const s of shell.sides)bad.add(s.arc);
        for(const s of hole.sides)bad.add(s.arc);
      }
    }
    if(!bad.size&&!crossing.size)break;
    for(const [arc,segments] of crossing)if(pass>=20)bad.add(arc);else if(!bad.has(arc))restore(arc,segments);
    for(const arc of bad){
      arc.tolerance=pass<5?arc.tolerance/2:0;
      if(pass>=6)for(const p of arc.raw)Object.assign(p,p.original);
      draw(arc,raster,wide);
    }
  }
  const regions=new Map<number,Region>();
  let dropped=0;
  for(const {id,sign,points} of rings){
    if(Math.abs(area(points))<6){dropped++;continue;}
    let region=regions.get(id);
    if(!region)regions.set(id,region={id,label:kinds[id],outer:[],holes:[]});
    if(sign>0)region.outer=points;else region.holes.push(points);
  }
  return {regions:[...regions.values()].filter(r=>r.outer.length),dropped,steps:stepShare(arcs)};
}
