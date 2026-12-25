/** What the Map AI had drawn, kept beside what became of it: every drawing that was opened in the editor or went into the
 * library, in `<dir>/corrected-drawings/`. The finished map is the file in the library, known by its ground, so it
 * counts under every name, and a map that was excluded or deleted ends the lesson by itself.
 *
 * One drawing is `ID.json` (what is known of it, the parts drawn again and every ground that was saved), `ID.drawn-N.pms.gz`
 * and `ID.again-N.pms.gz` (the maps as the editor got them), and, so that nothing has to be drawn again, `ID.planes.gz` and
 * `ID.lists.json` (keptDrawings.ts). Planes take 2 to 10 MB, all the rest some 200 kB. */
import fs from 'node:fs';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { MapIndexEntry } from '../shared/apiTypes';
import { validDrawingId, type MapAiMode } from '../shared/mapgen/api';
import { groundChange, HARDLY_CHANGED, MUCH_CHANGED, REMADE, type DrawnAgain } from '../shared/mapgen/groundChange';
import type { Point } from '../shared/polygonGeometry';
import { parsePmsFull, parsePmsSummary, type PmsMapData } from '../shared/pmsParser';
import { auditKey, loadable } from './climbCollections';
import { DrawnGrounds } from './drawnGrounds';
import type { KeptDrawings } from './keptDrawings';
import { writeFileAtomic } from './safeFileWriter';
import { labelledLibrary, type Excluded, type Fingerprint } from './trainingStore';

/** So many drawings that were opened and never saved stay, and the planes of all together take so much. */
const NEVER_SAVED=40,PLANES_BYTES=512*1024**2;
/** So many of the last saves of one drawing are known by their ground. */
const SAVES=200;

interface Save extends Fingerprint { ground:string; name:string; at:string;
  /** Share of the ground somebody changed (groundChange.ts). */
  changed:number }
interface Entry {
  version:1; id:string; at:string;
  /** Of a drawing that was saved before drawings were kept nothing but its map is known. */
  mode?:MapAiMode; seed?:number; model?:string; drawnAt?:string;
  /** The grounds of `ID.drawn-N.pms.gz`: the same drawing opened with another number of polygons is another map. */
  drawn:string[];
  again:{ground:string;outlines:Point[][]}[];
  /** The newest last. */
  saves:Save[];
}
type LibraryMap=Fingerprint&{ground?:string};
/** A drawing in which somebody corrected a little: what the networks had drawn, and `map`, the finished one in the library. */
export interface CorrectedDrawing<T extends LibraryMap=LibraryMap> extends Pick<Entry,'id'|'mode'|'seed'|'model'|'drawnAt'|'drawn'> {
  map:T; changed:number; drawings:()=>PmsMapData[]; again:()=>DrawnAgain[];
}

const folderOf=(dir:string)=>path.join(dir,'corrected-drawings');
const groundOf=(pms:Uint8Array)=>parsePmsSummary(pms).ground;
function entryIn(folder:string,id:string):Entry|undefined {
  try {
    const entry:Entry=JSON.parse(fs.readFileSync(path.join(folder,id+'.json'),'utf8'));
    if(entry.version===1&&entry.id===id)return entry;
  } catch { /* Gone, or cut short. */ }
}
/** The oldest first. */
function entriesIn(folder:string):Entry[] {
  let names:string[]=[];
  try { names=fs.readdirSync(folder); }
  catch(error) { if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error; }
  return names.flatMap(name=>{const [,id]=/^([\w-]+)\.json$/.exec(name)??[];return id&&entryIn(folder,id)||[];}).sort((a,b)=>a.at<b.at?-1:a.at>b.at?1:0);
}
const lately=new Map<string,{at:number;entries:readonly Readonly<Entry>[]}>();
/** The same, read again only when something was written there since: the training page asks every few seconds. */
function knownEntries(folder:string):readonly Readonly<Entry>[] {
  const at=fs.statSync(folder,{throwIfNoEntry:false})?.mtimeMs??0,known=lately.get(folder);
  if(known?.at===at)return known.entries;
  const entries=entriesIn(folder);
  lately.set(folder,{at,entries});
  return entries;
}
/** Written once they were corrected, so they belong to the copies of the owner's work. Names below `dir`. */
export function correctedFiles(dir:string):string[] {
  return entriesIn(folderOf(dir)).filter(({saves})=>saves.some(({changed})=>changed>=HARDLY_CHANGED)).flatMap(({id,drawn,again})=>
    ['.json','.lists.json',...drawn.map((_,i)=>`.drawn-${i}.pms.gz`),...again.map((_,i)=>`.again-${i}.pms.gz`)].map(end=>'corrected-drawings/'+id+end));
}

