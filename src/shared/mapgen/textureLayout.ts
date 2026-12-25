/** From a drawn texture field to texture coordinates: the displacement the vectoriser reads.
 * What the field is, and how library maps are measured, is described in texturePlanes.ts. */
import { PLANE, UNITS_PER_PIXEL, type MapRaster } from './raster';
import { PLAIN_SLOPES as PLAIN, TEXTURE_LEVELS, TEXTURE_ZERO } from './texturePlanes';

/** Planes of a drawn map: ja, jb, jc, jd, then four pairs of cosine and sine: the phase of u and of
 * v in the picture, and the phase of their displacement against the plain mapping. The network
 * answers with a short vector where it cannot know a phase. On plain ground the displacement is
 * steady and the picture phase runs through every value; on bent ground it is the other way round. */
export const DRAWN_TEXTURE_PLANES=12;

export interface TextureField {
  width:number; height:number;
  /** ja, jb, jc, jd as plain numbers: four planes of width × height values, one after another. */
  slope:Float32Array;
  /** Eight planes: cosine and sine of the picture phase of u, then of v, then the same of the
   * displacement phase of u and of v. A short vector means "not sure". */
  phase:Float32Array;
}

/** The field of a drawn map, from the twelve byte planes the worker writes. */
export function drawnTextureField(planes:Uint8Array,width:number,height:number):TextureField {
  const area=width*height,slope=new Float32Array(4*area),phase=new Float32Array(8*area);
  for(let i=0;i<4*area;i++)slope[i]=(planes[i]-TEXTURE_ZERO)/TEXTURE_LEVELS;
  for(let i=0;i<8*area;i++)phase[i]=Math.max(-1,Math.min(1,(planes[4*area+i]-128)/127));
  return {width,height,slope,phase};
}

/** How far the texture is moved against the plain mapping, for u and for v: one value per pixel in
 * repeats, whole repeats included, so that neighbours can simply be compared. */
export type TextureShift=readonly Float32Array[];
export interface DisplacementReport {
  shift:TextureShift;
  /** How far the field is from a plain mapping on average: 0 plain, 1 and more strongly bent. */
  strength:number;
  /** Share of the ground where the field says which part of the picture is shown. */
  anchored:number;
}
/** A drawn slope this close to plain counts as exactly plain, so plain ground stays undistorted. */
const SNAP=.08;
/** A phase vector at least this long counts as certain. */
const CERTAIN=.6;

const wrap=(n:number)=>n-Math.round(n);
/** Pixels per cell of the grid the displacement is solved on. It is smooth, and solving is the slow part. */
const COARSE=4;
/** How strongly a certain phase holds the solution against one step of slope, for a texture of 128
 * units per repeat. The phases of a drawing are off by a share of a repeat that differs from place
 * to place, and a stronger tie passes that on as a bent texture. The README has the numbers. */
const PULL=.1;
/** A tie is let go as it asks for a change of slope this large. The phases of a drawing can want one
 * place of the picture here and another one beside it, and only a smear shows both. */
const ASKED=.5;
/** Below this share of the larger stretch the smaller one is no stretch a texture has on ground. */
const SHORT=.6;
/** The least and the most texture per unit of ground, against the plain mapping. */
const LEAST=.75,MOST=1.6;

/** The slopes ja, jb, jc, jd of a texture that is not pulled into stripes. The network learns slopes
 * as a mean over nine by nine pixels, and where the texture turns or changes its hand that mean is
 * short in one direction. The turn and the larger stretch are kept, and a direction that is too
 * short gets the larger one. `hand` is 1, or -1 for a mirrored texture. */
function restore([a,b,c,d]:number[],hand:number):number[] {
  // A matrix is a turn and a mirrored turn, one on top of the other: its two stretches are the sum
  // and the difference of their sizes.
  const turn=Math.hypot(a+d,c-b)/2,mirror=Math.hypot(a-d,c+b)/2;
  const larger=turn+mirror,smaller=(turn-mirror)*hand;
  if(smaller>=SHORT*larger&&larger>=LEAST&&larger<=MOST)return [a,b,c,d];
  const long=Math.max(LEAST,Math.min(MOST,larger));
  const other=hand*(smaller<SHORT*larger?long:Math.min(long,Math.max(SHORT*long,smaller)));
  const t=(long+other)/2,m=(long-other)/2;
  const [tc,ts]=turn>1e-6?[(a+d)/2/turn,(c-b)/2/turn]:[1,0],[mc,ms]=mirror>1e-6?[(a-d)/2/mirror,(c+b)/2/mirror]:[-1,0];
  return [t*tc+m*mc,m*ms-t*ts,m*ms+t*ts,t*tc-m*mc];
}

