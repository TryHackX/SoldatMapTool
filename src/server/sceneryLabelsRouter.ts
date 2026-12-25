import fs from 'node:fs';
import { Router, json, type ErrorRequestHandler, type Response } from 'express';
import { sendError } from './apiErrors';
import { t } from './i18n';
import { parseReview, type PictureUse, type ReviewBefore } from '../shared/sceneryReview';
import { visualFilename } from '../shared/visualModel';
import { sceneryQueue, SCENERY_BATCH_SIZE } from '../shared/sceneryQueue';
import type { SoldatAssetResolver } from './assetResolver';
import { currentVisualFile, readVisual } from './visualService';
import { artworkStem, barredArtwork, barredBy, editSceneryLabel, markBarred, readSceneryLabels, restoreReviews, reviewOverlay, usePicture } from './sceneryLabels';

/** A damaged file says itself what helps (sceneryDescriptions.ts). All else is a code the window has words for. */
function failed(res:Response,error:unknown){
  if((error as {status?:number}).status){sendError(res,error);return;}
  console.error('[Soldat Map Studio] Scenery reviews:',error);
  res.status(500).json({error:'storage'});
}

const wordBefore=(value:unknown):value is ReviewBefore=>{
  const {name,size,mtime,stored,made}=(value??{}) as ReviewBefore;
  if(!visualFilename(name,50)||!Number.isSafeInteger(size)||size<=0||!Number.isFinite(mtime)||typeof made!=='string')return false;
  if(stored===null)return true;
  try { return typeof stored==='string'&&!!parseReview(JSON.parse(stored)); } catch { return false; }
};

