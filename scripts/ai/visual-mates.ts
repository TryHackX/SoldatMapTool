/** Which scenery pictures stand together on the maps of the library: the editor suggests them as companions. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setImmediate } from 'node:timers/promises';
import { normalizeConfig } from '../../src/server/appConfig';
import { groupFamilies } from '../../src/server/climbCollections';
import { SoldatMapScanner } from '../../src/server/soldatScanner';
import { trainingWeight } from '../../src/shared/spatialSamples';
import { trainingLibrary, type Excluded } from '../../src/server/trainingStore';
import { UserDataStore } from '../../src/server/userDataStore';
import type { MapIndexEntry } from '../../src/shared/apiTypes';
import { computePropCorners, isPropRenderable, parsePmsFull, PROP_COORD_LIMIT, type PmsMapData, type PmsProp } from '../../src/shared/pmsParser';
import type { VisualItem, VisualModel } from '../../src/shared/visualModel';

type Observation = { x:number; y:number; name:string; radius:number; support:'floor'|'ceiling'|'air' };
type Moments = { mass:number; links:Map<string,number> };
type Item = Pick<VisualItem, 'name'|'footX'|'footY'|'roles'>;
const air = new Set(['sun', 'moon', 'glow', 'cloud']);

/** Where a prop touches the ground, hangs or floats: distances are counted between these points. */
export function observeProp(p: PmsProp, item: Item): Observation|undefined {
  const w=p.width||64,h=p.height||64,sx=w*p.scaleX,sy=h*p.scaleY;
  const width=Math.abs(sx), height=Math.abs(sy);
  if (!Number.isFinite(sx+sy+p.rotation+p.x+p.y) || Math.min(width,height)<1 ||
      Math.max(width,height)>1200 || p.alpha<22) return;
  const corners=computePropCorners(p.x,p.y,w,h,p.scaleX,p.scaleY,p.rotation);
  const role=item.roles![0].role;
  const support=air.has(role)?'air':role==='vine'||role==='shadow'?'ceiling':'floor';
  const u=support==='floor'?item.footX??.5:.5;
  const v=support==='floor'?item.footY??1:support==='air'?.5:0;
  const x=corners[0]+u*(corners[2]-corners[0])+v*(corners[6]-corners[0]);
  const y=corners[1]+u*(corners[3]-corners[1])+v*(corners[7]-corners[1]);
  // Invalid old PMS records can contain finite but unrenderable coordinates
  // well outside the integer range of a spatial grid.
  if(!(Math.abs(x)<PROP_COORD_LIMIT && Math.abs(y)<PROP_COORD_LIMIT))return;
  const radius=Math.min(75, .32*width+.15*height);
  return {name:item.name,x,y,radius,support};
}

/** Closest two distinct local companions, scored in world units. Repeated grass
 * decals and large same-map sets must not outweigh genuine spatial proximity. */
function neighbors(rows: Observation[], visit: (a:Observation,b:Observation,strength:number)=>void) {
  const cells=new Map<number, Observation[]>();
  const bin=(x:number)=>Math.floor(x/192);
  const key=(x:number,y:number)=>x*8192+y;
  for (const row of rows) {
    const k=key(bin(row.x),bin(row.y));
    let bucket=cells.get(k);
    if (!bucket) { bucket=[]; cells.set(k,bucket); }
    bucket.push(row);
  }
  for (const a of rows) {
    const bx=bin(a.x),by=bin(a.y);
    let first:Observation|undefined,second:Observation|undefined,best=0,next=0;
    for(let i=bx-1;i<=bx+1;i++) for(let j=by-1;j<=by+1;j++) {
      const bucket=cells.get(key(i,j));
      if(!bucket) continue;
      for (const b of bucket) {
        if (a.name===b.name || a.support!==b.support) continue;
        const dx=a.x-b.x,dy=a.y-b.y;
        const radius=Math.min(190,52+a.radius+b.radius);
        const d=(dx*dx+dy*dy*1.65)/(radius*radius);
        if (d>=1) continue;
        const strength=Math.exp(-2*d);
        if(strength>best){
          if(first?.name!==b.name){second=first;next=best;}
          first=b;best=strength;
        }else if(first?.name!==b.name&&strength>next){second=b;next=strength;}
      }
    }
    if(first)visit(a,first,best);
    if(second)visit(a,second,next*.6);
  }
}

