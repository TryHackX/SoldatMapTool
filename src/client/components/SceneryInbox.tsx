import { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Pencil, X } from 'lucide-react';
import type { VisualModel } from '@shared/visualModel';
import { SceneryReviewDialog } from './SceneryReviewDialog';
import { sceneryLabel } from './sceneryTerms';
import { skippedArtwork } from '../utils/sceneryBatch';
import { jobRequest, postJob, sentenceOf } from '../utils/jobRequest';
import { updateSceneryReview } from '../utils/updateSceneryReview';
import { t } from '../i18n';
import { useModalDismiss } from '../utils/useModalDismiss';
import { TrainingProgress } from './TrainingProgress';

async function load(catalogue:boolean,signal?:AbortSignal):Promise<VisualModel|undefined>{
  const timeout=AbortSignal.timeout(60000);
  const abort=signal?AbortSignal.any([signal,timeout]):timeout;
  return (await (catalogue?jobRequest<{visual?:VisualModel}>('/api/editor/course-scenery',{signal:abort}):
    postJob<{visual?:VisualModel}>('/api/editor/scenery-labels/queue',skippedArtwork(),abort))).visual;
}

const perPage=12;
const field='min-w-0 rounded-md border border-zinc-700 bg-zinc-950 px-2 py-1.5 text-zinc-100';
type Batch={names:string[];start:number;uncertain:boolean};

export function artworkMatches(model:VisualModel,query:string,scope:string){
  const key=query.trim().toLowerCase();
  return model.items.concat(model.extra??[]).filter(a=>{
    if(!a.roles)return false;
    if(key&&!a.name.toLowerCase().includes(key)&&!sceneryLabel(a.label).toLowerCase().includes(key))return false;
    if(scope==='reviewed')return !!a.review;
    if(scope==='inspected')return !!a.inspected;
    return !scope||!!a.barred;
  });
}

export function ArtworkCatalogue({model,open}:{model:VisualModel;open:(batch:Batch)=>void}){
  const [query,setQuery]=useState('');
  const [scope,setScope]=useState('');
  const [page,setPage]=useState(0);
  const matches=useMemo(()=>artworkMatches(model,query,scope),[model,query,scope]);
  const last=Math.max(0,Math.ceil(matches.length/perPage)-1);
  const current=Math.min(page,last),offset=current*perPage;
  return <>
    <div className="flex flex-wrap gap-2">
      <input type="search" className={field+' flex-1 basis-52'} aria-label={t('Search by file name or content')}
        placeholder={t('Search by file name or content')} value={query} onChange={e=>{setQuery(e.target.value);setPage(0);}}/>
      <select className={field} aria-label={t('Filter pictures')} value={scope} onChange={e=>{setScope(e.target.value);setPage(0);}}>
        <option value="">{t('All pictures')}</option>
        <option value="reviewed">{t('My corrections')}</option>
        <option value="inspected">{t('Reviewed before')}</option>
        <option value="barred">{t('Never used in generated maps')}</option>
      </select>
    </div>
    <div className="flex items-center justify-between">
      <button type="button" className="p-1 disabled:opacity-30" disabled={!current} aria-label={t('Previous page')} onClick={()=>setPage(current-1)}><ChevronLeft size={16}/></button>
      <span role="status">{matches.length?(offset+1)+'–'+Math.min(matches.length,offset+perPage)+' / '+matches.length:t('No picture fits')}</span>
      <button type="button" className="p-1 disabled:opacity-30" disabled={current>=last} aria-label={t('Next page')} onClick={()=>setPage(current+1)}><ChevronRight size={16}/></button>
    </div>
    <div className="grid gap-2 overflow-y-auto overscroll-contain sm:grid-cols-2">
      {matches.slice(offset,offset+perPage).map((a,i)=><button type="button" key={a.name}
        className="flex min-w-0 items-center gap-2 rounded-md border border-zinc-700 p-2 text-left text-xs hover:bg-zinc-800"
        title={t('Correct the description')} onClick={()=>open({names:matches.map(m=>m.name),start:offset+i,uncertain:false})}>
        <img alt="" className="size-14 shrink-0 rounded bg-zinc-950 object-contain"
          src={'/api/assets?category=scenery-gfx&name='+encodeURIComponent(a.name)+'&convert=png&colorkey=1'}/>
        <span className="min-w-0 flex-1">
          <span className="break-all font-semibold">{a.name}</span>
          <span className="block text-zinc-400">{sceneryLabel(a.label)} · {a.width}×{a.height}</span>
          {a.review?<span className="block text-emerald-300">{t('My correction')}</span>:
            a.inspected&&<span className="block text-sky-300">{t('Reviewed before')}</span>}
          {a.barred&&<span className="block text-amber-300">{t('Never used in generated maps')}</span>}
        </span>
        <Pencil size={14} className="shrink-0 text-cyan-200"/>
      </button>)}
    </div>
  </>;
}

