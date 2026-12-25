import type { RequestHandler } from 'express';
import { rankEditorChoices, type ChoicePoint, type EditorChoiceModel } from '../shared/editorChoices';
import { compatibility, visualCode, type VisualItem, type VisualModel } from '../shared/visualModel';
import type { SoldatAssetResolver } from './assetResolver';
import { currentEditorChoices } from './editorChoices';
import { readSceneryLabels, reviewOverlay } from './sceneryLabels';
import { currentVisualFile, readVisual } from './visualService';

type Query={point:ChoicePoint;replace:boolean;mode:string;terrain:string;texture:string;near:string[]};
const key=(f:string)=>f.toLowerCase().replace(/\.(bmp|png)$/,'');
const modes=['ctf','symmetric','trenchwars','climb','rscs','other'];
const role=(a:VisualItem)=>a.review?.mount??a.learnedReview?.mount??a.mount??a.roles?.[0]?.role;
export function rankScenery(model:VisualModel,overlay:(a:VisualItem)=>VisualItem,choices:EditorChoiceModel|undefined,
  {point,replace,mode,terrain,texture,near}:Query){
  const mi=modes.indexOf(mode);
  const items=model.items.concat(model.extra??[]).map(overlay);
  const byName=new Map(items.filter(a=>a.roles).map(a=>[key(a.name),a]));
  const source=replace&&byName.get(key(point.file))||undefined;
  const surface=items.find(a=>!a.roles&&key(a.name)===key(texture));
  const neighbors=near.map(n=>byName.get(key(n))).filter((a):a is VisualItem=>!!a);
  const known=new Set(neighbors.map(a=>key(a.name)));
  const mates=new Set(neighbors.flatMap(a=>a.mates??[]).map(key));
  const like=rankEditorChoices(choices,mode,texture,point,terrain);
  const nearby=neighbors.map(visualCode);
  const ranked=[];
  for(const [name,item] of byName){
    const review=item.review??item.learnedReview;
    if(review?.usage==='exclude'||name===key(point.file)&&replace)continue;
    const c=visualCode(item);
    const close=nearby.reduce((sum,n)=>sum+compatibility(c,n),0)/Math.max(1,nearby.length);
    const relation=mates.has(name)||item.mates?.some(n=>known.has(key(n)));
    const same=source&&role(item)===role(source);
    const pref=like.get(item.name.toLowerCase())??0;
    const score=(source?1.6*compatibility(visualCode(source),c)+(same ? .64:0)
      -.24*Math.min(3,Math.abs(Math.log((source.width/source.height)/(item.width/item.height)))):0)+
      (surface?compatibility(visualCode(surface),c)*.75:0)+close*.95+
      (relation ? .82:0)+(mi>=0&&mi<4 ? .06*Math.log1p(item.counts[mi]):0)+pref*4-(known.has(name) ? .58:0);
    const reason=pref>.04?'choice':relation?'mate':same?'role':nearby.length?'near':surface?'texture':'mode';
    ranked.push({item,score,reason});
  }
  return ranked.sort((a,b)=>b.score-a.score);
}

export function editorSuggestions(dir:string,resolver:()=>SoldatAssetResolver):RequestHandler{
  return async(req,res)=>{
    res.set('Cache-Control','no-store');
    const q=req.body as Query,p=q?.point;
    const str=(s:string)=>typeof s==='string'&&s.length<=100;
    if(!p||!str(p.file)||![p.width,p.height].every(n=>Number.isFinite(n)&&n>0)||
      !Number.isFinite(p.x)||!Number.isFinite(p.y)||![0,1,2].includes(p.level)||!str(q.texture)||!str(q.terrain)||
      !modes.includes(q.mode)||typeof q.replace!=='boolean'||!Array.isArray(q.near)||q.near.length>8||!q.near.every(str)){
      res.sendStatus(400);return;
    }
    const model=readVisual(dir);
    if(!model){res.json([]);return;}
    const ranked=rankScenery(model,reviewOverlay(model,readSceneryLabels(dir)),currentEditorChoices(dir),q);
    const seen=new Set<string>(),data=[];
    const disk=resolver();
    for(let i=0;i<Math.min(256,ranked.length)&&data.length<18;i+=32){
      const batch=ranked.slice(i,i+32);
      const valid=await Promise.all(batch.map(r=>currentVisualFile(disk,'scenery-gfx',r.item)));
      for(const [j,{item,reason}] of batch.entries()){
        if(!valid[j]||seen.has(item.code))continue;
        seen.add(item.code);
        data.push({name:item.name,reason});
      }
    }
    res.json(data.slice(0,18));
  };
}
