/** Decorate finished maps with the installed Map AI from a terminal, for checking it by eye.
 *
 *   node --import tsx scripts/ai/mapgen/decorate.ts A.pms [B.pms ...] [--mode ctf] [--amount little|normal|much] [--seed 1]
 *       [--bare] [--out DIR] [--models DIR] [--sheet OUT.png]
 *
 * --bare takes the scenery and the colliders of a map out first, to compare what is written with what its mapper placed:
 * the sheet then shows the map without them, the result and the original.
 *
 * Writes one PMS per map into DIR (default exports/ai-maps). It starts its own worker, so it needs the graphics card to be free. */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { insertElementBundle } from '../../../src/client/editor/EditorDocument';
import { parsePmsFull, serializePms } from '../../../src/shared/pmsParser';
import { DECORATE_AMOUNTS, type DecorateAmount } from '../../../src/shared/mapgen/api';
import { placeDecoration, sceneryRoom, type DrawnDecoration } from '../../../src/shared/mapgen/decorate';
import { imageSize } from '../../../src/server/mapAi';
import { pictureOpacity, writeMapToDecorate } from '../../../src/server/mapAiExample';
import { artworkStem, barredArtwork } from '../../../src/server/sceneryLabels';
import { PYTHON } from '../../../src/server/platform';
import { ArtLibrary, renderMapImage, writeSheet } from './render-map';

const args=process.argv.slice(2);
const flag=(name:string,fallback?:string)=>{const i=args.indexOf(name);return i>=0?args.splice(i,2)[1]:fallback;};
const toggle=(name:string)=>{const i=args.indexOf(name);if(i>=0)args.splice(i,1);return i>=0;};
const mode=flag('--mode','ctf'),amount=flag('--amount','normal') as DecorateAmount,seed=Number(flag('--seed','1')),sheet=flag('--sheet'),bare=toggle('--bare');
const out=path.resolve(flag('--out','exports/ai-maps')!),models=path.resolve(flag('--models','data/generator/mapgen')!);
if(!DECORATE_AMOUNTS.includes(amount))throw Error('--amount is little, normal or much');
if(!args.length)throw Error('Usage: decorate.ts A.pms [B.pms ...] [--mode ctf] [--amount little|normal|much] [--seed 1] [--bare] [--out DIR] [--sheet OUT.png]');
fs.mkdirSync(out,{recursive:true});
const art=new ArtLibrary(),barred=barredArtwork(path.resolve('data/generator')),opacity=pictureOpacity(path.resolve('data/generator'));
const worker=fileURLToPath(new URL('./worker.py',import.meta.url)),tiles=[];
for(const file of args){
  const name=path.parse(file).name,original=parsePmsFull(fs.readFileSync(file));
  const map=bare?{...original,props:[],scenery:[],colliders:[]}:original;
  const id=name+'-decorated',item=writeMapToDecorate(map,opacity,path.join(out,id+'.planes'));
  if(!item)throw Error(name+' is too large for the Map AI');
  const answer=path.join(out,id+'.json');
  let drawn:DrawnDecoration;
  try {
    const run=spawnSync(PYTHON,['-B','-u',worker,models,'--once',JSON.stringify({cmd:'decorate',id,mode,amount,seed,room:sceneryRoom(map),map:item}),'--out',out],
      {stdio:['ignore','inherit','inherit'],env:{...process.env,PYTHONIOENCODING:'utf-8'}});
    if(run.status!==0)throw Error('The worker failed');
    drawn=JSON.parse(fs.readFileSync(answer,'utf8'));
  } finally { for(const scratch of [item.planes,answer])fs.rmSync(scratch,{force:true}); }
  const {bundle,left}=placeDecoration(map,item,drawn,{barred:picture=>barred.has(artworkStem(picture)),
    pictureSize:picture=>{const hit=art.resolver.findBestRenderFile('scenery-gfx',picture);return hit?imageSize(hit.fullPath):undefined;}});
  const {nextMap}=insertElementBundle(map,bundle,map.polyBounds,(map.polyBounds.left+map.polyBounds.right)*.5,(map.polyBounds.top+map.polyBounds.bottom)*.5);
  fs.writeFileSync(path.join(out,id+'.pms'),serializePms(nextMap));
  const added=bundle.props.length+' props, '+bundle.colliders.length+' colliders, '+bundle.spawns.length+' kits';
  console.log(id+'.pms',added,JSON.stringify(left));
  if(sheet){
    const picture=(shown:typeof map)=>renderMapImage(shown,art,{width:900,colliders:true});
    tiles.push({...await picture(map),label:name},{...await picture(nextMap),label:name+' · '+added});
    if(bare)tiles.push({...await picture(original),label:name+' · original, '+original.props.filter(p=>p.active).length+' props'});
  }
}
if(sheet&&tiles.length)console.log('Wrote',sheet,JSON.stringify(await writeSheet(sheet,tiles,bare?3:2)));
process.exit(0);
