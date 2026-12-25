/** Draw a part of a finished map anew with the installed Map AI from a terminal, for checking it by eye.
 *
 *   node --import tsx scripts/ai/mapgen/redraw.ts MAP.pms --part x0,y0,x1,y1 [--mode ctf] [--seed 1] [--count 3] [--keep 0]
 *       [--detail hand|low|normal|high] [--out DIR] [--models DIR] [--sheet OUT.png]
 *
 * --part is a rectangle in the units of the map, or a lasso: the corners x,y,x,y,... of three points and more.
 * --keep (0 to 0.9) is how much of the present ground stays, and --detail how fine the outlines are ("hand": few polygons).
 * The sheet shows the map, then every drawing, with some of the surroundings.
 *
 * Writes one PMS per drawing into DIR (default exports/ai-maps). It starts its own worker, so it needs the graphics card to be free. */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mapAiFineness, validMapAiDetail } from '../../../src/shared/mapgen/api';
import { redrawPart, type DrawnPart } from '../../../src/shared/mapgen/redraw';
import { parsePmsFull, serializePms } from '../../../src/shared/pmsParser';
import { imageSize } from '../../../src/server/mapAi';
import { pictureOpacity, writePartToRedraw } from '../../../src/server/mapAiExample';
import { artworkStem, barredArtwork } from '../../../src/server/sceneryLabels';
import { PYTHON } from '../../../src/server/platform';
import { ArtLibrary, renderMapImage, writeSheet } from './render-map';

const args=process.argv.slice(2);
const flag=(name:string,fallback?:string)=>{const i=args.indexOf(name);return i>=0?args.splice(i,2)[1]:fallback;};
const mode=flag('--mode','ctf'),seed=Number(flag('--seed','1')),count=Number(flag('--count','3')),keep=Number(flag('--keep','0'));
const detail=flag('--detail','hand'),sheet=flag('--sheet'),numbers=(flag('--part')??'').split(',').map(Number);
const out=path.resolve(flag('--out','exports/ai-maps')!),models=path.resolve(flag('--models','data/generator/mapgen')!),[file]=args;
if(!file||numbers.length<4||numbers.length%2||!numbers.every(Number.isFinite))
  throw Error('Usage: redraw.ts MAP.pms --part x0,y0,x1,y1 [--mode ctf] [--seed 1] [--count 3] [--keep 0] [--detail hand] [--out DIR] [--sheet OUT.png]');
if(!validMapAiDetail(detail))throw Error('--detail is low, normal, high or hand');
const [x0,y0,x1,y1]=numbers,points=numbers.length===4?[{x:x0,y:y0},{x:x1,y:y0},{x:x1,y:y1},{x:x0,y:y1}]:
  Array.from({length:numbers.length/2},(_,i)=>({x:numbers[2*i],y:numbers[2*i+1]}));
fs.mkdirSync(out,{recursive:true});
const art=new ArtLibrary(),barred=barredArtwork(path.resolve('data/generator'));
const name=path.parse(file).name,id=name+'-redrawn-'+seed,map=parsePmsFull(fs.readFileSync(file)),scratch=path.join(out,id+'.planes');
const xs=points.map(p=>p.x),ys=points.map(p=>p.y),around=140;
const crop:[number,number,number,number]=[Math.min(...xs)-around,Math.min(...ys)-around,Math.max(...xs)+around,Math.max(...ys)+around];
const tiles=sheet?[{...await renderMapImage(map,art,{width:900,crop}),label:name}]:[];
let drawings:(Omit<DrawnPart,'planes'>&{planes:string;seed:number})[]=[];
const answer=path.join(out,id+'.json');
try {
  const written=writePartToRedraw(map,points,pictureOpacity(path.resolve('data/generator')),scratch);
  if(!written)throw Error(name+' is too large for the Map AI');
  const worker=fileURLToPath(new URL('./worker.py',import.meta.url));
  // The request holds every piece of scenery of the map: too long for a command line.
  const request=path.join(out,id+'.request.json');
  fs.writeFileSync(request,JSON.stringify({cmd:'redraw',id,mode,seed,count,keep,...written.request}));
  let run;
  try { run=spawnSync(PYTHON,['-B','-u',worker,models,'--once','@'+request,'--out',out],{stdio:['ignore','inherit','inherit'],env:{...process.env,PYTHONIOENCODING:'utf-8'}}); }
  finally { fs.rmSync(request,{force:true}); }
  if(run.status!==0)throw Error('The worker failed');
  drawings=JSON.parse(fs.readFileSync(answer,'utf8'));
  for(const drawn of drawings){
    const {map:next,report}=redrawPart(map,written.frame,written.part,{...drawn,planes:new Uint8Array(fs.readFileSync(drawn.planes))},{
      ...mapAiFineness(detail),barred:picture=>barred.has(artworkStem(picture)),
      pictureSize:picture=>{const hit=art.resolver.findBestRenderFile('scenery-gfx',picture);return hit?imageSize(hit.fullPath):undefined;}});
    const target=name+'-redrawn-'+drawn.seed+'.pms';
    fs.writeFileSync(path.join(out,target),serializePms(next));
    console.log(target,JSON.stringify(report));
    if(sheet)tiles.push({...await renderMapImage(next,art,{width:900,crop}),label:'seed '+drawn.seed+' · '+report.polygons+' new polygons, '+report.removed+' before'});
  }
} finally { for(const used of [scratch,answer,...drawings.map(d=>d.planes)])fs.rmSync(used,{force:true}); }
if(sheet)console.log('Wrote',sheet,JSON.stringify(await writeSheet(sheet,tiles,2)));
process.exit(0);
