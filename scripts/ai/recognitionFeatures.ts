import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import type { PmsMapData } from '../../src/shared/pmsParser';
import { WIDTH, HEIGHT } from '../../src/shared/spatialSamples';

type Review={key:string;mode:'climb'|'ctf';sample:'train'|'test';map:string};
// "map" is for auditing the review. Filenames are never features.
const rows:Review[]=JSON.parse(readFileSync(new URL('./recognition-review.json',import.meta.url),'utf8'));
const reviews=new Map(rows.map(row=>[row.key,row]));
if(reviews.size!==rows.length || rows.some(r=>!['train','test'].includes(r.sample)||!['ctf','climb'].includes(r.mode)))
  throw new Error('Invalid recognition review');

/** Recheck the fold on every training run. Changes to a user's sources, tags
 * or known authors can move entire families into another partition. */
export function recognitionReview(key:string,holdout:boolean,hasOwnerLabel:boolean) {
  const row=reviews.get(key);
  if(!row||hasOwnerLabel)return;
  if(row.sample==='train'&&!holdout)return {reviewedMode:row.mode};
  if(row.sample==='test'&&holdout)return {evaluation:row.mode};
}

/** Distances between starts and objectives, not just how many of each.
 * A pair of adjacent flags at the end of a route looks very different from
 * flags near two different bases. Use dimensionless, reflection-invariant
 * distances. Missing starts must be distinguishable from colocated starts. */
export function recognitionFeatures(map:PmsMapData,raster:string) {
  const {width,height}=map.polyBounds;
  const diagonal=Math.hypot(width,height)||1;
  const groups=[1,2,5,6].map(team=>{
    const points=map.spawnpoints.filter(p=>p.active&&p.team===team);
    if(!points.length)return;
    return {x:points.reduce((s,p)=>s+p.x,0)/points.length,y:points.reduce((s,p)=>s+p.y,0)/points.length,
      count:points.length};
  });
  const context:number[]=[];
  for(const [a,b] of [[0,1],[2,3],[0,2],[0,3],[1,2],[1,3]]){
    const u=groups[a],v=groups[b];
    if(!u||!v){context.push(-1,-1,-1);continue;}
    const x=Math.abs(u.x-v.x),y=Math.abs(u.y-v.y);
    context.push(Math.min(1,x/(width||1)),Math.min(1,y/(height||1)),Math.min(1,Math.hypot(x,y)/diagonal));
  }
  const alpha=groups[0]?.count??0,bravo=groups[1]?.count??0;
  context.push(Math.min(alpha,bravo)/Math.max(1,alpha,bravo));
  // HTF uses the neutral flag. Dodgeball courts often separate teams with
  // a player-only wall near midfield. Distinguish that barrier from many
  // small player-only decorations placed along the outer edges of a map.
  const a=groups[0],b=groups[1];
  let barrier=0;
  if(a&&b&&height>0)for(const poly of map.polygons??[]){
    if(poly.polyType!==2)continue;
    const xs=poly.vertices.map(v=>v.x),ys=poly.vertices.map(v=>v.y);
    const x=(Math.min(...xs)+Math.max(...xs))/2;
    if(Math.abs(x-(a.x+b.x)/2)>.2*Math.abs(a.x-b.x))continue;
    barrier=Math.max(barrier,(Math.max(...ys)-Math.min(...ys))/height);
  }
  context.push(+map.spawnpoints.some(s=>s.active&&s.team===14),Math.min(1,barrier));
  const terrain=Buffer.from(raster,'base64').subarray(0,WIDTH*HEIGHT);
  if(terrain.length!==WIDTH*HEIGHT)throw new Error('Incomplete terrain raster');
  const mirror=Buffer.alloc(terrain.length);
  let mismatch=0,occupation=0,edgesX=0,edgesY=0;
  for(let y=0;y<HEIGHT;y++)for(let x=0;x<WIDTH;x++){
    const i=y*WIDTH+x;
    mirror[i]=terrain[y*WIDTH+WIDTH-1-x];
    mismatch+=Math.abs(terrain[i]-mirror[i]);
    occupation+=terrain[i];
    if(x)edgesX+=Math.abs(terrain[i]-terrain[i-1]);
    if(y)edgesY+=Math.abs(terrain[i]-terrain[i-WIDTH]);
  }
  const span=255*terrain.length;
  context.push(mismatch/span,occupation/span,edgesX/span,edgesY/span);
  // The encoder sees horizontal flips. Exclude both orientations of a
  // training field from independent classification metrics.
  const geometry=createHash('sha256').update(mirror.compare(terrain)<0?mirror:terrain).digest('hex');
  return {context,geometry};
}
