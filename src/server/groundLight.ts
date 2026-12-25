/** How bright the ground of the owner's rated maps is, so that a drawing of the Map AI is not far darker
 * than they are (src/shared/mapgen/light.ts). Every map and every texture is measured once. */
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import type { MapIndexEntry } from '../shared/apiTypes';
import type { MapAiMode } from '../shared/mapgen/api';
import { groundColour, lightOf, type Colour, type MapLight } from '../shared/mapgen/light';
import { parsePmsFull } from '../shared/pmsParser';
import { decodeBmpToRgba, isBufferBmpMagic } from './bmpDecoder';
import { CacheFile } from './cacheFile';
import { auditKey, loadable } from './climbCollections';
import { pauses } from './copySignature';
import type { SoldatMapScanner } from './soldatScanner';
import { modeReader } from './trainingModes';
import { labelledLibrary } from './trainingStore';

/** With fewer rated maps than this their brightness says nothing about a mode. */
const ENOUGH=20;
/** This share of the rated maps may be darker than a drawing. */
const EDGE=.1;
/** The texture of a map whose own one is missing. */
const FALLBACK='default.bmp';

/** The rated maps a drawing of `mode` is measured against: of four stars and more, of three where those are few, and
 * those of all modes together where a mode has hardly any. */
export function brightnessModels<T extends { mode:string; stars:number }>(rated:readonly T[],mode:string):T[] {
  for(const [least,any] of [[4,false],[3,false],[4,true]] as const){
    const maps=rated.filter(map=>map.stars>=least&&(any||map.mode===mode));
    if(maps.length>=ENOUGH)return maps;
  }
  return [];
}

export class GroundLight {
  private readonly cache:CacheFile;
  private readonly measured=new Map<MapAiMode,{of:string;least:Promise<number|undefined>}>();

  constructor(private readonly dir:string,private readonly scanner:Pick<SoldatMapScanner,'getAllEntries'|'getIndexStamp'|'getResolver'>,cacheDir:string) {
    this.cache=new CacheFile(path.join(cacheDir,'ground-light.sqlite'),db=>db.exec(`
      CREATE TABLE IF NOT EXISTS map (key TEXT PRIMARY KEY, colour TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS texture (key TEXT PRIMARY KEY, colour TEXT NOT NULL) STRICT`));
  }
  close() { this.cache.close(); }

  private known(table:'map'|'texture',key:string):Colour|null|undefined {
    const row=this.cache.use(db=>db.prepare(`SELECT colour FROM ${table} WHERE key=?`).get(key)) as {colour:string}|undefined;
    return row&&JSON.parse(row.colour);
  }
  private keep(table:'map'|'texture',key:string,colour:Colour|null) {
    this.cache.use(db=>db.prepare(`INSERT OR REPLACE INTO ${table} (key,colour) VALUES (?,?)`).run(key,JSON.stringify(colour)));
    return colour;
  }

  /** The mean colour of a texture as the game shows it, or undefined when it cannot be read. */
  private async texture(name:string):Promise<Colour|undefined> {
    const file=this.scanner.getResolver().findBestRenderFile('textures',name)?.fullPath;
    if(!file)return;
    try {
      const {size,mtimeMs}=fs.statSync(file),key=[file,size,mtimeMs].join('|'),known=this.known('texture',key);
      if(known)return known;
      const bytes=fs.readFileSync(file);
      const image=isBufferBmpMagic(bytes)?(({rgba,width,height})=>sharp(rgba,{raw:{width,height,channels:4}}))(decodeBmpToRgba(bytes)):sharp(bytes,{pages:1});
      const {channels}=await sharp(await image.toColourspace('srgb').removeAlpha().png().toBuffer()).stats();
      return this.keep('texture',key,[0,1,2].map(i=>channels[i].mean/255) as Colour)??undefined;
    } catch(error) { console.warn('[map-ai] The texture',name,'could not be measured:',(error as Error).message); }
  }
  /** The mean colour of the ground of a map, or null when it has none or cannot be read. */
  private ground(entry:MapIndexEntry):Colour|null {
    const key=auditKey(entry),known=this.known('map',key);
    if(known!==undefined)return known;
    let colour:Colour|null=null;
    try { colour=groundColour(parsePmsFull(fs.readFileSync(entry.fullPath)))?.mean??null; }
    catch { /* It counts for nothing. */ }
    return this.keep('map',key,colour);
  }

  private async measure(mode:MapAiMode):Promise<number|undefined> {
    const entries=this.scanner.getAllEntries(),{labels,excluded}=labelledLibrary(this.dir,entries),modeOf=modeReader(this.dir),rest=pauses();
    const rated=entries.flatMap(entry=>{
      const label=labels.get(entry.id);
      return label?.rating&&label.rating>=3&&loadable(entry)&&!excluded(entry)?[{entry,stars:label.rating,mode:modeOf(entry,label)}]:[];
    });
    const textures=new Map<string,Colour|undefined>(),lights:number[]=[];
    for(const {entry} of brightnessModels(rated,mode)){
      const name=entry.texture.toLowerCase();
      if(!textures.has(name))textures.set(name,await this.texture(entry.texture));
      const ground=this.ground(entry),texture=textures.get(name);
      if(ground&&texture)lights.push(lightOf(ground,texture));
      if(rest.due())await rest.rest();
    }
    if(lights.length<ENOUGH)return;
    lights.sort((a,b)=>a-b);
    return lights[Math.floor(EDGE*(lights.length-1))];
  }

  /** The light for a drawing of `mode` with this texture, and what it is made of. Undefined when there is nothing to go by. */
  async of(mode:MapAiMode,texture:string|null|undefined):Promise<MapLight&{textures:Record<string,Colour|undefined>}|undefined> {
    try {
      const of=this.scanner.getIndexStamp()+'|'+fs.statSync(path.join(this.dir,'training-labels.sqlite'),{throwIfNoEntry:false})?.mtimeMs;
      let known=this.measured.get(mode);
      if(known?.of!==of)this.measured.set(mode,known={of,least:this.measure(mode)});
      const least=await known.least;
      if(least===undefined)return;
      const textures:Record<string,Colour|undefined>={};
      for(const name of [texture||FALLBACK,FALLBACK])textures[name.toLowerCase()]=await this.texture(name);
      return {least,textures,texture:name=>textures[name.toLowerCase()]};
    } catch(error) {
      this.measured.delete(mode);
      console.warn('[map-ai] The brightness of the rated maps could not be measured:',(error as Error).message);
    }
  }
}