export class MateStudy {
  private readonly moments = new Map<string,Moments>();
  private readonly assets = new Map<string,Item>();
  public measured=0;
  public links=0;
  constructor(items: Item[]) {
    for(const a of items) if(a.roles?.length) {
      this.assets.set(a.name,a);
      this.moments.set(a.name,{mass:0,links:new Map()});
    }
  }
  add(map: Pick<PmsMapData,'props'>, names: (string|undefined)[], weight: number) {
    if(!(weight>0) || !Number.isFinite(weight))return;
    const rows:Observation[]=[];
    const counts=new Map<string,number>();
    for(const p of map.props){
      if(!isPropRenderable(p,names.length))continue;
      const name=names[p.style-1],item=name&&this.assets.get(name);
      if(!item)continue;
      const row=observeProp(p,item);
      if(!row)continue;
      rows.push(row);
      counts.set(row.name,(counts.get(row.name)??0)+1);
    }
    this.measured+=rows.length;
    for(const [name] of counts)this.moments.get(name)!.mass+=weight;
    neighbors(rows,(a,b,strength)=>{
      const links=this.moments.get(a.name)!.links;
      links.set(b.name,(links.get(b.name)??0)+weight*strength/Math.pow(counts.get(a.name)!, .67));
      this.links++;
    });
  }
  /** Up to twelve companions of every picture, the closest first. A picture without any is not listed. */
  result():Record<string,string[]> {
    const mates: Record<string,string[]>=Object.create(null);
    for(const [name,m] of this.moments) {
      const rank=[...m.links].map(([mate,strength])=>{
        const other=this.moments.get(mate)!;
        const mutual=other.links.get(name)??0;
        return {mate,score:(strength+.32*Math.min(strength,mutual))/Math.pow(2+other.mass,.32)};
      }).sort((a,b)=>b.score-a.score || (a.mate<b.mate?-1:a.mate>b.mate?1:0));
      if(rank.length)mates[name]=rank.slice(0,12).map(r=>r.mate);
    }
    return mates;
  }
}

/** The library by family, each with the maps companions may be counted on: a map the owner excluded
 * never teaches them. */
export function mateFamilies<T extends MapIndexEntry>(entries:T[],excluded:Excluded) {
  return groupFamilies(entries).map(family=>({family,rows:(family.entries as T[]).filter(e=>!excluded(e))}));
}

export async function measureMates(dir:string,model:Pick<VisualModel,'items'|'extra'>) {
  const config=normalizeConfig(fs.existsSync('data/config.json')?
    JSON.parse(fs.readFileSync('data/config.json','utf8').replace(/^\uFEFF/,'')):{});
  const users=new UserDataStore(path.resolve('data/user-data.json'));
  const index=path.join(dir,'index');
  const scanner=new SoldatMapScanner(config.soldatPath,config.extraSources,config.customRules,index,
    path.join(index,'thumbnails'),config.builtinPrefixOverrides);
  try{
    await scanner.scanAsync(true);
    const entries=scanner.getAllEntries().map(e=>({...e,...users.get(e.id)}));
    const library=trainingLibrary(path.resolve('data/generator'),entries);
    const items=model.items.concat(model.extra??[]).filter(a=>a.roles);
    const resolver=scanner.getResolver();
    const files=new Map<string,string>();
    for (const a of items) {
      const f=resolver.getExactDiskEntry('scenery-gfx',a.name);
      if(f && !f.sourcePriority && f.diskName===a.name && f.size===a.size && Math.abs((f.mtimeMs??0)-a.mtime)<1 &&
         resolver.findBestRenderFile('scenery-gfx',a.name)?.fullPath===f.fullPath)files.set(f.fullPath,a.name);
    }
    const study=new MateStudy(items);
    let scanned=0,failed=0,excluded=0,used=0;
    for(const {family,rows} of mateFamilies(entries,library.excluded)){
      excluded+=family.entries.length-rows.length;
      for(const entry of rows){
        if(scanned++%128===0)await setImmediate();
        const names=entry.sceneryAssets.map(r=>files.get(r.pngOverrideFullPath??r.diskFullPath??''));
        if(!names.some(Boolean))continue;
        let map:PmsMapData;
        try{
          const bytes=fs.readFileSync(entry.fullPath);
          if(entry.limitViolationCount || bytes.length!==entry.fileSize){ failed++;continue; }
          map=parsePmsFull(bytes);
          if(map.crc32!==entry.crc32||map.parseWarnings.length){ failed++;continue; }
        }catch{failed++;continue;}
        study.add(map,names,trainingWeight(library.labels.get(entry.id)?.rating)/rows.length);
        used++;
      }
    }
    const result=study.result();
    console.log('Visual mates',{scanned,excluded,failed,used,files:files.size,measured:study.measured,
      links:study.links,mates:Object.keys(result).length});
    return result;
  }finally{scanner['sqliteCache'].close();}
}

if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [cache,source,target,extra]=process.argv.slice(2);
  if(!cache||!source||!target)throw Error('Usage: visual-mates.ts CACHE MODEL OUTPUT [EXTRA]');
  const model:VisualModel=JSON.parse(fs.readFileSync(source,'utf8'));
  if(extra)model.extra=JSON.parse(fs.readFileSync(extra,'utf8'));
  const mates=await measureMates(cache,model);
  fs.writeFileSync(target,JSON.stringify(mates),{flag:'wx'});
}