/** What a training learns from the corrections, `maps` being the library. A map whose ground was changed much is one somebody made
 * (`own`, by ground). The last corrected map of a drawing and what was drawn are a pair, as long as enough of the drawing is left.
 * Nothing is learned from a drawing when one of its maps was excluded. */
export function corrections<T extends LibraryMap>(dir:string,maps:Iterable<T>,excluded:Excluded):{own:Set<string>;pairs:CorrectedDrawing<T>[]} {
  const own=new Set<string>(),pairs:CorrectedDrawing<T>[]=[],folder=folderOf(dir),entries=knownEntries(folder).filter(entry=>entry.saves.length);
  if(!entries.length)return {own,pairs};
  const byGround=new Map<string,T[]>();
  for(const map of maps)if(map.ground)byGround.set(map.ground,[...byGround.get(map.ground)??[],map]);
  for(const {id,mode,seed,model,drawnAt,drawn,again,saves} of entries){
    if(saves.some(save=>excluded(save)||byGround.get(save.ground)?.some(excluded)))continue;
    const here=saves.filter(({ground})=>byGround.has(ground)),made=here.findLast(({changed})=>changed>=MUCH_CHANGED);
    const save=here.findLast(({changed})=>changed>=HARDLY_CHANGED&&changed<REMADE);
    if(made)own.add(made.ground);
    if(save){
      const read=(end:string)=>parsePmsFull(gunzipSync(fs.readFileSync(path.join(folder,id+end)))),copies=byGround.get(save.ground)!;
      pairs.push({id,mode,seed,model,drawnAt,drawn,map:copies.find(map=>auditKey(map)===auditKey(save))??copies[0],changed:save.changed,drawings:()=>drawn.map((_,i)=>read(`.drawn-${i}.pms.gz`)),
        again:()=>again.map(({outlines},i)=>({outlines,map:read(`.again-${i}.pms.gz`)}))});
    }
  }
  return {own,pairs};
}

/** How many pairs a lesson could be made of now. The ratings are read only when there is a drawing to ask about. */
export function countCorrections(dir:string,maps:readonly MapIndexEntry[]):number {
  let excluded:Excluded|undefined;
  return corrections(dir,maps.filter(loadable),map=>(excluded??=labelledLibrary(dir).excluded)(map)).pairs.length;
}

/** Where the map in the editor came from: the drawing it was opened as, or the file it was opened from. */
export interface Origin { drawing?:unknown; file?:{fullPath:string;ground?:string}|null }

export class CorrectedDrawings {
  readonly grounds:DrawnGrounds;
  private readonly folder:string;
  constructor(dir:string,private readonly limit=PLANES_BYTES) {
    this.folder=folderOf(dir);
    this.grounds=new DrawnGrounds(dir);
  }
  private file(id:string,end:string) { return path.join(this.folder,id+end); }
  private write(entry:Entry) {
    writeFileAtomic(this.file(entry.id,'.json'),Buffer.from(JSON.stringify(entry)));
    // Two changes can have one time on some file systems
    lately.delete(this.folder);
  }
  private read(id:unknown) { return validDrawingId(id)?entryIn(this.folder,id):undefined; }
  private addMap(entry:Entry,pms:Uint8Array,ground:string) {
    if(entry.drawn.includes(ground))return;
    fs.mkdirSync(this.folder,{recursive:true});
    writeFileAtomic(this.file(entry.id,`.drawn-${entry.drawn.length}.pms.gz`),gzipSync(pms));
    entry.drawn.push(ground);
    this.write(entry);
  }

