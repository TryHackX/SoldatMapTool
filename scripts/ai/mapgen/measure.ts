/** What the measure-*.ts scripts share: their options and the maps they count. */
import fs from 'node:fs';
import path from 'node:path';
import { parsePmsFull, type PmsMapData } from '../../../src/shared/pmsParser';

const args=process.argv.slice(2);
export const flag=(name:string)=>{const i=args.indexOf(name);return i>=0?args[i+1]:undefined;};

export function quantile(list:number[],share:number) {
  const sorted=[...list].sort((a,b)=>a-b);
  return sorted.length?sorted[Math.min(sorted.length-1,Math.floor(share*sorted.length))]:NaN;
}

/** Hand every map of `--folder DIR [--prefix ctf-]` to `measure`, or `--library N` maps of the library
 * spread evenly over `--mode` and `--stars` and more. `measure` answers false for a map it cannot
 * use. Returns what was counted, for the first line of the result. */
export async function measureMaps(wanted:number,measure:(map:PmsMapData)=>boolean):Promise<string> {
  const read=(file:string)=>parsePmsFull(fs.readFileSync(file)),folder=flag('--folder');
  let done=0;
  if(folder){
    const prefix=flag('--prefix')??'';
    for(const name of fs.readdirSync(folder).filter(n=>n.endsWith('.pms')&&n.startsWith(prefix)).sort())
      if(measure(read(path.join(folder,name))))done++;
    return (path.basename(folder)+' '+prefix).trim()+': maps '+done;
  }
  const { libraryJobs }=await import('./export-dataset');
  const { jobs }=await libraryJobs();
  const want=Number(flag('--library')??wanted),mode=flag('--mode'),stars=Number(flag('--stars')??0);
  const pool=jobs.filter(j=>(!mode||j.mode===mode)&&j.stars>=stars).sort((a,b)=>a.key<b.key?-1:1);
  const step=Math.max(1,Math.floor(pool.length/want));
  for(let i=0;i<pool.length&&done<want;i+=step){
    let map:PmsMapData;
    try { map=read(pool[i].path); } catch { continue; }
    if(!map.parseWarnings.length&&measure(map))done++;
  }
  return 'library '+(mode??'all')+(stars?' '+stars+'+ stars':'')+': maps '+done+' of '+pool.length;
}
