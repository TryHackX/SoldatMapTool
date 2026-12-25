/** Which library map a new map takes its broad layout from (MapAiRequest.layout).
 *
 * The owner's ratings decide: a map of the wanted mode with four stars or more is a layout worth
 * building on. A rating given a minute ago counts for the next drawing, with no training in
 * between. Excluded maps and copies of them are never used. */
import type { MapIndexEntry } from '../shared/apiTypes';
import type { MapAiMode, MapAiSize } from '../shared/mapgen/api';
import { loadable } from './climbCollections';
import type { LabelledLibrary } from './trainingStore';
import type { ModeOf } from './trainingModes';

/** With fewer highly rated maps of a mode than this, every drawing would repeat the same few
 * layouts: maps with three stars join in, and below that number of those too no layout map is used. */
export const LAYOUT_DONORS_MIN=5;
/** A layout map is drawn on at its own size. Cells of 32 world units, margins included: the
 * largest canvas of a new map (worker.py: MAX_CELLS) with room for the ladder of canvas sides. */
export const LAYOUT_CELLS_MAX=40000;

/** The rated maps of `mode` a layout may come from, in a fixed order. */
export function layoutDonors(entries:readonly MapIndexEntry[],{labels,excluded}:Pick<LabelledLibrary,'labels'|'excluded'>,modeOf:ModeOf,
  mode:MapAiMode):MapIndexEntry[] {
  const fits=(entry:MapIndexEntry)=>(Math.ceil(entry.polyWidth/32)+5)*(Math.ceil(entry.polyHeight/32)+5)<=LAYOUT_CELLS_MAX;
  const ofMode=entries.filter(entry=>{
    const label=labels.get(entry.id);
    return !!label?.rating&&loadable(entry)&&fits(entry)&&!excluded(entry)&&modeOf(entry,label)===mode;
  }).sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
  const stars=(entry:MapIndexEntry)=>labels.get(entry.id)?.rating??0;
  // Copies with the same ground are one layout, drawn as often as any other: the best rated one stands for them.
  const best=new Map<string,MapIndexEntry>();
  for(const entry of ofMode){
    const of=entry.ground??entry.id,known=best.get(of);
    if(!known||stars(entry)>stars(known))best.set(of,entry);
  }
  const rated=(least:number)=>ofMode.filter(entry=>best.get(entry.ground??entry.id)===entry&&stars(entry)>=least);
  const great=rated(4);
  if(great.length>=LAYOUT_DONORS_MIN)return great;
  const good=rated(3);
  return good.length>=LAYOUT_DONORS_MIN?good:[];
}

/** The maps the layouts of a request come from. Nothing of the request but its mode counts: its style
 * option is about the style, and the dialog turns it off by itself while few maps are rated. */
export function requestDonors(scanner:{getAllEntries():MapIndexEntry[]},
  libraryOf:(entries:readonly MapIndexEntry[])=>Parameters<typeof layoutDonors>[1],modeOf:ModeOf,mode:MapAiMode):MapIndexEntry[] {
  const entries=scanner.getAllEntries();
  return layoutDonors(entries,libraryOf(entries),modeOf,mode);
}

/** A donor was approved by its entry in the index (rating, exclusions, loadable). The file read for
 * it must still be that map, checked as the training exporter checks it: same size, same checksum,
 * read without warnings. A file replaced since the scan throws, and the next donor is tried. */
export function checkDonorFile(entry:Pick<MapIndexEntry,'crc32'|'fileSize'>,bytes:Uint8Array,
  map:{crc32:number;parseWarnings:readonly unknown[]}):void {
  if(bytes.length!==entry.fileSize||map.crc32!==entry.crc32||map.parseWarnings.length)throw Error('The layout map changed since the library was scanned');
}

type Donor=Pick<MapIndexEntry,'id'|'polyWidth'|'polyHeight'>;
/** One layout per variant, `read` turns a donor into what the worker gets. Variant k follows the
 * donor of seed + k; a donor that cannot be read (gone, too large, changed since the scan) gives
 * way to another one a few times, and then the variant is drawn from nothing (null). */
export function chooseLayouts<T,D extends Donor>(donors:readonly D[],size:MapAiSize|undefined,seed:number,count:number,
  read:(donor:D,k:number)=>T):(T|null)[] {
  return Array.from({length:count},(_,k)=>{
    for(let attempt=0;attempt<4;attempt++){
      const donor=pickLayoutDonor(donors,size,(seed+k)&0x7fffffff,attempt);
      if(!donor)return null;
      try { return read(donor,k); } catch { /* The next one. */ }
    }
    return null;
  });
}

/** The number a donor draws for a seed. */
function lot(seed:number,id:string) {
  let h=seed^0x9e3779b9;
  for(let i=0;i<id.length;i++)h=Math.imul(h^id.charCodeAt(i),0x01000193);
  h=Math.imul(h^h>>>16,0x45d9f3b);h=Math.imul(h^h>>>16,0x45d9f3b);
  return (h^h>>>16)>>>0;
}
/** One of the donors for a seed. `small`, `medium` and `large` choose within that third of them by
 * area. The donor with the highest number wins, the next `attempt` takes the one behind it: another
 * rated map then changes only the seeds it wins, and a noted seed keeps its drawing. */
export function pickLayoutDonor<T extends Donor>(donors:readonly T[],size:MapAiSize|undefined,seed:number,attempt=0):T|undefined {
  if(!donors.length)return;
  let pool=donors;
  if(size==='small'||size==='medium'||size==='large'){
    const sorted=[...donors].sort((a,b)=>a.polyWidth*a.polyHeight-b.polyWidth*b.polyHeight),third=Math.max(1,Math.floor(sorted.length/3));
    pool=size==='small'?sorted.slice(0,third):size==='medium'?sorted.slice(third,2*third):sorted.slice(2*third);
    if(!pool.length)pool=sorted;
  }
  return pool.map(donor=>({donor,lot:lot(seed,donor.id)}))
    .sort((a,b)=>b.lot-a.lot||(a.donor.id<b.donor.id?-1:1))[attempt]?.donor;
}
