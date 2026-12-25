import { useMemo, useRef, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, Moon, RotateCcw, Sun, X } from 'lucide-react';
import { defaultReview, mountForLabel, SCENERY_LABELS, type SceneryLabel, type SceneryReview } from '@shared/sceneryReview';
import type { VisualItem, VisualModel } from '@shared/visualModel';
import { sentenceOf } from '../utils/jobRequest';
import { useModalDismiss } from '../utils/useModalDismiss';
import { locale, t } from '../i18n';
import { sceneryLabel } from './sceneryTerms';
import { skipScenery } from '../utils/sceneryBatch';

const button='inline-flex items-center justify-center gap-1.5 rounded-md border border-zinc-700 px-2.5 py-2 font-medium text-zinc-200 enabled:hover:bg-zinc-800 disabled:opacity-40';
const primary=button+' border-emerald-500/60 bg-emerald-700 text-white enabled:hover:bg-emerald-600';
const field='w-full min-w-0 rounded-md border border-zinc-700 bg-zinc-950 p-2 text-zinc-100';
const caption='block min-w-0 space-y-1.5 text-zinc-300';
const labels=[...SCENERY_LABELS].sort((a,b)=>sceneryLabel(a).localeCompare(sceneryLabel(b),locale));

const dark=({rgb}:VisualItem)=>rgb[0]*.21+rgb[1]*.72+rgb[2]*.07<116;

function Picture({item,onShown}:{item:VisualItem;onShown:(name:string)=>void}){
  const [light,setLight]=useState(()=>dark(item));
  const [state,setState]=useState<'loading'|'shown'|'failed'>('loading');
  return <div className="space-y-2.5">
    <button type="button" className="ml-auto flex items-center gap-1 text-[11px] text-zinc-300 hover:text-white" onClick={()=>setLight(v=>!v)}>
      {light?<Moon size={14}/>:<Sun size={14}/>}{t(light?'Dark background':'Light background')}</button>
    <div className={'relative overflow-hidden rounded-md border border-zinc-700 p-4 '+(light?'bg-slate-200':'bg-zinc-800')}
      style={{backgroundImage:'repeating-conic-gradient(rgb(0 0 0/.1) 0% 25%, transparent 0% 50%)',backgroundSize:'22px 22px'}}>
      <img alt={item.name} className={'h-56 w-full object-contain sm:h-72 '+(Math.max(item.width,item.height)<72?'[image-rendering:pixelated]':'')}
        src={'/api/assets?category=scenery-gfx&name='+encodeURIComponent(item.name)+'&convert=png&colorkey=1'}
        onLoad={()=>{setState('shown');onShown(item.name);}} onError={()=>setState('failed')}/>
      {state!=='shown'&&<p role="status" className="absolute inset-0 grid place-items-center bg-zinc-800 text-zinc-400">
        {t(state==='failed'?'Preview unavailable':'Loading preview…')}</p>}
    </div>
  </div>;
}

function SceneryFields({item,value,change,uncertain}:{
  item:VisualItem;value:SceneryReview;change:(patch:Partial<SceneryReview>)=>void;uncertain?:boolean;
}){
  const first=defaultReview(item);
  const pickLabel=(label:SceneryLabel)=>change({label,mount:label===first.label?first.mount:mountForLabel(label)});
  const s=uncertain&&!item.inspected&&!item.review&&item.suggestion;
  const score=(n:number)=>n.toLocaleString(locale,{style:'percent',minimumFractionDigits:1,maximumFractionDigits:1});
  return <div className="min-w-0 space-y-3">
    {s&&<div className="space-y-2 rounded-lg border border-cyan-900 bg-cyan-950/25 p-2.5">
      <p className="font-medium text-cyan-100">{t('Which description fits?')}</p>
      <div className="flex flex-wrap gap-1.5">
        {([s.first,s.second]).map((label,i)=><button key={label} type="button" aria-pressed={value.label===label}
          className={button+' flex-1 border-cyan-900 text-left aria-pressed:border-cyan-400 aria-pressed:bg-cyan-900/60'}
          onClick={()=>pickLabel(label)}>
          <span className="flex-1">{sceneryLabel(label)}</span>
          <span className="whitespace-nowrap font-mono text-cyan-200">{score(i?s.next:s.top)}</span>
        </button>)}
      </div>
      <p className="text-[11px] leading-relaxed text-zinc-400">{t('These two descriptions scored almost equally. The scores are relative to all 39 classes. Choose another below if needed.')}</p>
    </div>}
    <label className={caption}><span>{t('What does the picture show?')}</span>
      <select aria-label={t('What does the picture show?')} className={field} value={value.label} onChange={e=>pickLabel(e.target.value as SceneryLabel)}>
        {labels.map(key=><option key={key} value={key}>{sceneryLabel(key)}</option>)}
      </select>
    </label>
    <label className="flex items-start gap-2 rounded-lg border border-zinc-700 p-2.5 text-zinc-100">
      <input type="checkbox" className="mt-0.5 accent-amber-500" checked={value.usage!=='auto'}
        onChange={e=>change({usage:!e.target.checked?'auto':first.usage==='exclude'?'exclude':'manual'})}/>
      <span>{t('Never use this picture in generated maps')}
        <span className="block text-[11px] text-zinc-400">{t('Identical copies under other names are left out as well.')}</span></span>
    </label>
  </div>;
}

