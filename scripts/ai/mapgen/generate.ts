/** Draw maps with the installed Map AI from a terminal, for checking it by eye.
 *
 *   node --import tsx scripts/ai/mapgen/generate.ts --mode ctf [--seed 1] [--count 4] [--out DIR]
 *       [--models DIR] [--size auto|small|medium|large|WxH] [--symmetric auto|yes|no]
 *       [--scenery auto|none|light|medium|rich] [--detail low|normal|high|hand] [--taste liked|any]
 *       [--guidance 3] [--like FILE.pms --strength 0.5] [--sheet OUT.png] [--cols 2]
 *       [--layout A.pms,B.pms --layout-detail loose|normal|close] [--layout-style] [--spawns written|drawn] [--noise 1] [--no-plan] [--keep]
 *   node --import tsx scripts/ai/mapgen/generate.ts --drawn FILE.json [--out DIR] [--sheet OUT.png]
 *
 * The second form skips the drawing and assembles what a worker (or reconstruct.py) already wrote.
 * --layout gives the maps whose broad layout the variants keep, as the application picks one of the
 * rated maps of the mode: variant k follows the k-th file, and the list repeats when it is shorter.
 * --layout-style takes the style and the colours from that map as well, as "More like this" does.
 * --spawns drawn keeps the spawn points read off the drawing's marker planes in place of the list
 * that the objects network writes.
 * --noise is the spread of the noise a drawing starts from, and --no-plan leaves the places of the
 * spawn points to the objects network alone where a layout map is followed: both for comparing.
 * --keep leaves what the worker wrote (ID.json and the planes of every variant) beside the maps, for
 * looking into a drawing or assembling it again with --drawn.
 *
 * Writes one PMS per map into DIR (default exports/ai-maps) and, with --sheet, a picture of all of
 * them. It starts its own worker, so it needs the graphics card to be free. */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parsePmsFull, serializePms } from '../../../src/shared/pmsParser';
import { assembleMap, type DrawnMap } from '../../../src/shared/mapgen/assemble';
import { MAP_AI_LAYOUT_CELLS, mapAiFineness, validMapAiDetail, type MapAiLayoutDetail } from '../../../src/shared/mapgen/api';
import { imageSize } from '../../../src/server/mapAi';
import { pictureOpacity, writeExample, type Opacity } from '../../../src/server/mapAiExample';
import { artworkStem, barredArtwork } from '../../../src/server/sceneryLabels';
import { PYTHON } from '../../../src/server/platform';
import { ArtLibrary, renderMapImage, writeSheet } from './render-map';

const args=process.argv.slice(2);
const flag=(name:string,fallback?:string)=>{const i=args.indexOf(name);return i>=0?args[i+1]:fallback;};
const mode=flag('--mode','ctf')!,seed=Number(flag('--seed','1')),count=Number(flag('--count','1'));
const out=path.resolve(flag('--out','exports/ai-maps')!),models=path.resolve(flag('--models','data/generator/mapgen')!);
const sizeText=flag('--size','auto')!;
const size=/^\d+x\d+$/i.test(sizeText)?sizeText.toLowerCase().split('x').map(Number):sizeText;
fs.mkdirSync(out,{recursive:true});
const art=new ArtLibrary();
// As in the application: pictures that stay out of generated maps are left out.
const barred=barredArtwork(path.resolve('data/generator'));
const id=mode+'-'+seed;
const detail=flag('--detail','normal');
if(!validMapAiDetail(detail))throw Error('--detail is low, normal, high or hand');
const request:Record<string,unknown>={id,out,mode,seed,count,size,symmetric:flag('--symmetric','auto'),scenery:flag('--scenery','auto'),
  taste:flag('--taste','liked')==='any'?0:3,guidance:Number(flag('--guidance','3'))};
