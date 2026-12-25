/** After roundtrip_objects.py: node --import tsx scripts/ai/mapgen/roundtrip-objects.ts DATASET OUT.jsonl [200] [DECODED_DIR]
 * Count token costs over the whole library and assemble an evenly spaced sample of the sorted keys.
 *
 * With DECODED_DIR the maps that reconstruct.py wrote there are assembled instead, on the planes the
 * autoencoder gives back for them. A drawing has only such planes, paler and blurred, so what a
 * drawing may be held to (DRAWN_SHARE in assemble.ts, the painted places in objects.py) is counted
 * on them and not on the exact planes. They are found through DECODED_DIR/reconstruct.json by the
 * row of the dataset and the content key, never by name: two library maps can share a name. */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import assert from 'node:assert/strict';
import { assembleMap, type DrawnGlobals, type DrawnMap, type DrawnProp } from '../../../src/shared/mapgen/assemble';
import { pictureKey, propPose, WHOLE_PICTURE } from '../../../src/shared/mapgen/propPose';
import { PLANE_COUNT, UNITS_PER_PIXEL } from '../../../src/shared/mapgen/raster';
import { DRAWN_PLANE_COUNT } from '../../../src/shared/mapgen/datasetPlanes';
import type { Boxes, MapRecord } from './export-map';

interface Check {
  key:string; sources:number[]; classes:number[]; palette:number[]; lengths:number[];
  back:DrawnGlobals&Pick<DrawnMap,'props'|'colliders'|'spawns'>;
}
const [folder,file,limit,decoded]=process.argv.slice(2);
const lines=(name:string)=>fs.readFileSync(name,'utf8').trimEnd().split(/\r?\n/);
const rows=lines(path.join(folder,'maps.jsonl')),checks=lines(file);
assert.equal(rows.length,checks.length);
const boxes:Boxes=JSON.parse(fs.readFileSync(path.join(folder,'meta.json'),'utf8')).boxes??{};
const sample=Math.min(rows.length,Number(limit??200));
/** The decoded maps by their row in the dataset (reconstruct.py). */
const reconstructed=new Map<number,{key:string;planes:string}>();
if(decoded){
  const made:{datasetIndex?:number;key?:string;planes:string}[]=JSON.parse(fs.readFileSync(path.join(decoded,'reconstruct.json'),'utf8'));
  for(const item of made){
    // Files written before the rows carried their key were named by the map alone.
    if(!Number.isSafeInteger(item.datasetIndex)||typeof item.key!=='string')throw Error('Run reconstruct.py again: '+item.planes+' has no dataset row and key');
    assert.ok(!reconstructed.has(item.datasetIndex!),'Two decoded files for dataset row '+item.datasetIndex);
    // The folder may have moved since: the file is the one beside reconstruct.json.
    reconstructed.set(item.datasetIndex!,{key:item.key,planes:path.join(decoded,path.basename(item.planes))});
  }
}
const numbers=()=>[] as number[];
const errors=Array.from({length:8},()=>({total:0,palette:0,budget:0,unsupported:0,undrawn:0,covering:0,
  centre:numbers(),angle:numbers(),length:numbers(),breadth:numbers()}));
const distances=numbers(),lengths=Array.from({length:4},numbers);
/** share: the mean over the visible quad, and centre: the most within two pixels of its middle,
 * both as a part of what the prop itself would paint. size: the root of the quad's area in units. */
