import fs from 'node:fs';
import path from 'node:path';
import type { SceneryContent } from '../shared/apiTypes';
import { t } from './i18n';

/** What scripts/ai/scenery-sheets.ts wrote about a scenery file. Identical and mirrored pictures share a
 * `group`. `unsuitable`: a signature, dedication, logo, advert, nudity, gore or a broken picture. */
export interface SceneryDescription { name:string; group:string; unsuitable:boolean; category:string; subcategory:string; tags:string[]; caption:string }

let cache:{file:string;stamp:string;rows:SceneryDescription[]}|undefined;

/** The descriptions, or none when this installation has none. A file that cannot be read throws: status 503 and
 * a sentence that names it and says what helps. */
export function readSceneryDescriptions(dir:string):SceneryDescription[]{
  const file=path.join(dir,'scenery-descriptions','descriptions.jsonl');
  const stat=fs.statSync(file,{throwIfNoEntry:false});
  if(!stat)return [];
  const stamp=[stat.size,stat.mtimeMs,stat.ino].join('/');
  if(cache?.file!==file||cache.stamp!==stamp){
    const rows:SceneryDescription[]=[];
    try{
      for(const line of fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'').split(/\r?\n/)){
        if(!line.trim())continue;
        const {key,group,unsuitable,category,subcategory,tags,caption}=JSON.parse(line);
        if(typeof key==='string'&&/^scenery\//i.test(key))
          rows.push({name:key.slice(8).toLowerCase(),group:String(group),unsuitable:unsuitable===true,
            category:String(category),subcategory:String(subcategory),tags:Array.isArray(tags)?tags.map(String):[],caption:String(caption)});
      }
    }catch(error){
      throw Object.assign(Error(t('The file with the descriptions of the pictures is damaged: {file}. Run “npx tsx scripts/ai/scenery-sheets.ts check” in the folder of this program, which makes it again, or put the file back from a copy.',{file}),{cause:error}),{status:503});
    }
    cache={file,stamp,rows};
  }
  return cache.rows;
}

/** What the editor searches by when somebody types "bridge" instead of a file name. */
export const sceneryContents=(dir:string):SceneryContent[]=>readSceneryDescriptions(dir).map(({name,unsuitable,category,subcategory,tags,caption})=>
  ({name,category,subcategory,tags,caption:caption.replace(/^unsuitable: /,''),...(unsuitable?{unsuitable:true as const}:{})}));

const readList=<T>(file:string):T[]=>{
  try { const list:unknown=JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'')); return Array.isArray(list)?list:[]; }
  catch { return []; }
};

/** How many of the scenery files came after the descriptions were written. Files that show nothing or cannot be read
 * never get a description and are not counted. Without any descriptions nothing is new. */
export function countNewPictures(dir:string,files:readonly string[]):number{
  const known=new Set(readSceneryDescriptions(dir).map(a=>a.name));
  if(!known.size)return 0;
  const left=new Set(files.map(name=>name.toLowerCase()).filter(name=>!known.has(name)));
  if(!left.size)return 0;
  const builds=path.join(dir,'scenery-descriptions','builds');
  for(const name of fs.existsSync(builds)?fs.readdirSync(builds):[]){
    if(!/\.json$/i.test(name))continue;
    const {empty}=JSON.parse(fs.readFileSync(path.join(builds,name),'utf8')) as {empty?:string[]};
    for(const key of empty??[])left.delete(key.toLowerCase().replace(/^scenery\//,''));
  }
  for(const {kind,name,valid} of readList<{kind:string;name:string;valid:boolean}>(path.join(dir,'visual-cache','assets.json')))
    if(kind==='scenery'&&!valid)left.delete(name.toLowerCase());
  return left.size;
}