/** Only the occupied cells of one piece. A missing neighbour points back to the cell itself,
 * contributing zero to the difference in the inner loop of the solver. */
interface Grid {
  left:Int32Array; right:Int32Array; up:Int32Array; down:Int32Array;
  /** Per axis (u, v): how the displacement changes per world unit along x and along y. */
  gx:Float32Array[]; gy:Float32Array[];
  /** Per axis: the phase in repeats and the strength of the tie. */
  phase:Float32Array[]; weight:Float32Array[];
}

/** Flood at pixel resolution. Two islands can even occupy the same coarse cell, so lend the
 * cell index to one piece at a time, through to the last interpolation back to pixels. */
function* pieces(mask:Uint8Array,W:number,w:number,h:number) {
  const queue=new Int32Array(mask.length),cells=new Int32Array(w*h),index=new Int32Array(w*h).fill(-1);
  for(let start=0;start<mask.length;start++){
    if(!mask[start])continue;
    let tail=1,n=0;
    queue[0]=start;mask[start]=2;
    for(let head=0;head<tail;head++){
      const i=queue[head],x=i%W,cell=Math.floor(i/(W*COARSE))*w+Math.floor(x/COARSE);
      if(index[cell]<0){index[cell]=n;cells[n++]=cell;}
      if(x>0&&mask[i-1]===1){mask[i-1]=2;queue[tail++]=i-1;}
      if(x+1<W&&mask[i+1]===1){mask[i+1]=2;queue[tail++]=i+1;}
      if(i>=W&&mask[i-W]===1){mask[i-W]=2;queue[tail++]=i-W;}
      if(i+W<mask.length&&mask[i+W]===1){mask[i+W]=2;queue[tail++]=i+W;}
    }
    // Keep the solver's traversal in raster order regardless of the shape of the flood.
    const occupied=cells.subarray(0,n).sort();
    for(let i=0;i<n;i++)index[cells[i]]=i;
    yield {pixels:queue.subarray(0,tail),cells:occupied,index};
    for(let i=0;i<tail;i++)mask[queue[i]]=0;
    for(let i=0;i<n;i++)index[cells[i]]=-1;
  }
}

/** The two learned phases differ by an offset and, because the scale is rounded, a slow drift.
 * Sum their circular differences by column (u) or row (v) so each trial costs at most one side
 * of the raster. No evidence on this piece means no correction. */
function alignment(field:TextureField,pixels:Int32Array,axis:number,plain:Float64Array,repeat:number) {
  const none={shift:0,drift:0};
  if(pixels.length<32)return none;
  const {width:W,height:H,phase}=field,area=W*H;
  const re=new Float64Array(plain.length),im=new Float64Array(plain.length);
  let count=0,lo=plain.length,hi=-1;
  for(let k=0;k<pixels.length;k++){
    const i=pixels[k],j=i+2*axis*area;
    const a=phase[j],b=phase[j+area],c=phase[j+4*area],d=phase[j+5*area];
    if(a*a+b*b<CERTAIN*CERTAIN||c*c+d*d<CERTAIN*CERTAIN)continue;
    const x=axis?Math.floor(i/W):i%W,angle=Math.atan2(b,a)-plain[x]-Math.atan2(d,c);
    re[x]+=Math.cos(angle);im[x]+=Math.sin(angle);
    lo=Math.min(lo,x);hi=Math.max(hi,x);count++;
  }
  if(count<32)return none;
  // Undo each candidate drift. The length of the resultant measures agreement even across wraps,
  // and its direction gives the best constant rotation. Half a log-scale bin is 2^(1/32) - 1.
  const bound=.023*2*Math.PI*UNITS_PER_PIXEL/repeat;
  let best=0,shift=0,drift=0;
  const tryDrift=(rate:number)=>{
    let sx=0,sy=0;
    for(let x=lo;x<=hi;x++){
      const cos=Math.cos(rate*x),sin=Math.sin(rate*x);
      sx+=re[x]*cos+im[x]*sin;sy+=im[x]*cos-re[x]*sin;
    }
    const score=Math.hypot(sx,sy);
    if(score>best){best=score;shift=Math.atan2(sy,sx);drift=rate;}
  };
  tryDrift(0);
  // Sample at most an eighth of a turn apart across the overlap, then refine the best peak.
  // Keep a constant fit when the remaining scatter is below the precision of the phase bytes.
  if(hi>lo&&best<count*.99999){
    const ticks=Math.ceil(bound*(hi-lo)*8/(2*Math.PI));
    let step=bound/ticks;
    for(let k=-ticks;k<=ticks;k++)tryDrift(k*step);
    for(let pass=0;pass<3;pass++){
      const centre=drift;
      step/=8;
      for(let k=-7;k<=7;k++)if(Math.abs(centre+k*step)<=bound)tryDrift(centre+k*step);
    }
  }
  return best>=.5*count?{shift,drift}:none;
}