type Coverage={map:string;file:string;support:number;strength:number;share:number|null;thin:boolean;size:number;centre:number|null};
const free:Coverage[]=[],supported:Coverage[]=[];
const SHARES=[.5,.4,.3,.25,.2,.15,.1,.05];
const SIZES:[string,number,number][]=[['under 24',0,24],['24 to 64',24,64],['64 to 160',64,160],['160 and more',160,Infinity]];
function coverageStats(values:Coverage[]){
  const judged=values.filter(v=>v.share!==null&&!v.thin);
  const below=(list:Coverage[],t:number)=>list.filter(v=>v.share!==null&&v.share<t);
  return {total:values.length,unjudged:values.filter(v=>v.share===null).length,
    below:SHARES.map(t=>({multiplier:t,all:below(values,t).length,excludingThin:below(judged,t).length})),
    bySize:SIZES.map(([size,low,high])=>{
      const list=judged.filter(v=>v.size>=low&&v.size<high);
      return {size,props:list.length,below:SHARES.map(t=>below(list,t).length)};
    }),
    centreBelow:SHARES.map(t=>values.filter(v=>v.centre!==null&&v.centre<t).length),
    examples:below(judged,.5).slice(0,20)};
}
let original=0,attached=0,kept=0,assembled=0;
const worst:{name:string;file:string;support:number;distance:number;angle:number;sizeChanged:boolean}[]=[];
for(let i=0,next=0;i<rows.length;i++){
  const check:Check=JSON.parse(checks[i]);
  check.lengths.forEach((v,j)=>lengths[j].push(v));
  if(!decoded){
    if(i!==Math.floor(next*rows.length/sample))continue;
    next++;
  }
  const row:MapRecord=JSON.parse(rows[i]),{width,height,left,top,props}=row;
  const {sources,classes,back}=check;
  assert.equal(check.key,row.key);
  assert.equal(sources.length,back.props.length);
  let planes:Uint8Array;
  if(decoded){
    const given=reconstructed.get(i);
    if(!given)continue;
    assert.equal(given.key,row.key,'The decoded file of row '+i+' belongs to another map: run reconstruct.py on this dataset again');
    planes=fs.readFileSync(given.planes);
    assert.equal(planes.length,DRAWN_PLANE_COUNT*width*height,'The decoded planes of '+row.name+' ('+row.key+') do not fit its frame');
    assembled++;
  } else {
    const fd=fs.openSync(path.join(folder,'rasters-'+row.shard+'.bin'),'r'),blob=Buffer.alloc(row.length);
    assert.equal(fs.readSync(fd,blob,0,row.length,row.offset),row.length);
    fs.closeSync(fd);
    planes=zlib.inflateSync(blob).subarray(0,12*width*height);
    assembled++;
  }
  const drawn:DrawnMap={left,top,width,height,planes,globals:back,spawns:back.spawns,props:back.props,colliders:back.colliders};
  const removed=new Set<DrawnProp>(),used=new Set(sources),palette=new Set(check.palette);
  original+=row.colliders.length;
  props.forEach((p,j)=>{
    const e=errors[classes[j]];
    e.total++;
    if(p.k)attached++;
    if(!used.has(j))e[palette.has(j)?'palette':'budget']++;
  });
  const {map}=assembleMap(drawn,{pictureSize:()=>({width:64,height:64}),
    coverage:(p,mean,pose)=>{
      assert.ok(p.at);
      const strength=p.alpha*p.opacity/255,share=mean===undefined||!strength?null:mean/(p.alpha*p.opacity);
      const thin=Math.min(pose.length,pose.breadth)<UNITS_PER_PIXEL;
      const cx=Math.floor((pose.centre[0]-left)/UNITS_PER_PIXEL),cy=Math.floor((pose.centre[1]-top)/UNITS_PER_PIXEL);
      let most=-1;
      for(let y=Math.max(0,cy-2);y<=Math.min(height-1,cy+2);y++)for(let x=Math.max(0,cx-2);x<=Math.min(width-1,cx+2);x++)
        most=Math.max(most,planes[(PLANE_COUNT+p.level)*width*height+y*width+x]);
      ([2,6,7].includes(p.support)?free:supported).push({map:row.name,file:p.file,support:p.support,strength,share,thin,
        size:Math.sqrt(pose.length*pose.breadth),centre:most<0||!strength?null:most/(p.alpha*p.opacity)});
    },
    omitted:(p,why)=>{removed.add(p);errors[p.support][why]++;}});
  let index=0,collider=0;
  back.props.forEach((p,j)=>{
    const source=props[sources[j]],e=errors[p.support];
    assert.equal(source.file.toLowerCase(),p.file);
    assert.equal(classes[sources[j]],p.support);
    assert.ok(p.at);
    const before=propPose(source,boxes[pictureKey(source.file)]??WHOLE_PICTURE);
    if(removed.has(p))return;
    const made=map.props[index++],after=propPose(made,p.box);
    assert.equal(map.scenery[made.style-1].filename,p.file);
    const distance=Math.hypot(after.centre[0]-before.centre[0],after.centre[1]-before.centre[1]);
    const d=after.up-before.up,angle=Math.abs(Math.atan2(Math.sin(d),Math.cos(d)))*180/Math.PI;
    e.centre.push(distance);e.angle.push(angle);
    e.length.push(Math.abs(after.length-before.length));e.breadth.push(Math.abs(after.breadth-before.breadth));
    worst.push({name:row.name,file:p.file,support:p.support,distance,angle,sizeChanged:made.width!==source.width||made.height!==source.height});
    if(source.k&&collider<map.colliders.length){
      // Match against the original list at the exported (rounded) local offset, before moving the prop.
      const k=source.k,c=map.colliders[collider++];
      const at=(axis:number)=>before.centre[axis]+k[0]*Math.max(1,before.breadth)*before.right[axis]
        +k[1]*Math.max(1,before.length)*before.down[axis];
      const x=at(0),y=at(1);
      const near=([a,b]:number[])=>Math.hypot(x-a,y-b);
      const [a,b]=row.colliders.reduce((u,v)=>near(u)<near(v)?u:v);
      distances.push(Math.hypot(c.x-a,c.y-b));kept++;
    }
  });
  assert.equal(index,map.props.length);
  assert.equal(collider,map.colliders.length);
}
function stats(values:number[]){
  values.sort((a,b)=>a-b);
  return [.5,.95].map(p=>Number(values[Math.floor((values.length-1)*p)]?.toFixed(2)));
}
console.log(JSON.stringify({maps:rows.length,sample:assembled,tokens:lengths.map(v=>({mean:v.reduce((a,b)=>a+b)/v.length,
  quantiles:stats(v),over:v.filter(x=>x>5200).length})),
  classes:errors.map(e=>({...e,kept:e.centre.length,centre:stats(e.centre),angle:stats(e.angle),length:stats(e.length),breadth:stats(e.breadth)})),
  colliders:{original,attached,kept,distance:stats(distances)},free:coverageStats(free),attached:coverageStats(supported),
  worst:worst.sort((a,b)=>b.distance-a.distance).slice(0,10)},null,2));