export function sceneryLabelsRouter(dir:string,getResolver:()=>SoldatAssetResolver){
  const router=Router();
  // A picture as a map names it, wherever the owner sees it: is it left out of generated maps, and leave it out.
  router.get('/picture',(req,res)=>{
    try {
      const barred=barredArtwork(dir);
      res.set('Cache-Control','no-store').json({barred:barred.has(artworkStem(String(req.query.file??''))),count:barred.size} satisfies PictureUse);
    } catch(error) { sendError(res,error); }
  });
  router.post('/picture',json({limit:'500kb'}),(req,res)=>{
    const {file,barred,undo}=(req.body??{}) as {file?:unknown;barred?:unknown;undo?:unknown};
    if(typeof file!=='string'||!file||file.length>260||typeof barred!=='boolean'||
        undo!==undefined&&!(Array.isArray(undo)&&undo.length&&undo.length<=1000&&undo.every(wordBefore))){res.sendStatus(400);return;}
    try {
      const answer=(state:Parameters<typeof barredBy>[1],back?:ReviewBefore[])=>{
        const now=barredBy(dir,state);
        res.set('Cache-Control','no-store').json({barred:now.has(artworkStem(file)),count:now.size,...(back?.length?{undo:back}:{})} satisfies PictureUse);
      };
      barredArtwork(dir);
      if(undo){
        const state=restoreReviews(dir,undo as ReviewBefore[]);
        if(!state)throw Object.assign(Error(t('This picture was changed again since. Choose anew whether generated maps may use it.')),{status:409});
        answer(state);
        return;
      }
      const found=getResolver().findBestRenderFile('scenery-gfx',file),stat=found&&fs.statSync(found.fullPath,{throwIfNoEntry:false});
      if(!found||!stat?.size||!visualFilename(found.diskName,50))
        throw Object.assign(Error(t('This picture is not on this computer, so generated maps cannot use it.')),{status:404});
      const picture={name:found.diskName,size:stat.size,mtime:stat.mtimeMs},model=readVisual(dir);
      const known=model?.items.concat(model.extra??[]).find(a=>a.roles&&a.name===picture.name);
      const {state,undo:back}=usePicture(dir,known?{...reviewOverlay(model!,readSceneryLabels(dir))(known),...picture}:picture,barred);
      answer(state,back);
    } catch(error) { sendError(res,error); }
  });
  // Ranks in memory first and looks at the files of the best few only.
  router.post('/queue',json({limit:'2mb'}),async(req,res)=>{
    res.set('Cache-Control','no-store');
    const {created,ids}=req.body??{};
    if(!Array.isArray(ids)||ids.length>30000||ids.some(id=>typeof id!=='string'||!/^[a-f0-9]{64}$/.test(id))||
        (created!==undefined&&typeof created!=='string')){res.sendStatus(400);return;}
    try{
      const model=readVisual(dir);
      if(!model){res.json({});return;}
      const all=model.items.concat(model.extra??[]).filter(a=>a.roles);
      if(!all.some(a=>a.suggestion)){res.json({});return;}
      const state=readSceneryLabels(dir),apply=reviewOverlay(model,state);
      const skip=created===model.report.created?new Set<string>(ids):new Set<string>();
      const queue=sceneryQueue({...model,items:all.map(apply),extra:undefined},skip,Infinity);
      const byName=new Map(all.map(a=>[a.name,a])),resolver=getResolver();
      const items:typeof all=[];
      for(let i=0;i<queue.length&&items.length<SCENERY_BATCH_SIZE;i+=24){
        const valid=await Promise.all(queue.slice(i,i+24).map(async item=>{
          if(!await currentVisualFile(resolver,'scenery-gfx',item))return;
          if(item.learnedFrom){
            const source=byName.get(item.learnedFrom);
            if(!source||!await currentVisualFile(resolver,'scenery-gfx',source))return byName.get(item.name);
          }
          return item;
        }));
        for(const item of valid)if(item&&items.length<SCENERY_BATCH_SIZE)items.push(item);
      }
      if(readVisual(dir)!==model){res.sendStatus(409);return;}
      res.json({visual:{version:model.version,report:model.report,items:items.map(markBarred(barredBy(dir,state))),reviewRevision:state.revision}});
    }catch(error){failed(res,error);}
  });
  router.use(json({limit:'5kb'}));
  router.post('/',async(req,res)=>{
    res.set('Cache-Control','no-store');
    const {name,size,mtime,revision}=req.body??{};
    const review=req.body?.review===null?null:parseReview(req.body?.review);
    if(!visualFilename(name,50)||!Number.isSafeInteger(size)||size<=0||!Number.isFinite(mtime)||
       !Number.isSafeInteger(revision)||revision<0||review===undefined){
      res.status(400).json({error:'invalid'});return;
    }
    try{
      const model=readVisual(dir);
      if(!model){res.status(503).json({error:'model'});return;}
      const files=model.items.concat(model.extra??[]).filter(a=>a.roles);
      const item=files.find(a=>a.name===name);
      const resolver=getResolver();
      if(!item||item.mtime!==mtime||item.size!==size||
          !await currentVisualFile(resolver,'scenery-gfx',item)||readVisual(dir)!==model){
        res.status(409).json({error:'changed'});return;
      }
      const before=barredBy(dir,readSceneryLabels(dir));
      const state=editSceneryLabel(dir,revision,item,review);
      if(!state){res.status(409).json({error:'revision'});return;}
      const barred=barredBy(dir,state),overlay=reviewOverlay(model,state),mark=markBarred(barred);
      const apply=(a:typeof item)=>mark(overlay(a));
      const learned=new Set(model.lessons?.filter(l=>l.from===name).map(l=>l.target));
      const changed=(a:typeof item)=>before.has(artworkStem(a.name))!==barred.has(artworkStem(a.name));
      res.json({revision:state.revision,item:apply(item),affected:files.filter(a=>learned.has(a.name)||changed(a)).map(apply)});
    }catch(error){failed(res,error);}
  });
  const bad:ErrorRequestHandler=(e,_req,res,_next)=>{res.status(e.status===413?413:400).json({error:'invalid'});};
  router.use(bad);
  return router;
}
