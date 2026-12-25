import fs from 'node:fs';
import path from 'node:path';
import { validVisualModel, type VisualModel, type VisualFile } from '../shared/visualModel';
import type { SoldatAssetResolver } from './assetResolver';
import { writeFileAtomic } from './safeFileWriter';
import { barredBy, markBarred, readSceneryLabels, reviewOverlay } from './sceneryLabels';

const maxBytes=32*1024*1024;
let cache:{file:string;stamp:string;data:VisualModel}|undefined;
export function readVisual(dir:string):VisualModel|undefined {
  const file=path.join(dir,'visual.json');
  try{
    const stat=fs.statSync(file);
    if(!stat.isFile()||stat.size>maxBytes)return;
    const stamp=[stat.mtimeMs,stat.size,stat.ino].join('/');
    if(cache?.file===file&&cache.stamp===stamp)return cache.data;
    const data:VisualModel=JSON.parse(fs.readFileSync(file,'utf8'));
    if(!validVisualModel(data))return;
    cache={file,stamp,data};
    return data;
  }catch{return;}
}

export function publishVisual(dir:string,model:VisualModel) {
  if(!validVisualModel(model)||!model.items.some(x=>x.roles)||!model.items.some(x=>!x.roles))
    throw Error('Visual validation failed. Existing model kept.');
  const bytes=Buffer.from(JSON.stringify({...model,report:{...model.report,created:new Date().toISOString()}}));
  if(bytes.length>maxBytes)throw Error('Visual model too large');
  const previous=readVisual(dir);
  if(previous)writeFileAtomic(path.join(dir,'visual-previous.json'),Buffer.from(JSON.stringify(previous)));
  writeFileAtomic(path.join(dir,'visual.json'),bytes);
  cache=undefined;
}

/** Never trust paths in a model. Re-resolve the exact file and check live metadata
 * before the browser may add a new dependency to a generated map. */
export async function currentVisualFile(resolver:SoldatAssetResolver,category:'scenery-gfx'|'textures'|'textures/edges',item:VisualFile){
    const file=resolver.getExactDiskEntry(category,item.name);
    if(!file||file.sourcePriority||file.diskName!==item.name||
       resolver.findBestRenderFile(category,item.name)?.fullPath!==file.fullPath)return false;
    try{
      const meta=await fs.promises.lstat(file.fullPath);
      return meta.isFile()&&meta.size===item.size&&Math.abs(meta.mtimeMs-item.mtime)<1;
    }catch{return false;}
}

export async function activeVisual(dir:string,resolver:SoldatAssetResolver){
  const model=readVisual(dir);
  if(!model)return;
  const items:VisualModel['items']=[], extra:VisualModel['items']=[];
  const all=model.items.concat(model.extra??[]);
  for(let i=0;i<all.length;i+=64){
    const batch=all.slice(i,i+64);
    const ok=await Promise.all(batch.map(async item=>await currentVisualFile(resolver,item.roles?'scenery-gfx':'textures',item)&&
      (!item.edge||await currentVisualFile(resolver,'textures/edges',item.edge))));
    batch.forEach((item,k)=>{if(ok[k])(i+k<model.items.length?items:extra).push(item);});
  }
  if(!items.some(x=>x.roles)||!items.some(x=>!x.roles))return;
  const labels=readSceneryLabels(dir);
  const overlay=reviewOverlay({...model,items,extra},labels),mark=markBarred(barredBy(dir,labels));
  return {...model,lessons:undefined,reviewRevision:labels.revision,items:items.map(a=>mark(overlay(a))),
    extra:model.extra&&extra.map(a=>mark(overlay(a)))};
}
