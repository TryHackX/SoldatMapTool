import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Ban, ChevronLeft, ChevronRight, Maximize, Minimize, Shuffle, SkipForward, Trash2, X } from 'lucide-react';
import type { PmsMapData } from '@shared/pmsParser';
import type { TrainingMap, TrainingPage } from '@shared/trainingLabels';
import { MapStage } from './MapStage';
import { t, tText } from '../i18n';
import { STAGE_OVERLAYS } from '../renderer/types';
import { fetchAndParseMap } from '../utils/mapCache';
import { wordOfKey } from '../utils/ownWords';
import { useModalDismiss } from '../utils/useModalDismiss';
import { AllObjectsButton, LayerChip, overlayCounts, OverlayLayerChips, SceneryMotionChip, toggledObjects } from './OverlayLayerChips';
import { LearnedLine, type LastRated } from './QualityBadge';
import { aiChoices, BarredCopy, button, CategoryButtons, ExcludedCopy, formatStars, name, rateMap, SourceRating, suggestedCategory, type Save } from './TrainingMapReview';

const quickConfirmStorage = 'sms.training.starConfirmsAi';
function savedQuickConfirm() {
  try { return localStorage.getItem(quickConfirmStorage) === '1'; } catch { return false; }
}

/** Shuffle and hide-rated controls. */
export interface PreviewOrder {
  seed?:string;hideRated:boolean;shuffle:()=>void;plain:()=>void;hide:(on:boolean)=>void;
}