/** The displacement of one axis on the grid, in world units.
 *
 * Least squares of: the difference of two neighbours is what the slopes say, and a tied cell has
 * its phase. Only neighbours inside the ground are compared, so pieces of ground that do not
 * touch never influence each other. `repeat` is the world units of one texture repeat. */
function settle(grid:Grid,axis:number,repeat:number,limit:number):Float32Array {
  const {left,right,up,down}=grid,n=left.length,gx=grid.gx[axis],gy=grid.gy[axis];
  const weight=grid.weight[axis],phase=grid.phase[axis],base=new Float32Array(n),target=new Float32Array(n),held=new Float32Array(n);
  const step=COARSE*UNITS_PER_PIXEL;
  for(let i=0;i<n;i++){
    const x=right[i],y=down[i];
    if(x!==i){const g=step*.5*(gx[i]+gx[x]);base[i]-=g;base[x]+=g;}
    if(y!==i){const g=step*.5*(gy[i]+gy[y]);base[i]-=g;base[y]+=g;}
  }
  const d=new Float32Array(n),r=new Float32Array(n),p=new Float32Array(n),q=new Float32Array(n),rhs=new Float32Array(n);
  /** Conjugate gradients from the current `d`. `tie` is the strength of the ties, 0 for slopes alone. */
  const run=(tie:number,steps:number)=>{
    const apply=(v:Float32Array,to:Float32Array)=>{
      for(let i=0;i<n;i++)to[i]=(4+tie*held[i])*v[i]-v[left[i]]-v[right[i]]-v[up[i]]-v[down[i]];
    };
    for(let i=0;i<n;i++)rhs[i]=base[i]+tie*held[i]*target[i];
    apply(d,q);
    let rr=0,scale=0;
    for(let i=0;i<n;i++){r[i]=rhs[i]-q[i];p[i]=r[i];rr+=r[i]*r[i];scale+=rhs[i]*rhs[i];}
    const stop=Math.max(1e-12,scale*1e-8);
    for(let it=0;it<steps&&rr>stop;it++){
      apply(p,q);
      let pq=0;
      for(let i=0;i<n;i++)pq+=p[i]*q[i];
      if(!(pq>0))break;
      const a=rr/pq;
      let next=0;
      for(let i=0;i<n;i++){d[i]+=a*p[i];r[i]-=a*q[i];next+=r[i]*r[i];}
      const b=next/rr;
      rr=next;
      for(let i=0;i<n;i++)p[i]=r[i]+b*p[i];
    }
  };
  // The error of a phase is a share of a repeat: in units it grows with the texture.
  const hold=PULL*(128/repeat)**2;
  // Slopes alone. The answer is free up to one constant per piece of ground, which never shows.
  run(0,limit);
  const start=weight.findIndex(v=>v>0);
  if(start<0)return d;
  // Move the piece as a whole to where its ties want it on average.
  let sx=0,sy=0;
  for(let i=0;i<n;i++){
    if(!weight[i])continue;
    const angle=2*Math.PI*(phase[i]-d[i]/repeat);
    sx+=weight[i]*Math.cos(angle);sy+=weight[i]*Math.sin(angle);
  }
  const shift=repeat*Math.atan2(sy,sx)/(2*Math.PI);
  for(let i=0;i<n;i++)d[i]+=shift;
  const seen=new Uint8Array(n),queue=new Int32Array(n),gaps=new Int32Array(n);
  for(let round=0;round<2;round++){
    // Follow confident paths first. Across gaps carry the change in the integrated slopes, without
    // adding a tie. When confidence returns choose the repeat nearest that prediction.
    seen.fill(0);
    let head=0,tail=1,first=0,last=0;
    queue[0]=start;seen[start]=1;
    target[start]=d[start]+repeat*wrap(phase[start]-d[start]/repeat);
    while(head<tail||first<last){
      const i=head<tail?queue[head++]:gaps[first++];
      for(const j of [left[i],right[i],up[i],down[i]]){
        if(seen[j])continue;
        seen[j]=1;
        const expected=target[i]+(d[j]-d[i]);
        if(weight[j]){
          target[j]=expected+repeat*wrap(phase[j]-expected/repeat);
          queue[tail++]=j;
        }else{
          target[j]=expected;gaps[last++]=j;
        }
      }
    }
    /** The change of slope that the ties of a cell and of its neighbours ask for. */
    const asked=(i:number,a:number,b:number)=>Math.max(...[a,b].map(j=>
      weight[j]?Math.abs(target[j]-d[j]-target[i]+d[i])/step:0));
    for(let i=0;i<n;i++)if(weight[i]){
      const x=asked(i,left[i],right[i]),y=asked(i,up[i],down[i]);
      held[i]=weight[i]*Math.max(0,1-(x*x+y*y)/ASKED**2);
    }
    run(hold,Math.ceil(limit/2));
  }
  return d;
}