  /** Call when the editor opens the map of a drawing, or saves it as it was drawn. `kept`: where the drawing lies. */
  opened(id:string,pms:Uint8Array,kept:KeptDrawings) {
    const ground=groundOf(pms);
    if(!ground||!validDrawingId(id))return;
    const {request,seed,model,at}=kept.about(id),known=this.read(id);
    this.addMap(known??{version:1,id,at:new Date().toISOString(),mode:request.mode,seed,model,drawnAt:at,drawn:[],again:[],saves:[]},pms,ground);
    if(known)return;
    kept.lend(id,this.file(id,'.planes.gz'),this.file(id,'.lists.json'));
    this.tidy();
  }

  /** The drawing a map in the editor came from. A map of a drawing that was saved before drawings were kept is what was drawn. */
  private origin({drawing,file}:Origin):Entry|undefined {
    const known=this.read(drawing);
    if(known||!file?.ground)return known;
    const {fullPath,ground}=file;
    const found=knownEntries(this.folder).findLast(({drawn,again,saves})=>drawn.includes(ground)||[...again,...saves].some(map=>map.ground===ground));
    if(found||!this.grounds.knows(ground))return structuredClone(found);
    const pms=fs.readFileSync(fullPath);
    if(groundOf(pms)!==ground)return;
    const entry:Entry={version:1,id:'saved-'+ground.replace('/','-'),at:new Date().toISOString(),drawn:[],again:[],saves:[]};
    this.addMap(entry,pms,ground);
    return entry;
  }

  /** Call when a part of such a map was drawn again and taken. */
  redrawn(from:Origin,outlines:Point[][],pms:Uint8Array) {
    const entry=this.origin(from),ground=groundOf(pms);
    if(!entry||!ground)return;
    writeFileAtomic(this.file(entry.id,`.again-${entry.again.length}.pms.gz`),gzipSync(pms));
    entry.again.push({ground,outlines});
    this.write(entry);
  }

  /** Call before a map of the editor is written, because its file may be the one it came from. What it returns is for after that,
   * with `kept`, where the drawing lies. */
  saving(from:Origin):(name:string,pms:Uint8Array,kept:KeptDrawings)=>void {
    const id=this.origin(from)?.id;
    return (name,pms,kept)=>{
      const {ground,crc32}=parsePmsSummary(pms),{drawing}=from;
      if(!ground)return;
      // The gallery saves a drawing without opening it.
      if(!id&&validDrawingId(drawing)&&this.grounds.knows(ground))this.opened(drawing,pms,kept);
      const entry=this.read(id??drawing);
      if(!entry)return;
      const read=(end:string)=>parsePmsFull(gunzipSync(fs.readFileSync(this.file(entry.id,end))));
      const changed=entry.drawn.includes(ground)?0:groundChange(parsePmsFull(pms),entry.drawn.map((_,i)=>read(`.drawn-${i}.pms.gz`)),
        entry.again.map(({outlines},i)=>({outlines,map:read(`.again-${i}.pms.gz`)})))?.share??1;
      // Learned from as a map of its own it would teach the Map AI its own drawing.
      if(changed<MUCH_CHANGED)this.grounds.note(pms);
      entry.saves=[...entry.saves.filter(save=>save.ground!==ground),{ground,crc32,fileSize:pms.length,name,at:new Date().toISOString(),changed:Math.round(changed*1e5)/1e5}].slice(-SAVES);
      this.write(entry);
    };
  }

  /** The oldest drawings nobody saved go, then the planes of the oldest ones over the limit: the maps say enough for a training. */
  private tidy() {
    const entries=entriesIn(this.folder),idle=entries.filter(({saves})=>!saves.length),gone=new Set(idle.slice(0,-NEVER_SAVED).map(({id})=>id));
    for(const name of fs.readdirSync(this.folder))if(gone.has(name.split('.')[0]))fs.rmSync(path.join(this.folder,name),{force:true});
    let room=this.limit;
    for(const {id} of entries.reverse()){
      const size=fs.statSync(this.file(id,'.planes.gz'),{throwIfNoEntry:false})?.size??0;
      if((room-=size)<0)fs.rmSync(this.file(id,'.planes.gz'),{force:true});
    }
  }
}
