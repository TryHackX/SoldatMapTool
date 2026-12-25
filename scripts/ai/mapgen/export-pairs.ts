/** The drawings the owner corrected a little as a training set of their own, read like the big one (data.py). Two rows a pair, in
 * one frame: what the networks had drawn, then the finished map. `changed` names the latent cells in which they differ.
 *
 * What was drawn is the map the editor got and not the planes of the worker. Both rows went the same way through the
 * vectoriser then, and nothing but the corrections tells them apart. */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';
import { setImmediate as breathe } from 'node:timers/promises';
import { auditKey } from '../../../src/server/climbCollections';
import { dropShades, opacityOf, type Opacity } from '../../../src/server/mapAiExample';
import { DATASET_PLANES, datasetPlanes } from '../../../src/shared/mapgen/datasetPlanes';
import { groundChange } from '../../../src/shared/mapgen/groundChange';
import { CELL_PIXELS, KIND_COUNT, mapObjects, textureScales, UNITS_PER_PIXEL, type RasterFrame } from '../../../src/shared/mapgen/raster';
import { parsePmsFull, type PmsMapData } from '../../../src/shared/pmsParser';
import { RECOGNITION_MODES } from '../../../src/shared/trainingLabels';
import { DATASET_VERSION, type CorrectedPair, type DatasetMeta } from './export-dataset';

export interface PairsMeta extends Pick<DatasetMeta,'version'|'planes'|'kinds'|'modes'|'identity'> {
  /** The finished maps (auditKey). */
  finished:string[];
}
type Spawns=[number,number,number][];
interface Row { planes:Uint8Array; spawns:Spawns; scales:[number,number] }
/** The cells with a changed pixel and those around them, which the encoder sees them from. */
function changedCells(changed:Uint8Array,{width,height}:RasterFrame):number[] {
  const across=width/CELL_PIXELS,down=height/CELL_PIXELS,cells=new Set<number>();
  for(let i=0;i<changed.length;i++)if(changed[i]){
    const x=Math.floor(i%width/CELL_PIXELS),y=Math.floor(i/width/CELL_PIXELS);
    for(let v=Math.max(0,y-1);v<=Math.min(down-1,y+1);v++)for(let u=Math.max(0,x-1);u<=Math.min(across-1,x+1);u++)cells.add(v*across+u);
  }
  return [...cells].sort((a,b)=>a-b);
}

/** Both rows of a pair, or nothing when they cannot be laid side by side. */
export function pairRows(finished:PmsMapData,drawings:PmsMapData[],again:Parameters<typeof groundChange>[2],opacity:Opacity) {
  const change=groundChange(finished,drawings,again);
  if(!change)return;
  const {frame}=change,area=frame.width*frame.height,rowOf=(map:PmsMapData,scales=textureScales(map)):Row=>{
    const {planes}=datasetPlanes(map,frame,opacityOf(opacity),scales)!;
    dropShades(planes,area);
    return {planes,spawns:mapObjects(map,scales).spawns,scales};
  };
  const drawn=rowOf(drawings[change.drawing]);
  for(const {part,inside} of change.parts){
    const {planes,spawns}=rowOf(again![part].map,drawn.scales);
    const within=([,x,y]:Spawns[number])=>!!inside[Math.floor((y-frame.top)/UNITS_PER_PIXEL)*frame.width+Math.floor((x-frame.left)/UNITS_PER_PIXEL)];
    for(let i=0;i<area;i++)if(inside[i])for(let p=0;p<DATASET_PLANES.length;p++)drawn.planes[p*area+i]=planes[p*area+i];
    drawn.spawns=[...drawn.spawns.filter(spawn=>!within(spawn)),...spawns.filter(within)];
  }
  return {frame,drawn,corrected:rowOf(finished),changed:changedCells(change.changed,frame)};
}

/** Writes the pairs below `out` and says how many there are. A quarter is held out, always the same ones while the pairs are the same. */
export async function exportPairs({out,pairs,opacity,signal}:{out:string;pairs:readonly CorrectedPair[];opacity:Opacity;signal?:AbortSignal}):Promise<{pairs:number;held:number}> {
  fs.mkdirSync(out,{recursive:true});
  const place=({drawn}:CorrectedPair)=>createHash('sha256').update(drawn[0]).digest('hex');
  const ordered=[...pairs].sort((a,b)=>place(a)<place(b)?-1:1),held=Math.ceil(ordered.length/4),lines:string[]=[],identity=createHash('sha256').update(String(DATASET_VERSION));
  const file=fs.openSync(path.join(out,'rasters-0.bin'),'w');
  let offset=0,count=0;
  try {
    for(const [index,pair] of ordered.entries()){
      await breathe();
      if(signal?.aborted)throw Error('Export cancelled');
      const rows=pairRows(parsePmsFull(fs.readFileSync(pair.map.fullPath)),pair.drawings(),pair.again(),opacity);
      if(!rows?.changed.length)continue;
      const {frame,drawn,corrected,changed}=rows;
      for(const [side,{planes,spawns,scales}] of [['drawn',drawn],['corrected',corrected]] as const){
        const blob=zlib.deflateSync(planes,{level:1}),key=pair.id+'|'+side;
        fs.writeSync(file,blob);
        lines.push(JSON.stringify({key,map:auditKey(pair.map),name:pair.map.baseName,mode:pair.mode,stars:0,weight:1,family:index,holdout:index<held,...frame,
          shard:0,offset,length:blob.length,spawns,globals:{uvScaleX:scales[0],uvScaleY:scales[1]},changed}));
        identity.update('\n'+key+'|'+frame.width+'|'+frame.height);
        offset+=blob.length;
      }
      count++;
    }
  } finally { fs.closeSync(file); }
  fs.writeFileSync(path.join(out,'maps.jsonl'),lines.map(line=>line+'\n').join(''));
  fs.writeFileSync(path.join(out,'meta.json'),JSON.stringify({version:DATASET_VERSION,planes:DATASET_PLANES,kinds:KIND_COUNT,modes:RECOGNITION_MODES,
    identity:identity.digest('hex').slice(0,32),finished:pairs.map(({map})=>auditKey(map))} satisfies PairsMeta));
  return {pairs:count,held:Math.min(held,count)};
}