/** Every pixel of air takes the shift of the painted pixel nearest to it. The vectoriser fills
 * pockets of air and moves outlines into it. */
function spread(seen:Uint8Array,W:number,shift:TextureShift) {
  const queue=new Int32Array(seen.length);
  let tail=0;
  for(let i=0;i<seen.length;i++)if(seen[i])queue[tail++]=i;
  for(let head=0;head<tail;head++){
    const i=queue[head],x=i%W;
    for(const j of [x>0?i-1:-1,x+1<W?i+1:-1,i-W,i+W]){
      if(j<0||j>=seen.length||seen[j])continue;
      seen[j]=1;queue[tail++]=j;
      for(const plane of shift)plane[j]=plane[i];
    }
  }
}

/** The texture displacement of a raster from a texture field.
 *
 * The slopes say how the displacement changes from place to place. Integrating them is a Poisson
 * problem on the drawn pixels: least squares, solved by conjugate gradients on a grid of sixteen
 * world units, each connected piece of ground on its own. Where the field is certain about a phase
 * the solution is tied to it, so a band of the picture lands where the field put it. Elsewhere the
 * texture keeps the direction and stretch of the slopes, which is all that shows on an even
 * texture.
 *
 * Displacement is measured against the plain mapping of the raster, `uvOffset` included, exactly
 * as the vectoriser reads it afterwards. */
