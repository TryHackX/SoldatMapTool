/** CPU-only round trip with the polygons of the dialog's normal detail. Run with --bounciness once to calibrate type 18. */
import fs from 'node:fs';
import path from 'node:path';
import { normalizeConfig } from '../../../src/server/appConfig';
import { parsePmsFull } from '../../../src/shared/pmsParser';
import { PLANE, rasteriseMap, rasterScales, type MapRaster } from '../../../src/shared/mapgen/raster';
import { MAP_AI_POLYGONS } from '../../../src/shared/mapgen/api';
import { labelOf } from '../../../src/shared/mapgen/contours';
import { vectorisePlanes, type VectoriseReport } from '../../../src/shared/mapgen/vectorise';
import { hasInwardNormals } from '../../../src/shared/pmsCompiler';
import { ArtLibrary, renderMapImage, writeSheet } from './render-map';

const config=normalizeConfig(JSON.parse(fs.readFileSync('data/config.json','utf8').replace(/^\uFEFF/,'')));
const dir=path.join(config.soldatPath,'maps');
const files=fs.readdirSync(dir).filter(f=>/\.pms$/i.test(f)).sort();
const read=(file:string)=>parsePmsFull(fs.readFileSync(path.join(dir,file)));
const args=process.argv.slice(2);
const option=(flag:string)=>args.includes(flag)?args[args.indexOf(flag)+1]:undefined;
function percentile(values:number[],p:number){
  values.sort((a,b)=>a-b);
  const x=(values.length-1)*p,i=Math.floor(x);
  return values[i]+(values[Math.ceil(x)]-values[i])*(x-i);
}

if(args.includes('--bounciness')){
  const values:number[]=[];
  let failed=0;
  for(const file of files){
    try{
      for(const p of read(file).polygons)if(p.polyType===18&&Number.isFinite(p.bounciness))values.push(p.bounciness);
    }catch{failed++;}
  }
  console.log({maps:files.length,failed,count:values.length,median:percentile(values,.5)});
  process.exit(0);
}

const seed=0x516f1da7;
let state=seed;
const names=option('--maps')?.split(',').map(s=>s.trim().replace(/\.pms$/i,''));
const sample=Number(option('--sample')??names?.length??200),sheets=option('--sheets'),out=option('--out');
const selected=names?names.map(name=>{
  const file=files.find(f=>f.toLowerCase()===name.toLowerCase()+'.pms');
  if(!file)throw Error('Missing map '+name);
  return file;
}):files.slice();
if(!names)for(let i=selected.length-1;i>0;i--){
  state=(Math.imul(state,1664525)+1013904223)>>>0;
  const j=Math.floor(state/2**32*(i+1));
  [selected[i],selected[j]]=[selected[j],selected[i]];
}

function compare(a:MapRaster,b:MapRaster){
  const n=a.width*a.height,p=a.planes,q=b.planes;
  let union=0,both=0,kind=0,label=0,edge=0,cover=0,pixels=0,colour=0,uv=0;
  for(let i=0;i<n;i++){
    if(p[i]||q[i])union++;
    if(p[i]&&q[i])both++;
    if(p[i]===q[i])kind++;
    if(labelOf(p[i],p[n+i])===labelOf(q[i],q[n+i]))label++;
    const j=i+n*PLANE.cover;
    if(p[j]>0&&p[j]<255){edge++;cover+=Math.abs(p[j]-q[j]);}
    if(!p[i+PLANE.alpha*n])continue;
    pixels++;
    for(let k=3;k<=6;k++)colour+=Math.abs(p[k*n+i]-q[k*n+i]);
    for(let k=7;k<=8;k++){
      const d=Math.abs(p[k*n+i]-q[k*n+i]);uv+=Math.min(d,256-d);
    }
  }
  return {overlap:union?both/union:1,kind:kind/n,label:label/n,cover:cover/(255*(edge||1)),
    colour:colour/(4*(pixels||1)),uv:uv/(512*(pixels||1))};
}

const art=sheets?new ArtLibrary():undefined;
type Row=ReturnType<typeof compare>&VectoriseReport&{name:string;original:number;seconds:number};
const rows:Row[]=[],skipped:string[]=[];
for(const [index,file] of selected.entries()){
  if(rows.length>=sample)break;
  const map=read(file),a=rasteriseMap(map);
  if(!a){skipped.push(file);continue;}
  const start=performance.now(),{polygons,report}=vectorisePlanes(a,{maxPolygons:MAP_AI_POLYGONS.normal}),seconds=(performance.now()-start)/1000;
  if(polygons.length>MAP_AI_POLYGONS.normal||!polygons.every(hasInwardNormals))throw Error('Invalid mesh for '+file);
  const copy={...map,polygons},b=rasteriseMap(copy,a,rasterScales(a),a.uvOffset)!;
  const name=names?.[index]??file.slice(0,-4);
  const row={name,...compare(a,b),original:map.polygons.length,...report,seconds};
  rows.push(row);
  console.log(JSON.stringify(row));
  if(sheets&&art){
    const tiles=[];
    for(const m of [map,copy])tiles.push({...await renderMapImage(m,art,{width:1600}),
      label:name+' - '+(m===map?'original':'rebuilt')+' - '+m.polygons.length+' polygons'});
    await writeSheet(path.join(sheets,name+'.png'),tiles,1);
  }
}
if(!rows.length)throw Error('No rasterisable maps');
const percentiles=[.1,.5,.9].map(p=>Object.fromEntries([['percentile',100*p],
  ...Object.keys(rows[0]).filter(k=>k!=='name').map(k=>[k,percentile(rows.map(r=>Number(r[k as keyof typeof r])),p)])]));
const summary={seed,maps:rows.length,skipped,percentiles,overlapAtLeast93:rows.filter(r=>r.overlap>=.93).length,
  maxSeconds:Math.max(...rows.map(r=>r.seconds)),maxPolygons:Math.max(...rows.map(r=>r.polygons))};
console.log(JSON.stringify(summary,null,2));
if(out){
  fs.mkdirSync(path.dirname(out),{recursive:true});
  fs.writeFileSync(out,JSON.stringify({...summary,rows},null,2));
}