// Fetch the proposals on demand only. Freeze the batch while a person is
// reviewing it so a save cannot move an unrelated item under their cursor.
export default function SceneryInbox({onClose,all=false}:{onClose:()=>void;all?:boolean}){
  const [catalogue,setCatalogue]=useState(all);
  const [model,setModel]=useState<VisualModel>();
  const [batch,setBatch]=useState<Batch>();
  const [state,setState]=useState<'loading'|'failed'|'empty'|'legacy'|'ready'>('loading');
  const [problem,setProblem]=useState<string>();
  function browse(){
    setModel(undefined);setBatch(undefined);setState('loading');setCatalogue(true);
  }
  useEffect(()=>{
    const controller=new AbortController();
    load(catalogue,controller.signal).then(result=>{
      if(controller.signal.aborted)return;
      if(!result){
        setState('legacy');
        return;
      }
      setModel(result);
      if(!catalogue&&result.items.length)setBatch({names:result.items.map(x=>x.name),start:0,uncertain:true});
      setState(catalogue||result.items.length?'ready':'empty');
    }).catch(error=>{if(!controller.signal.aborted){setProblem(sentenceOf(error));setState('failed');}});
    return ()=>controller.abort();
  },[catalogue]);
  const dismiss=useModalDismiss(!batch,onClose);
  const heading=t(catalogue?'All pictures':'Review pictures the AI is not sure about');
  return <>
    {model&&batch&&<SceneryReviewDialog queue={batch} model={model}
    design={{
      browseArtwork:catalogue?undefined:browse,
      closeScenery:catalogue?()=>setBatch(undefined):onClose,
      async reloadScenery(){
        // On conflict, restore even the file another tab just confirmed.
        const next=await load(true);
        if(!next)throw Error();
        setModel(next);
      },
      applySceneryReview(revision,item,affected){
        setModel(current=>current?updateSceneryReview(current,revision,item,affected):current);
      },
    }}/>}
  <div {...dismiss} aria-label={heading}
    className={batch?'hidden':'fixed inset-0 z-[80] flex items-center justify-center bg-black/75 p-3 text-zinc-200'}>
    <div className={'flex max-h-[95dvh] w-full flex-col gap-3 overflow-y-auto rounded-xl border border-zinc-700 bg-zinc-900 p-4 text-sm '+(catalogue?'max-w-3xl':'max-w-sm')}>
      <header className="flex items-center justify-between gap-2">
        <h2 className="font-semibold">{heading}</h2>
        <button type="button" onClick={onClose} aria-label={t('Close')} className="rounded p-1 hover:bg-zinc-700"><X size={18}/></button>
      </header>
      {catalogue&&model?<ArtworkCatalogue model={model} open={setBatch}/>:state!=='ready'&&<p role="status" className="text-zinc-300">{state==='failed'?problem??t('Could not load the pictures. Open this window again.'):
        state==='empty'?t('No uncertain picture is left. Look again after the next training of the pictures.'):
        state==='legacy'?t('Train visual AI under Settings → AI training to get suggestions for the pictures.'):t('Checking the scenery pictures…')}</p>}
      {!catalogue&&<button type="button" className="text-left text-cyan-200 hover:underline" onClick={browse}>{t('Look through all pictures')}</button>}
      {!batch&&state!=='loading'&&<TrainingProgress kind="scenery" revision={model?.reviewRevision} created={model?.report.created}/>}
    </div>
  </div></>;
}