export function textureDisplacement(raster:MapRaster,field:TextureField):DisplacementReport {
  const {width:W,height:H,planes,left,top}=raster,area=W*H,offset=raster.uvOffset??[0,0];
  if(field.width!==W||field.height!==H)throw Error('The texture field does not fit the raster');
  const w=W/COARSE,h=H/COARSE;
  // Conjugate gradients need about as many steps as the ground is long in cells. They stop
  // earlier once the answer no longer changes.
  const iterations=Math.min(6000,300+6*Math.max(w,h));
  const alpha=planes.subarray(PLANE.alpha*area,(PLANE.alpha+1)*area);
  const kind=planes.subarray(PLANE.kind*area,(PLANE.kind+1)*area),decor=planes.subarray(PLANE.decor*area,(PLANE.decor+1)*area);
  const du=new Float32Array(area),dv=new Float32Array(area);
  const scales=[raster.uvScale,raster.uvScaleY??raster.uvScale];
  const plainer=(v:number,c:number)=>{
    // Plain, or plain and mirrored: both are exact mappings a mapper gets without bending anything.
    if(c===1||c===2)return Math.abs(v)<SNAP?0:v;
    return Math.abs(v-1)<SNAP?1:Math.abs(v+1)<SNAP?-1:v;
  };
  // Pixel centres in the plain mapping, including both the frame position and the map offset.
  const plain=scales.map((repeat,axis)=>Float64Array.from({length:axis?H:W},(_,x)=>
    2*Math.PI*(((axis?top:left)+(x+.5)*UNITS_PER_PIXEL)/repeat+offset[axis])));
  const mask=new Uint8Array(area);
  for(let i=0;i<area;i++)if(alpha[i]||kind[i]||decor[i])mask[i]=1;
  const painted=Uint8Array.from(mask);
  let ground=0,strength=0,anchored=0;
  for(const {pixels,cells,index} of pieces(mask,W,w,h)){
    const n=cells.length,pair=()=>[new Float32Array(n),new Float32Array(n)];
    const grid:Grid={left:new Int32Array(n),right:new Int32Array(n),up:new Int32Array(n),down:new Int32Array(n),
      gx:pair(),gy:pair(),phase:pair(),weight:pair()};
    const fit=scales.map((repeat,axis)=>alignment(field,pixels,axis,plain[axis],repeat));
    const slopes:number[][]=[];
    let bend=0,moved=false,mirrored=0;
    for(let i=0;i<n;i++){
      const cell=cells[i],x=cell%w,y=Math.floor(cell/w);
      grid.left[i]=x>0&&index[cell-1]>=0?index[cell-1]:i;
      grid.right[i]=x+1<w&&index[cell+1]>=0?index[cell+1]:i;
      grid.up[i]=y>0&&index[cell-w]>=0?index[cell-w]:i;
      grid.down[i]=y+1<h&&index[cell+w]>=0?index[cell+w]:i;
      let count=0;
      const sum=[0,0,0,0],vector=[0,0,0,0];
      for(let k=0;k<COARSE*COARSE;k++){
        const px=COARSE*x+k%COARSE,py=COARSE*y+Math.floor(k/COARSE),p=py*W+px;
        if(mask[p]!==2)continue;
        count++;
        for(let c=0;c<4;c++)sum[c]+=field.slope[c*area+p];
        for(let axis=0;axis<2;axis++){
          const j=2*axis*area+p,t=axis?py:px;
          const cos=field.phase[j],sin=field.phase[j+area],length=Math.hypot(cos,sin);
          const cosD=field.phase[j+4*area],sinD=field.phase[j+5*area],lengthD=Math.hypot(cosD,sinD);
          // Both forms now refer to the same mapping. The surer one counts.
          const best=Math.max(length,lengthD);
          if(best<CERTAIN)continue;
          const angle=length>lengthD?Math.atan2(sin,cos)-plain[axis][t]:
            Math.atan2(sinD,cosD)+fit[axis].shift+fit[axis].drift*t;
          vector[2*axis]+=Math.cos(angle)*Math.min(1,best);vector[2*axis+1]+=Math.sin(angle)*Math.min(1,best);
        }
      }
      const value=sum.map((v,c)=>plainer(v/count,c));
      for(let c=0;c<4;c++)bend+=Math.min(Math.abs(value[c]-PLAIN[c]),c===0||c===3?Math.abs(value[c]+PLAIN[c]):Infinity);
      slopes.push(value);
      if(value[0]*value[3]<value[1]*value[2])mirrored++;
      for(let axis=0;axis<2;axis++){
        // Pixels that disagree cancel: a tie only counts where the phase is steady over the cell.
        const length=Math.hypot(vector[2*axis],vector[2*axis+1])/count;
        if(length<CERTAIN)continue;
        const phase=Math.atan2(vector[2*axis+1],vector[2*axis])/(2*Math.PI);
        grid.phase[axis][i]=phase;grid.weight[axis][i]=length*length;
      }
    }
    // Drawings change between a texture and its mirror image within one piece of ground, and the
    // texture has no width where they meet. Which of the two is shown hardly anybody sees, so the
    // whole piece takes the one most of it has. Library maps mirror along u, and the other axis
    // keeps the bands of the picture where they are.
    const hand=2*mirrored>n?-1:1;
    for(let i=0;i<n;i++){
      const [a,b,c,d]=slopes[i],turned=(a*d-b*c)*hand<0;
      const [ja,jb,jc,jd]=restore(turned?[-a,-b,c,d]:slopes[i],hand);
      if(turned)grid.weight[0][i]=0;
      // The slopes are of the texture coordinate. Displacement is what is left after the plain mapping.
      grid.gx[0][i]=ja-1;grid.gy[0][i]=jb;grid.gx[1][i]=jc;grid.gy[1][i]=jd-1;
      for(let axis=0;axis<2;axis++)if(grid.weight[axis][i]){
        anchored+=.5;
        if(Math.abs(grid.phase[axis][i])>.012)moved=true;
      }
    }
    ground+=n;strength+=bend;
    // Leave plain pieces exactly plain, even when other pieces are bent.
    if(bend<.004*4*n&&!moved)continue;
    const [u,v]=scales.map((repeat,axis)=>settle(grid,axis,repeat,iterations));
    // Bilinear weights among the cells of this piece only. The pixel's own cell always contributes.
    for(let k=0;k<pixels.length;k++){
      const i=pixels[k],x=i%W,y=Math.floor(i/W);
      const fx=Math.max(0,Math.min(w-1,(x+.5)/COARSE-.5)),fy=Math.max(0,Math.min(h-1,(y+.5)/COARSE-.5));
      const x0=Math.floor(fx),y0=Math.floor(fy),x1=Math.min(w-1,x0+1),y1=Math.min(h-1,y0+1),tx=fx-x0,ty=fy-y0;
      let su=0,sv=0,total=0;
      const take=(cell:number,weight:number)=>{
        const j=index[cell];
        if(j>=0){su+=u[j]*weight;sv+=v[j]*weight;total+=weight;}
      };
      take(y0*w+x0,(1-tx)*(1-ty));take(y0*w+x1,tx*(1-ty));take(y1*w+x0,(1-tx)*ty);take(y1*w+x1,tx*ty);
      du[i]=su/total/scales[0];dv[i]=sv/total/scales[1];
    }
  }
  spread(painted,W,[du,dv]);
  return {shift:[du,dv],strength:ground?strength/(4*ground):0,anchored:ground?anchored/ground:0};
}