type Feedback='saved'|'reset'|'reloaded'|'failed'|'conflict'|'unavailable';
type Confirm='reset'|'close'|'skip'|'catalogue'|number;
export function SceneryReviewDialog({design,queue,model}:{
  design:{
    applySceneryReview(revision:number,item:VisualItem,affected?:VisualItem[]):void;
    reloadScenery():Promise<void>;
    closeScenery():void;
    browseArtwork?():void;
  };
  queue:{names:string[];start:number;uncertain:boolean};model:VisualModel;
}){
  const [index,setIndex]=useState(queue.start);
  const [preview,setPreview]=useState<string>();
  const [draft,setDraft]=useState<SceneryReview>();
  const [busy,setBusy]=useState<'reload'|'write'>();
  const [feedback,setFeedback]=useState<Feedback>();
  const [problem,setProblem]=useState<string>();
  const [confirm,setConfirm]=useState<Confirm>();
  const body=useRef<HTMLDivElement>(null);
  const byName=useMemo(()=>new Map(model.items.concat(model.extra??[]).filter(a=>a.roles).map(a=>[a.name,a])),[model]);
  const name=queue.names[index];
  const item=byName.get(name);
  const saved=item&&defaultReview(item);
  const value=draft??saved;
  const dirty=!!draft&&JSON.stringify(saved)!==JSON.stringify(draft);
  const conflict=feedback==='conflict'||feedback==='unavailable';
  const last=index===queue.names.length-1;
  function change(patch:Partial<SceneryReview>){
    if(!value||busy||conflict)return;
    setFeedback(undefined);
    setConfirm(undefined);
    setDraft({...value,...patch});
  }
  function move(target:Exclude<Confirm,'reset'>){
    if(target==='catalogue')return design.browseArtwork?.();
    if(target==='skip'){
      if(item&&!item.review)skipScenery(model,item);
      target=last?'close':index+1;
    }
    if(target==='close')return design.closeScenery();
    setIndex(target);
    setDraft(undefined);
    setConfirm(undefined);
    setFeedback(undefined);
    body.current?.scrollTo(0,0);
  }
  function request(target:Confirm){
    if(busy)return;
    if(target==='reset'||dirty)setConfirm(target);
    else move(target);
  }
  const backdrop=useModalDismiss(true,()=>{
    if(confirm!==undefined)setConfirm(undefined);
    else request('close');
  },!!busy);
  async function save(review:SceneryReview|null,next=false){
    if(busy||!item||conflict)return;
    setBusy('write');setConfirm(undefined);
    try{
      const response=await fetch('/api/editor/scenery-labels',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({name,size:item.size,mtime:item.mtime,revision:model.reviewRevision??0,review}),
        signal:AbortSignal.timeout(20000)});
      if(response.status===409){setFeedback('conflict');return;}
      if(!response.ok)throw Error((await response.json().catch(()=>undefined))?.error);
      const data:{revision:number;item:VisualItem;affected?:VisualItem[]}=await response.json();
      design.applySceneryReview(data.revision,data.item,data.affected);
      setDraft(undefined);
      if(next)move(last?'close':index+1);
      setFeedback(review?'saved':'reset');
    }catch(error){setProblem(sentenceOf(error));setFeedback('failed');}
    finally{setBusy(undefined);}
  }
  async function reload(){
    setBusy('reload');
    try{
      await design.reloadScenery();
      setDraft(undefined);
      setFeedback('reloaded');
    }catch{setFeedback('unavailable');}
    finally{setBusy(undefined);}
  }
  const canSave=item&&(!item.review||dirty)&&!busy&&!conflict&&(!queue.uncertain||preview===name);
  const human=item?.review;
  return <div {...backdrop} aria-label={t('Correct the description')}
    className="fixed inset-0 z-[90] flex items-center justify-center bg-black/75 p-2 text-xs text-zinc-200 backdrop-blur-xs sm:p-5">
    <div className="flex max-h-[95dvh] w-full max-w-[860px] flex-col overflow-hidden rounded-xl border border-zinc-700 bg-zinc-900 shadow-2xl">
      <div className="flex flex-wrap items-center gap-2 border-b border-zinc-700 px-4 py-3">
        <div className="min-w-0 flex-[1_1_9rem]">
          <h3 className="font-semibold text-sm text-white">{t(queue.uncertain?'Review pictures the AI is not sure about':'Correct the description')}</h3>
          <p className="break-all font-mono text-[11px] text-zinc-400" aria-live="polite">
            {name}{item&&' · '+item.width+'×'+item.height+' px'}
          </p>
        </div>
        {design.browseArtwork&&<button type="button" disabled={!!busy} className={button+' text-cyan-200'}
          onClick={()=>request('catalogue')}>{t('Look through all pictures')}</button>}
        {queue.names.length>1&&<div className="flex items-center gap-2">
          <button type="button" aria-label={t('Previous picture')} disabled={!!busy||!index}
            className={button+' p-1.5'} onClick={()=>request(index-1)}><ChevronLeft size={16}/></button>
          <span className="font-mono text-[11px]">{(index+1).toLocaleString(locale)} / {queue.names.length.toLocaleString(locale)}</span>
          <button type="button" aria-label={t('Next picture')} disabled={!!busy||last}
            className={button+' p-1.5'} onClick={()=>request(index+1)}><ChevronRight size={16}/></button>
        </div>}
        <button type="button" aria-label={t('Close')} className="ml-auto p-1.5 text-zinc-300 hover:text-white" disabled={!!busy} onClick={()=>request('close')}><X size={18}/></button>
      </div>
      <div ref={body} className="min-h-0 overflow-y-auto p-4">
        {item&&value?<fieldset disabled={!!busy||conflict} className="grid min-w-0 gap-4 md:grid-cols-[1fr_1.04fr] md:gap-6">
          <div className="min-w-0">
            <Picture key={name} item={item} onShown={setPreview}/>
          </div>
          <div className="min-w-0 space-y-3">
            <p className="break-all text-[11px] text-cyan-200">
              {human?t('My correction'):item.learnedFrom?t('Learned from {file}',{file:item.learnedFrom}):
                item.inspected?t('Reviewed before'):queue.uncertain?t('Description now'):t('AI suggestion')}
              {' · '}{sceneryLabel(item.label)}
            </p>
            <SceneryFields item={item} value={value} change={change} uncertain={queue.uncertain}/>
          </div>
        </fieldset>:<p role="alert" className="p-4 text-amber-300">{t('This file is no longer on the list.')}</p>}
      </div>
      <div className="space-y-2 border-t border-zinc-700 bg-zinc-950/50 px-4 py-3">
        {confirm!==undefined?<div role="alert" className="flex flex-wrap items-center gap-2">
          <span className="mr-auto text-amber-300">{t(confirm==='reset'?'Remove your correction for this file?':'Discard unsaved changes?')}</span>
          <button type="button" className={button} onClick={()=>setConfirm(undefined)}>{t('Keep editing')}</button>
          <button type="button" className={button+' text-amber-300'} onClick={()=>confirm==='reset'?void save(null):move(confirm)}>
            {t(confirm==='reset'?'Restore AI settings':'Discard changes')}</button>
        </div>:<>
          <div role="status" className="text-[11px] text-zinc-400">
            {busy?t(busy==='reload'?'Loading…':'Saving locally…'):
            conflict?<div className="flex items-center gap-2 text-amber-300">
              <span>{t(feedback==='conflict'?'The file or its corrections changed. Reload to review the latest version.':'Could not read the list of pictures again.')}</span>
              <button type="button" className="text-cyan-200 underline" onClick={()=>void reload()}>{t('Reload')}</button></div>:
            feedback==='failed'?<span className="text-amber-300">{problem??t('Could not save this correction. Try again.')}</span>:
            feedback?<span className="text-emerald-300">{t(feedback==='saved'?'Correction saved.':
              feedback==='reset'?'AI settings restored.':'The list was read again.')}</span>:
            queue.uncertain?t('A skipped picture does not come up in this tab until the next training of the pictures. Nothing is saved.'):
            t('The correction applies immediately. The next visual training can use it for similar graphics.')}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {queue.uncertain&&!human&&<button type="button" className={button} disabled={!!busy}
              onClick={()=>request('skip')}>{t('Skip the picture')}</button>}
            {human&&<button type="button" className="inline-flex items-center gap-1 text-zinc-300 hover:text-white" onClick={()=>request('reset')}
              disabled={!!busy||conflict}><RotateCcw size={13}/>{t('Restore AI settings')}</button>}
            <div className="ml-auto flex flex-wrap gap-2">
              {dirty&&<button type="button" className={button} disabled={!!busy}
                onClick={()=>{setDraft(undefined);if(!conflict)setFeedback(undefined);}}>{t('Undo changes')}</button>}
              {!last&&!queue.uncertain&&<button type="button" className={button} disabled={!canSave} onClick={()=>void save(value!,true)}>{t('Save and continue')}</button>}
              <button type="button" className={primary} disabled={!canSave} onClick={()=>void save(value!,!!queue.uncertain)}>
                <Check size={14}/>{t(queue.uncertain?(last?(dirty?'Save and finish':'Confirm and finish'):(dirty?'Save and continue':'Confirm and continue')):
                  dirty?'Save correction':'Confirm settings')}</button>
            </div>
          </div>
        </>}
      </div>
    </div>
  </div>;
}