let opacity:Opacity|undefined;
/** A library map as the planes the worker encodes, written beside the maps of this run. */
function planesOf(file:string,name:string) {
  const made=writeExample(parsePmsFull(fs.readFileSync(file)),opacity??=pictureOpacity(path.resolve('data/generator')),
    path.join(out,id+'-'+name+'.planes'));
  if(!made)throw Error(path.basename(file)+' is too large for the Map AI');
  scratch.push(made.planes);
  return made;
}
const scratch:string[]=[];
if(flag('--spawns'))request.spawns=flag('--spawns');
if(flag('--noise'))request.noise=Number(flag('--noise'));
if(args.includes('--no-plan'))request.plan=false;
const like=flag('--like');
if(like)request.like={...planesOf(like,'example'),strength:Number(flag('--strength','.5'))};
const followed=flag('--layout')?.split(',').filter(Boolean)??[];
if(followed.length&&!like){
  const coarse=MAP_AI_LAYOUT_CELLS[flag('--layout-detail','normal') as MapAiLayoutDetail];
  if(!coarse)throw Error('--layout-detail is loose, normal or close');
  request.layout=Array.from({length:count},(_,k)=>{
    const file=followed[k%followed.length];
    return {...planesOf(file,'layout-'+k),name:path.parse(file).name,coarse,style:args.includes('--layout-style')};
  });
}
const ready=flag('--drawn'),keep=args.includes('--keep');
if(!ready){
  const worker=fileURLToPath(new URL('./worker.py',import.meta.url));
  const run=spawnSync(PYTHON,['-B','-u',worker,models,'--once',JSON.stringify(request),'--out',out],
    {stdio:['ignore','inherit','inherit'],env:{...process.env,PYTHONIOENCODING:'utf-8'}});
  if(run.status!==0)throw Error('The worker failed');
}
const drawn:(Omit<DrawnMap,'planes'>&{planes:string;index:number;name?:string})[]=
  JSON.parse(fs.readFileSync(ready??path.join(out,id+'.json'),'utf8'));
const tiles=[];
for(const item of drawn){
  const bytes=fs.readFileSync(item.planes);
  const started=Date.now();
  const {map,report}=assembleMap({...item,planes:new Uint8Array(bytes.buffer,bytes.byteOffset,bytes.length)},{
    ...mapAiFineness(detail),
    pictureSize:file=>{const hit=art.resolver.findBestRenderFile('scenery-gfx',file);return hit?imageSize(hit.fullPath):undefined;},
    barred:file=>barred.has(artworkStem(file)),
    hasTexture:name=>{const hit=art.resolver.findBestRenderFile('textures',name);
      return !!hit&&path.parse(hit.diskName).name.toLowerCase()===path.parse(name).name.toLowerCase();}});
  // Two maps of one name (from two library folders, reconstruct.py) each keep their own file.
  const shared=item.name!=null&&drawn.some(other=>other!==item&&other.name===item.name);
  const file=path.join(out,(item.name==null?id+'-'+item.index:shared?item.name+'-'+item.index:item.name)+'.pms');
  fs.writeFileSync(file,serializePms(map));
  // Planes this run asked the worker for are scratch. Planes given with --drawn are someone's input.
  if(!ready&&!keep)fs.rmSync(item.planes,{force:true});
  console.log(path.basename(file),JSON.stringify(report),(Date.now()-started)+' ms');
  if(flag('--sheet'))tiles.push({...await renderMapImage(map,art,{width:Number(flag('--width','1400'))}),
    label:(item.name??mode+' · seed '+(seed+item.index))+' · '+report.polygons+' polygons · '+report.props+' props · '+report.texture});
}
if(!ready&&!keep)fs.rmSync(path.join(out,id+'.json'),{force:true});
for(const file of scratch)fs.rmSync(file,{force:true});
if(flag('--sheet')&&tiles.length){
  const sheet=await writeSheet(flag('--sheet')!,tiles,Number(flag('--cols','2')));
  console.log('Wrote',flag('--sheet'),sheet.width+'x'+sheet.height);
}
process.exit(0);