/** Share of the visible ground on which the texture is smeared: pulled in some direction to more
 * than twice its usual size, or squeezed to less than half of it. `made` are the texture planes of
 * the finished polygons, as in `bentPlainGround`. */
export function smearedGround(made:Uint8Array,{width,height,planes}:MapRaster):number {
  const area=width*height;
  let ground=0,smeared=0;
  for(let i=0;i<area;i++){
    if(!planes[PLANE.kind*area+i]||planes[PLANE.alpha*area+i]<=16)continue;
    ground++;
    const [a,b,c,d]=[0,1,2,3].map(p=>(made[p*area+i]-TEXTURE_ZERO)/TEXTURE_LEVELS);
    const turn=Math.hypot(a+d,c-b)/2,mirror=Math.hypot(a-d,c+b)/2;
    if(Math.abs(turn-mirror)<.5||turn+mirror>2)smeared++;
  }
  return ground?smeared/ground:0;
}

/** Share of the ground drawn with a plain texture on which the finished polygons stretch, lean or
 * squeeze it by more than .15, which one begins to see. */
export function bentPlainGround(made:Uint8Array,raster:MapRaster,field:TextureField):number {
  const {width,height,planes}=raster,area=width*height;
  // Mirrored counts as plain, as when the shift is solved.
  const off=(ja:number,jb:number,jc:number,jd:number)=>
    Math.max(Math.abs(Math.abs(ja)-1),Math.abs(jb),Math.abs(jc),Math.abs(Math.abs(jd)-1));
  const of=(i:number,c:number)=>(made[c*area+i]-TEXTURE_ZERO)/TEXTURE_LEVELS;
  const {slope}=field;
  let ground=0,bent=0;
  for(let i=0;i<area;i++){
    if(!planes[PLANE.kind*area+i]||planes[PLANE.alpha*area+i]<=16)continue;
    if(off(slope[i],slope[area+i],slope[2*area+i],slope[3*area+i])>=SNAP)continue;
    ground++;
    if(off(of(i,0),of(i,1),of(i,2),of(i,3))>.15)bent++;
  }
  return ground?bent/ground:0;
}
