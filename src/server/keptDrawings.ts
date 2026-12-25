/** The last drawings of the Map AI: what the worker drew, kept so that it can be made into a map again with
 * another number of polygons or without a picture, and stays in the New map window after a restart.
 *
 * One drawing is up to three files: `ID.planes.gz`, `ID.json` (what was asked for, the marks, and the lists
 * the worker wrote) and `ID.jpg`, a small picture that the window took of the finished map. */
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { gunzipSync, gzip } from 'node:zlib';
import type { DrawnMap } from '../shared/mapgen/assemble';
import { MAP_AI_KEPT, validDrawingId, type MapAiDrawing } from '../shared/mapgen/api';
import { t } from './i18n';
import { writeFileAtomic } from './safeFileWriter';

const PLANES='.planes.gz',ABOUT='.json',PICTURE='.jpg';
type Lists=Omit<DrawnMap,'planes'>;
interface Kept { drawing:MapAiDrawing; drawn:Lists }

export class KeptDrawings {
  constructor(private readonly folder:string,private readonly limit=MAP_AI_KEPT) {}

  private read(id:string):Kept|undefined {
    if(!validDrawingId(id))return;
    try {
      const kept:Kept=JSON.parse(fs.readFileSync(path.join(this.folder,id+ABOUT),'utf8'));
      if(kept.drawing.id===id&&kept.drawn.props&&fs.existsSync(path.join(this.folder,id+PLANES)))return kept;
    } catch { /* Gone, or cut short: it is cleared away with the next drawing. */ }
  }
  private known(id:string):Kept {
    const kept=this.read(id);
    if(!kept)throw Object.assign(Error(t('This drawing is not kept any more, only the last {n} are. The same seed with the same settings draws it again.',{n:this.limit.drawings})),{status:404});
    return kept;
  }
  private write(kept:Kept) { writeFileAtomic(path.join(this.folder,kept.drawing.id+ABOUT),Buffer.from(JSON.stringify(kept)),false); }

  /** Oldest first, the maps of one request in their order. */
  list():MapAiDrawing[] {
    let names:string[]=[];
    try { names=fs.readdirSync(this.folder); } catch { /* Nothing drawn yet. */ }
    return names.flatMap(name=>name.endsWith(ABOUT)?this.read(name.slice(0,-ABOUT.length))?.drawing??[]:[])
      .sort((a,b)=>a.at<b.at?-1:a.at>b.at?1:a.id<b.id?-1:1);
  }

  async keep(drawing:MapAiDrawing,drawn:Lists,planes:Uint8Array) {
    const packed=await promisify(gzip)(planes,{level:1});
    fs.mkdirSync(this.folder,{recursive:true});
    writeFileAtomic(path.join(this.folder,drawing.id+PLANES),packed,false);
    this.write({drawing,drawn});
    this.tidy();
  }
  /** Drops the oldest drawings over the limits, and whatever else a cut-off write left behind. */
  private tidy() {
    const sizes=new Map(fs.readdirSync(this.folder).map(name=>[name,fs.statSync(path.join(this.folder,name)).size]));
    let room=this.limit.bytes;
    const stays=new Set<string>();
    for(const {id} of this.list().reverse().slice(0,this.limit.drawings)){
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
    return {drawing,drawn:{...drawn,planes:new Uint8Array(gunzipSync(fs.readFileSync(path.join(this.folder,id+PLANES))))}};
  }
  change(id:string,patch:Partial<Pick<MapAiDrawing,'detail'|'opened'|'savedAs'>>) {
    const {drawing,drawn}=this.known(id);
    this.write({drawing:{...drawing,...patch},drawn});
  }
  setPicture(id:string,jpeg:Uint8Array) {
    const {drawing,drawn}=this.known(id);
    writeFileAtomic(path.join(this.folder,id+PICTURE),jpeg,false);
    if(!drawing.picture)this.write({drawing:{...drawing,picture:true},drawn});
  }
  picture(id:string):Buffer|undefined {
    if(!validDrawingId(id))return;
    try { return fs.readFileSync(path.join(this.folder,id+PICTURE)); } catch { /* None was taken. */ }
  }
}