export function TrainingPreview({map,page,save,locked,saving,frozen,close,navigate,notice,skip,aside,back,forward,visiting=false,last,open,reload,discard,undo,queue,jumpTo,inList,order,junk,keepCopy,onUndo,picture}:{
  /** locked: saving or reloading, so a step to a map the page does not know yet waits. frozen: an error or outside change, so everything waits. */
  map:TrainingMap;page:TrainingPage;save:Save;locked:boolean;saving:boolean;frozen:boolean;close:()=>void;navigate:(map:TrainingMap)=>void;notice:string;
  jumpTo:(position:number)=>void;inList?:boolean;reload?:()=>void;undo?:ReactNode;queue?:'mode'|'stars';order?:PreviewOrder;
  /** In a queue: puts the map at the end of it for this visit, or away until the next training. */
  aside?:()=>void;skip?:()=>void;
  /** To the map he had before, and onwards again. The window has both, so they never wait. */
  back?:()=>void;forward?:()=>void;
  /** The map was fetched back or opened from the line under the stars: it stands on no place of the list or queue. */
  visiting?:boolean;
  last?:LastRated;open:(map:TrainingMap)=>void;
  /** Excludes the map and moves it to the bin, and then calls `gone`. It may ask first or refuse. */
  junk:(map:TrainingMap,gone:()=>void)=>void;
  /** Leaves the copy of an excluded map in the training */
  keepCopy:(map:TrainingMap)=>void;
  /** Opened from the sheet of pictures: the place there and the picture after it. Space goes back to the sheet. */
  picture?:{place:string;following?:string};
  /** Takes the last edit back */
  onUndo:()=>void;
  /** Gives up edits that could not be sent because the page keeps failing, so the preview can close. */
  discard?:()=>void;
}) {
  const [full,setFull]=useState(false);
  const backdrop=useModalDismiss(true,()=>full?exitFull():close(),saving&&!full);
  const root=backdrop.ref;
  // The keys belong to the map, not to the first button: Enter would press that one
  useEffect(()=>root.current?.focus({preventScroll:true}),[root]);
  const [data,setData]=useState<PmsMapData>();
  const [failed,setFailed]=useState(false);
  const [terrain,setTerrain]=useState(false);
  // The layers of the main preview; they hold while this window stays open
  const [overlays,setOverlays]=useState(STAGE_OVERLAYS);
  const index=page.items.findIndex(m=>m.id===map.id);
  const key=map.id+'/'+map.crc32;
  const [loaded,setLoaded]=useState('');
  const previous=page.categories.find(c=>c.id===map.previous?.categoryId);
  const exclude=page.categories.find(c=>c.builtIn&&c.mode==='exclude');
  const excluded=page.categories.some(c=>c.id===map.categoryId&&c.mode==='exclude');
  const current=loaded===key?data:undefined;
  const counts=useMemo(()=>current&&overlayCounts(current),[current]);
  const [drawn,setDrawn]=useState<PmsMapData>();
  // Stars and categories stay usable while the previous edit saves (the window queues them in order)
  // and wait only until the map they are for is in the picture.
  const blocked=frozen||!current||drawn!==current||!!reload;
  const [quickConfirm,setQuickConfirm]=useState(savedQuickConfirm);
  const confirm=quickConfirm&&queue!=='mode'&&!page.categories.some(c=>c.id===map.categoryId)?suggestedCategory(map,page.categories):undefined;
  const choices=aiChoices(map,page.categories);
  const line=queue==='mode'?page.review:page.ratings;
  useEffect(()=>{
    let active=true;
    setFailed(false);
    fetchAndParseMap(map.id).then(result=>{
      if(!active)return;
      if(result.crc32!==map.crc32) { setFailed(true); return; }
      setLoaded(key);setData(result);
    }).catch(()=>{if(active)setFailed(true);});
    return ()=>{active=false;};
  },[key,map.id,map.crc32]);
  useEffect(()=>{
    const sync=()=>setFull(document.fullscreenElement===root.current);
    document.addEventListener('fullscreenchange',sync);
    return ()=>document.removeEventListener('fullscreenchange',sync);
  },[root]);
  function exitFull(){
    setFull(false);
    if(document.fullscreenElement===root.current&&document.fullscreenElement)
      void document.exitFullscreen().catch(()=>{});
  }
  function toggleFull(){
    if(full){exitFull();return;}
    setFull(true);
    // Keep an edge-to-edge view in embedded browsers that deny native fullscreen.
    if(!document.fullscreenElement&&document.fullscreenEnabled&&root.current?.requestFullscreen)
      void root.current.requestFullscreen().catch(()=>{});
  }
  // The server's walk (shuffled or without rated maps) replaces list positions while it is on.
  const walk=page.browse;
  const behind=!!walk&&walk.current?.id!==map.id;
  const position=walk?walk.position:page.offset+index,total=walk?walk.total:page.total;
  const hasPrevious=walk?!behind&&!!walk.previous:position>0,hasNext=walk?!behind&&!!walk.next:position+1<total;
  // The next map is read as soon as this one is in the picture
  const following=visiting?picture?.following:queue?line?.following:walk?hasNext&&walk.next?.id:page.items[index+1]?.id;
  useEffect(()=>{
    if(following&&!blocked)fetchAndParseMap(following).catch(()=>{ /* It is read again, with a message, when its turn comes. */ });
  },[following,blocked]);
  const allRated=!!order?.hideRated&&!!walk&&!behind&&walk.total<=1&&map.rating>0;
  // Steps the page cannot answer yet wait for the map they were made on. When another map comes by itself first, as after
  // a star in a queue, they are dropped: they would pass it unseen.
  const ahead=useRef<{id:string;steps:number;skip?:boolean} | undefined>(undefined);
  const leaving=()=>ahead.current?.id===map.id;
  const waitingSteps=()=>leaving()?ahead.current!.steps:0;
  function go(steps:number,skipping=false) {
    // Until the next map is there
    const wait=()=>{ahead.current={id:map.id,steps:0};};
    if(queue){
      wait();(skipping?skip:aside)?.();
    }else if(walk){
      const target=steps<0?hasPrevious&&walk.previous:hasNext&&walk.next;
      if(!target)return;
      navigate(target);
      const rest=steps-Math.sign(steps);
      ahead.current=rest?{id:target.id,steps:rest}:undefined;
    }else{
      const to=Math.max(0,Math.min(total-1,position+steps)),target=page.items[index+to-position];
      if(target)navigate(target);
      else{wait();jumpTo(to);}
    }
  }
  function move(delta:number) {
    if(frozen)return;
    if(visiting||queue&&delta<0){(delta<0?back:forward)?.();return;}
    const known=!queue&&(walk?!behind:!!page.items[index+delta]);
    if(locked&&(waitingSteps()||!known))ahead.current={id:map.id,steps:waitingSteps()+delta};
    else go(delta);
  }
  function skipMap() {
    if(frozen||!skip)return;
    if(locked)ahead.current={id:map.id,steps:1,skip:true};
    else go(1,true);
  }
  useEffect(()=>{
    if(locked&&!frozen)return;
    const steps=frozen?0:waitingSteps(),skipping=ahead.current?.skip;
    ahead.current=undefined;
    if(steps)go(steps,skipping);
  });
  const assign=(categoryId:number)=>save({kind:'assign',target:[map],categoryId});
  function excludeMap(){
    if(!blocked&&exclude&&!excluded)assign(exclude.id);
  }
  function junkMap(){
    if(blocked||leaving())return;
    // The next map at once when the page knows it. Otherwise it comes with the page that no longer has this one.
    const next=queue?undefined:walk?hasNext&&walk.next:page.items[index+1];
    junk(map,()=>{
      if(visiting)return;
      if(next)navigate(next);
      else ahead.current={id:map.id,steps:0};
    });
  }
  const fullTitle=t(full?'Leave full screen':'Full screen');
  return <div {...backdrop} aria-label={t('Map preview in the ratings window')}
    className={'fixed inset-0 z-[90] flex items-center justify-center bg-black/85 '+(full?'':'p-2 sm:p-5')}
    onClick={e=>{
      backdrop.onClick(e);
      // After a click with the mouse the keys of this window go on working, Enter as well
      if(e.detail>0&&e.target instanceof Element&&e.target.closest('button'))root.current?.focus({preventScroll:true});
    }}
    onKeyDown={e=>{
      const word=wordOfKey(e.nativeEvent);
      if(e.defaultPrevented||e.nativeEvent.isComposing||e.altKey||e.ctrlKey||e.metaKey||(e.shiftKey&&!word&&e.key!=='Enter')||
        (e.target instanceof Element&&e.target.closest('select,textarea,input:not([type="checkbox"]),[contenteditable="true"]')))return;
      const k=e.key.toLowerCase();
      if(e.repeat)return;
      if(k==='f'){e.preventDefault();toggleFull();return;}
      if(k==='backspace'){e.preventDefault();onUndo();return;}
      if(k===' '&&picture&&e.target===e.currentTarget){e.preventDefault();close();return;}
      // After a waiting step they are meant for a map that is not on the screen yet
      if(!blocked&&!leaving()){
        if(word==='exclude'){e.preventDefault();excludeMap();return;}
        if(k==='delete'){e.preventDefault();junkMap();return;}
        // On a button Enter presses the button
        if(k==='enter'&&e.target===e.currentTarget){
          const choice=choices.find(({shift})=>shift===e.shiftKey);
          if(choice){e.preventDefault();assign(choice.category.id);}
          return;
        }
        if(word){
          e.preventDefault();
          rateMap(map,word.rating,save,confirm);
          return;
        }
      }
      if(k==='s'&&skip){e.preventDefault();skipMap();return;}
      if(k==='arrowright'||k==='arrowleft'){
        e.preventDefault();
        move(k==='arrowright'?1:-1);
      }
    }}>
    <div className={'flex min-w-0 flex-col gap-2 overflow-auto overscroll-contain bg-zinc-900 p-2 text-xs text-zinc-200 shadow-2xl sm:gap-3 sm:p-3 '+
      (full?'h-[100dvh] w-full':'h-[min(94dvh,1080px)] w-full max-w-[1440px] rounded-xl border border-zinc-700')}>
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 sm:gap-2">
        <div className="min-w-0 flex-1 basis-36">
          <h3 aria-live="polite" className="truncate text-base font-semibold text-white" title={map.baseName}>{map.baseName}</h3>
          <p className="truncate text-zinc-400">{tText(map.sourceLabel)} · {tText(map.modeGroupName)}
            {current && ' · '+Math.round(current.polyBounds.width)+' × '+Math.round(current.polyBounds.height)+' u'}</p>
        </div>
        {visiting||queue ? <>
          <button type="button" className={button} aria-label={t('Back to the map before')} title={t('Back to the map before')+' (←)'} disabled={frozen||!back}
            onClick={()=>move(-1)}><ChevronLeft size={17}/></button>
          {picture&&<span className="tabular-nums">{picture.place}</span>}
          {!visiting&&<span className="text-zinc-400 tabular-nums">{t('Remaining · {n}',{n:line?.available??0})}</span>}
          <button type="button" className={button} aria-label={t(visiting?'Next map':'Put this map at the end')} disabled={frozen}
            title={visiting?t('Next map')+' (→)':t('Put this map at the end of the queue. Nothing is saved.')+' (→)'} onClick={()=>move(1)}><ChevronRight size={17}/></button>
          {skip&&<button type="button" className={button} disabled={frozen} onClick={skipMap} aria-keyshortcuts="S"
            title={t(inList?'Skip this map in the current list':'Skip until the next training of the maps. Nothing is saved.')}>
            <SkipForward size={15}/>{t('Skip map')} <kbd className="hidden text-zinc-400 sm:inline">S</kbd>
          </button>}
        </> : <>
          <button type="button" className={button} aria-label={t('Previous map in list')} disabled={frozen||!behind&&!hasPrevious}
            onClick={()=>move(-1)}><ChevronLeft size={17}/></button>
          <span className="tabular-nums">{behind?'…':position+1} / {total}</span>
          <button type="button" className={button} aria-label={t('Next map in list')} disabled={frozen||!behind&&!hasNext}
            onClick={()=>move(1)}><ChevronRight size={17}/></button>
          {order&&<div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <button type="button" className={button+(order.seed?' border-cyan-400/50 text-cyan-200':'')} disabled={saving}
              title={t('Step through these maps in a new random order. The list behind keeps its order.')} onClick={order.shuffle}>
              <Shuffle size={15}/><span className="hidden sm:inline">{t('Shuffle list')}</span>
            </button>
            {order.seed&&<button type="button" className="text-zinc-300 underline hover:text-white disabled:opacity-40" disabled={saving}
              onClick={order.plain}>{t('Normal order')}</button>}
            <label className="flex items-center gap-1.5 text-zinc-100" title={t('Skip maps that already have your stars. A map you rate here stays until you move on.')}>
              <input type="checkbox" className="accent-cyan-400" checked={order.hideRated} disabled={saving}
                onChange={e=>order.hide(e.target.checked)}/>{t('Hide already rated')}</label>
            {allRated&&<span role="status" className="text-emerald-300">{t('No unrated maps left in this list.')}</span>}
          </div>}
        </>}
        <button type="button" className={button} aria-label={fullTitle} aria-keyshortcuts="F" title={fullTitle+' (F)'} onClick={toggleFull}>
          {full?<Minimize size={16}/>:<Maximize size={16}/>}<span className="hidden sm:inline">{fullTitle}</span><kbd className="hidden text-zinc-400 sm:inline">F</kbd>
        </button>
        <button type="button" className={button} disabled={saving} aria-label={t('Close preview')} onClick={close}><X size={17}/>{!full&&<span className="hidden sm:inline">Esc</span>}</button>
      </div>
      {/* The map before stays in the picture until the next one is there */}
      <div className="relative min-h-40 flex-1">
        {data&&!failed ? <MapStage map={data} frame={data.polyBounds.width>0&&data.polyBounds.height>0?data.polyBounds:undefined}
            geometryOnly={terrain} overlays={overlays} onShown={setDrawn}/> :
          <div className="grid h-full min-h-40 place-items-center rounded-lg bg-zinc-950 text-zinc-300" role="status">{failed?t('No preview'):t('Loading…')}</div>}
        {data&&!failed&&<span className={'pointer-events-none absolute left-2 top-2 rounded bg-zinc-950/85 px-2 py-1 text-zinc-200 transition-opacity '+(current?'opacity-0':'opacity-100 delay-500')}
          aria-hidden={!!current}>{t('Loading…')}</span>}
      </div>
      {/* The same buttons, icons and drawing as the main preview, after this window's own switch to bare terrain */}
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 text-[11px] text-zinc-400">
        <LayerChip active={terrain} onClick={()=>setTerrain(on=>!on)} label={t('Terrain only')}/>
        <OverlayLayerChips layers={overlays} counts={counts} onToggle={layer=>setOverlays(now=>({...now,[layer]:!now[layer]}))}/>
        <SceneryMotionChip count={counts?.gifs}/>
        <AllObjectsButton onClick={()=>setOverlays(toggledObjects)}/>
        <span className="hidden md:inline">{t(queue==='mode'?'Rate first if you like. Choosing a mode opens the next map.':queue==='stars'?'Choose 1–5 stars to save and continue.':'Use ← → to switch maps. Scroll to zoom at the cursor and drag to move the view.')}</span>
        <span role="status" className="ml-auto break-all text-cyan-200">{notice}</span>
        {undo}
        {discard&&<button type="button" className={button} onClick={discard}>{t('Discard unsent changes')}</button>}
        {reload&&<button type="button" className={button} onClick={reload}>{t('Reload')}</button>}
      </div>
      <fieldset disabled={blocked} className="flex min-w-0 shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-t border-zinc-700 pt-2 transition-opacity disabled:opacity-50 disabled:delay-500">
        {map.previous && <div className="basis-full text-amber-200">{t('This file changed. Look at the map before you use its earlier rating and category again.')}
          <button type="button" className={button+' ml-2'} onClick={()=>save({kind:'assign',target:[map],...map.previous})}>
            {t('Use it again')} · {previous&&name(previous)} {map.previous.rating?formatStars(map.previous.rating):null}
          </button>
        </div>}
        <BarredCopy map={map} save={save}/>
        <ExcludedCopy map={map} categories={page.categories} save={save} keep={keepCopy}/>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-medium text-zinc-200">{t('Map rating')} <kbd className="text-[11px] text-zinc-400" title={t('Shift with a digit takes off half a star')}>1–5 · ⇧ −½</kbd></span>
          <SourceRating key={key} map={map} save={save} large confirm={confirm}/>
          {queue!=='mode'&&<label className="flex items-center gap-1.5 text-zinc-300" title={t('One click saves the rating and the mode the AI suggests, for maps without your own category')}>
            <input type="checkbox" className="accent-cyan-400" checked={quickConfirm} onChange={e=>{
              setQuickConfirm(e.target.checked);
              try { localStorage.setItem(quickConfirmStorage,e.target.checked?'1':'0'); } catch { /* Storage is optional. */ }
            }}/>{t('A star also confirms the AI mode')}</label>}
          {confirm&&<span className="text-cyan-200">{t('Also saves {mode}',{mode:name(confirm)})}</span>}
        </div>
        <span className="ml-auto flex flex-wrap items-center gap-1.5">
          {exclude&&!excluded&&<button type="button" className={button+' border-rose-400/25 text-rose-200 hover:bg-rose-400/10'}
            aria-keyshortcuts="X" onClick={excludeMap}><Ban size={15}/>{t('Exclude from training')} <kbd className="rounded border border-rose-400/30 px-1">X</kbd></button>}
          <button type="button" className={button+' border-rose-400/25 text-rose-200 hover:bg-rose-400/10'} aria-keyshortcuts="Delete" onClick={junkMap}
            title={t('Excludes the map from training and moves it to the bin, both in one step. Undo brings both back.')}><Trash2 size={15}/>{t('Junk')} <kbd className="rounded border border-rose-400/30 px-1">Del</kbd></button>
        </span>
        <CategoryButtons key={key+'/'+(map.categoryId??0)} map={map} categories={page.categories} assign={assign}/>
      </fieldset>
      <LearnedLine last={last} shown={map.id} moved={page.moved} open={open}/>
    </div>
  </div>;
}
