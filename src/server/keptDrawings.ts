/** Drawings of the Map AI: what the worker drew, kept so that it can be made into a map again with
 * another number of polygons or without a picture. The last ones stay in the New map window after a restart, those of the
 * gallery (drawingGallery.ts) until the owner deletes them.
 *
 * One drawing is up to three files: `ID.planes.gz`, `ID.json` (what was asked for, the marks, and the lists
 * the worker wrote) and `ID.jpg`, a small picture that the window took of the finished map. */
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { gunzipSync, gzip } from 'node:zlib';
import type { DrawnMap } from '../shared/mapgen/assemble';
import type { CheckedDrawing } from '../shared/mapgen/drawingCheck';
import { MAP_AI_KEPT, validDrawingId, type MapAiDrawing } from '../shared/mapgen/api';
import { t } from './i18n';
import { writeFileAtomic } from './safeFileWriter';

const PLANES='.planes.gz',ABOUT='.json',PICTURE='.jpg';
type Lists=Omit<DrawnMap,'planes'>;
/** `waypoints`: the paths for bots of the map, once it was looked over (drawingCheck.ts). */
interface Kept { drawing:MapAiDrawing; drawn:Lists; waypoints?:CheckedDrawing['waypoints'] }

export class KeptDrawings {
  /** Without a limit nothing is dropped by itself, and a drawing is on the disk for certain before it counts as kept. */
  constructor(readonly folder:string,private readonly limit:typeof MAP_AI_KEPT|null=MAP_AI_KEPT) {}

  private read(id:string):Kept|undefined {
    if(!validDrawingId(id))return;
    try {
      const kept:Kept=JSON.parse(fs.readFileSync(path.join(this.folder,id+ABOUT),'utf8'));
      if(kept.drawing.id===id&&kept.drawn.props&&fs.existsSync(path.join(this.folder,id+PLANES)))return kept;
    } catch { /* Gone, or cut short: it is cleared away with the next drawing. */ }
  }
  private known(id:string):Kept {
    const kept=this.read(id);
    if(!kept)throw Object.assign(Error(!this.limit?t('this_drawing_is_not_in_the_gallery_any'):t('this_drawing_is_not_kept_any_more_only',{n:this.limit.drawings})),{status:404});
    return kept;
  }
  private write(kept:Kept) { writeFileAtomic(path.join(this.folder,kept.drawing.id+ABOUT),Buffer.from(JSON.stringify(kept)),!this.limit); }

  /** Oldest first, the maps of one request in their order. */
  list():MapAiDrawing[] {
    let names:string[]=[];
    try { names=fs.readdirSync(this.folder); } catch { /* Nothing drawn yet. */ }
    return names.flatMap(name=>name.endsWith(ABOUT)?this.read(name.slice(0,-ABOUT.length))?.drawing??[]:[])
      .sort((a,b)=>a.at<b.at?-1:a.at>b.at?1:a.id<b.id?-1:1);
  }

  async keep(drawing:MapAiDrawing,drawn:Lists,planes:Uint8Array,picture?:Uint8Array) {
    const packed=await promisify(gzip)(planes,{level:1});
    fs.mkdirSync(this.folder,{recursive:true});
    writeFileAtomic(path.join(this.folder,drawing.id+PLANES),packed,!this.limit);
    if(picture)writeFileAtomic(path.join(this.folder,drawing.id+PICTURE),picture,false);
    this.write({drawing:picture?{...drawing,picture:true}:drawing,drawn});
    if(this.limit)this.tidy(this.limit);
  }
  remove(id:string) {
    if(!validDrawingId(id))return;
    for(const ending of [ABOUT,PLANES,PICTURE])fs.rmSync(path.join(this.folder,id+ending),{force:true});
  }
  /** Bytes of every drawing, by id. A drawing that was cut off while it was written is cleared away. */
  sizes():Map<string,number> {
    const sizes=new Map<string,number>();
    let names:string[]=[];
    try { names=fs.readdirSync(this.folder); } catch { /* Nothing drawn yet. */ }
    const whole=new Set(names.filter(name=>name.endsWith(ABOUT)).map(name=>name.slice(0,-ABOUT.length)));
    for(const name of names){
      const id=[PLANES,ABOUT,PICTURE].flatMap(ending=>name.endsWith(ending)?[name.slice(0,-ending.length)]:[])[0];
      if(id===undefined)continue;
      if(whole.has(id))sizes.set(id,(sizes.get(id)??0)+fs.statSync(path.join(this.folder,name)).size);
      else fs.rmSync(path.join(this.folder,name),{force:true});
    }
    return sizes;
  }
  /** Drops the oldest drawings over the limits, and whatever else a cut-off write left behind. */
  private tidy(limit:typeof MAP_AI_KEPT) {
    const sizes=new Map(fs.readdirSync(this.folder).map(name=>[name,fs.statSync(path.join(this.folder,name)).size]));
    let room=limit.bytes;
    const stays=new Set<string>();
    for(const {id} of this.list().reverse().slice(0,limit.drawings)){
      const files=[PLANES,ABOUT,PICTURE].map(ending=>id+ending);
      room-=files.reduce((sum,name)=>sum+(sizes.get(name)??0),0);
      if(room<0)break;
      for(const name of files)stays.add(name);
    }
    for(const name of sizes.keys())if(!stays.has(name))fs.rmSync(path.join(this.folder,name),{force:true});
  }

  /** A drawing as the worker left it. The planes are a copy of their own: assembling changes them. */
  open(id:string):{drawing:MapAiDrawing;drawn:DrawnMap} {
    const {drawing,drawn}=this.known(id);
    const packed=fs.readFileSync(path.join(this.folder,id+PLANES));
    try { return {drawing,drawn:{...drawn,planes:new Uint8Array(gunzipSync(packed))}}; }
    catch(error) {
      // The computer went off before the planes were on the disk. One of the last drawings is only cleared away.
      if(!this.limit)throw error;
      this.remove(id);
      return this.open(id);
    }
  }
  change(id:string,patch:Partial<Pick<MapAiDrawing,'detail'|'opened'|'savedAs'|'deleted'>>) {
    const kept=this.known(id);
    this.write({...kept,drawing:{...kept.drawing,...patch}});
  }
  has(id:string) { return !!this.read(id); }
  about(id:string) { return this.known(id).drawing; }
  /** What was found out about its map (drawingCheck.ts). */
  checked(id:string):CheckedDrawing|undefined {
    const kept=this.read(id);
    return kept?.drawing.check&&{check:kept.drawing.check,waypoints:kept.waypoints??[]};
  }
  setChecked(id:string,{check,waypoints}:CheckedDrawing) {
    const {drawing,drawn}=this.known(id);
    this.write({drawing:{...drawing,check},drawn,waypoints});
  }
  setPicture(id:string,jpeg:Uint8Array) {
    const kept=this.known(id);
    writeFileAtomic(path.join(this.folder,id+PICTURE),jpeg,false);
    if(!kept.drawing.picture)this.write({...kept,drawing:{...kept.drawing,picture:true}});
  }
  /** Puts the files of a drawing under other names as well. They are never changed in place, so both names can share the space. */
  lend(id:string,planes:string,about:string) {
    this.known(id);
    for(const [ending,to] of [[PLANES,planes],[ABOUT,about]]){
      const from=path.join(this.folder,id+ending);
      try { fs.linkSync(from,to); }
      catch(error) { if((error as NodeJS.ErrnoException).code!=='EEXIST')fs.copyFileSync(from,to); }
    }
  }
  picture(id:string):Buffer|undefined {
    if(!validDrawingId(id))return;
    try { return fs.readFileSync(path.join(this.folder,id+PICTURE)); } catch { /* None was taken. */ }
  }
}
