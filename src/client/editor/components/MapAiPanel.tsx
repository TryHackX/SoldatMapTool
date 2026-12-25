import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, Dices, Loader2, Sparkles } from 'lucide-react';
import { defaultMapAiFileName, MAP_AI_MODE_NAMES, type MapAiDetail, type MapAiMode, type MapAiProgress, type MapAiStatus } from '@shared/mapgen/api';
import type { MapCompactEntry } from '@shared/apiTypes';
import type { PmsMapData } from '@shared/pmsParser';
import { locale, t, tp, tText } from '../../i18n';
import {
  assembleMapAiDrawing, buildMapAiRequest, decodeMapAiPms, defaultMapAiMode, fetchMapAiDrawings, fetchMapAiProgress, fetchMapAiStatus,
  MAP_AI_CUSTOM_RANGE, MAP_AI_MAX_SEED, MAP_AI_TASTE_MIN, mapAiBasis, mapAiCustomSizeProblem, mapAiModeChoices, newMapAiRequestId,
  randomMapAiSeed, requestMapAi, sendMapAiPicture, type MapAiBasis, type MapAiChosen, type MapAiControls, type MapAiSizeChoice,
} from '../mapAiClient';
import { chosenMap, joinDrawings, mapAiSession, type Drawn } from '../mapAiSession';
import { detailChoices, DrawingCard, EarlierDrawings, pictureOf } from './MapAiDrawings';
import { MapAiSourcePicker, useSourceFacts } from './MapAiSourcePicker';

/** What the dialog needs from the panel: the map to create, what its default file name is made of, and the drawing it comes from. */
export interface MapAiChoice { mode:MapAiMode; seed:number; map:PmsMapData|null; busy:boolean; drawing?:string }

const SELECT='w-full rounded-md border border-zinc-700 bg-zinc-950 px-2 py-1.5 text-zinc-100 focus:border-emerald-500 focus:outline-none disabled:opacity-50';
const NUMBER='w-full rounded-md border border-zinc-700 bg-zinc-950 px-2 py-1 font-mono text-zinc-100 focus:border-emerald-500 focus:outline-none disabled:opacity-50';

const LAYOUT_DETAILS=['loose','normal','close'] as const;
/** How much of a drawing "Only small changes" lets go, in percent. */
const SMALL_CHANGES=30;

function Field({label,children,hint}:{label:string;children:ReactNode;hint?:ReactNode}) {
  return <label className="block space-y-1">
    <span className="font-semibold text-zinc-300">{label}</span>
    {children}
    {hint&&<span className="block text-[11px] leading-snug text-zinc-500">{hint}</span>}
  </label>;
}

export function mapAiStatusText(status:MapAiStatus|null,failed:boolean):string {
  if(failed)return t('Could not reach the Map AI. Check that the local server is running.');
  if(!status)return t('Checking the Map AI…');
  if(status.state==='no-model')return t('The Map AI has not been trained yet. Train it under Settings → AI training.');
  if(status.state==='training')return t('A training run is using the graphics card. The Map AI can draw again when it has finished.');
  if(status.state==='python'&&status.noPython)return t('Python with PyTorch and NumPy is not on this computer, and the Map AI needs them. Settings → Problems says what is there.');
  if(status.state==='python')return t('The generator process did not start. Check that Python and PyTorch are installed, then try again.');
  return '';
}


export function MapAiPanel({referenceMap,onChoice,onTrained}:{referenceMap?:MapCompactEntry|null;onChoice:(choice:MapAiChoice)=>void;
  /** Whether a model is installed, once the server has said it. */
  onTrained:(trained:boolean)=>void}) {
  const [status,setStatus]=useState<MapAiStatus|null>(null);
  const [statusFailed,setStatusFailed]=useState(false);
  const [checking,setChecking]=useState(true);
  const [attempt,setAttempt]=useState(0);
  useEffect(()=>{
    const request=new AbortController();
    setChecking(true);
    fetchMapAiStatus(AbortSignal.any([request.signal,AbortSignal.timeout(30000)]))
      .then(next=>{if(!request.signal.aborted){setStatus(next);setStatusFailed(false);onTrained(next.state!=='no-model');}})
      .catch(()=>{if(!request.signal.aborted)setStatusFailed(true);})
      .finally(()=>{if(!request.signal.aborted)setChecking(false);});
    return ()=>request.abort();
  },[attempt,onTrained]);

  const [controls,setControls]=useState(mapAiSession.controls);
  const set=(patch:Partial<MapAiControls>)=>setControls(c=>({...c,...patch}));
  const [keepSeed,setKeepSeed]=useState(mapAiSession.keepSeed);
  const choices=useMemo(()=>mapAiModeChoices(status?.model),[status]);
  useEffect(()=>{
    const fallback=defaultMapAiMode(choices);
    if(fallback&&!choices.some(c=>c.mode===controls.mode))set({mode:fallback});
  },[choices,controls.mode]);
  const current=choices.find(c=>c.mode===controls.mode);
  const likedOk=(current?.liked??0)>=MAP_AI_TASTE_MIN;
  const basis=mapAiBasis(controls);
  const source=controls.source??(referenceMap?chosenMap(referenceMap):undefined);
  const near=basis==='map'&&controls.use==='near';
  const facts=useSourceFacts(basis==='map'?source?.mapId:undefined,near);
  // A map that was picked brings its mode. One that is only selected in the library changes nothing.
  const follow=(next:MapAiChosen)=>set({source:next,...(choices.some(c=>c.mode===next.mode)?{mode:next.mode}:{})});
  useEffect(()=>{
    const picked=controls.source;
    if(facts&&choices.length&&picked?.mapId===facts.mapId&&!picked.mode)follow({...picked,mode:facts.mode});
  },[facts,choices,controls.source]);

  const [running,setRunning]=useState(false);
  const [progress,setProgress]=useState<MapAiProgress|null>(null);
  const [elapsed,setElapsed]=useState(0);
  const [error,setError]=useState('');
  const [drawings,setDrawings]=useState(mapAiSession.drawings);
  const [selected,setSelected]=useState(mapAiSession.selected);
  const [pictures,setPictures]=useState(mapAiSession.pictures);
  useEffect(()=>{Object.assign(mapAiSession,{controls,keepSeed,drawings,selected,pictures});},[controls,keepSeed,drawings,selected,pictures]);
  const active=useRef<AbortController|null>(null);
  const open=useRef<AbortController|null>(null);
  /** The drawings the server has. Without an answer the window goes on with its own. */
  const readKept=()=>fetchMapAiDrawings(open.current!.signal).then(kept=>setDrawings(mine=>joinDrawings(mine,kept))).catch(()=>undefined);
  useEffect(()=>{
    open.current=new AbortController();
    void readKept();
    return ()=>{open.current?.abort();active.current?.abort();active.current=null;};
  },[]);

  // The maps drawn together with the selected one are large, all others wait as small pictures.
  const batch=drawings.find(d=>d.id===selected)?.request.requestId;
  const parsed=useRef(new Map<string,{pms:string;map:PmsMapData}>());
  const shown=useMemo(()=>{
    const known=parsed.current,now:typeof known=new Map();
    const list=drawings.filter(d=>d.request.requestId===batch).map(d=>{
      const held=known.get(d.id),map=!d.pms?undefined:held?.pms===d.pms?held.map:decodeMapAiPms(d.pms);
      if(map)now.set(d.id,{pms:d.pms!,map});
      return {...d,map};
    });
    parsed.current=now;
    return list;
  },[drawings,batch]);
  const earlier=(running?drawings:drawings.filter(d=>d.request.requestId!==batch)).toReversed();

  const [making,setMaking]=useState<ReadonlySet<string>>(new Set());
  const tried=useRef(new Set<string>());
  /** Makes the map of a kept drawing again, with another number of polygons when `detail` says one. */
  async function make(id:string,detail?:MapAiDetail) {
    setMaking(ids=>new Set(ids).add(id));
    setError('');
    try {
      const {pmsBase64,report,detail:level}=await assembleMapAiDrawing(id,detail);
      decodeMapAiPms(pmsBase64);
      tried.current.delete(id);
      setDrawings(list=>list.map(d=>d.id===id?{...d,pms:pmsBase64,report,detail:level}:d));
    } catch(failure) {
      setError(failure instanceof TypeError?t('Could not reach the Map AI. Check that the local server is running.'):(failure as Error).message);
      void readKept();
    } finally { setMaking(ids=>{const left=new Set(ids);left.delete(id);return left;}); }
  }
  // A drawing of an earlier day comes without its map. One that cannot be made is not asked for again until it is picked.
  useEffect(()=>{
    for(const d of shown)if(!d.pms&&!tried.current.has(d.id)){tried.current.add(d.id);void make(d.id);}
  },[shown]);
  const pick=(d:Drawn)=>{if(!making.has(d.id))tried.current.delete(d.id);setSelected(d.id);};
  const sent=useRef(new Map<string,string>());
  const takePicture=(d:Drawn,url:string,finished:boolean)=>{
    setPictures(all=>({...all,[d.id]:url}));
    if(!finished||!d.kept||sent.current.get(d.id)===d.detail)return;
    sent.current.set(d.id,d.detail);
    sendMapAiPicture(d.id,url);
  };

  const chosen=shown.find(d=>d.id===selected);
  const busy=running||making.has(selected??'');
  useEffect(()=>{
    onChoice({mode:chosen?.request.mode??controls.mode,seed:chosen?.seed??controls.seed,map:chosen?.map??null,busy,drawing:chosen?.kept?chosen.id:undefined});
  },[chosen,controls.mode,controls.seed,busy,onChoice]);
  // Each side must be in range on its own, and both sides may still be too much together.
  const sizeProblem=mapAiCustomSizeProblem(controls,basis);
  const tooLarge=sizeProblem==='total';
  const idle=!running&&status?.state!=='no-model'&&status?.state!=='training';
  const blocked=!current||!idle||!!sizeProblem||basis==='map'&&(!source||!!facts?.problem);
  /** `more`: like this drawing, with the settings it was drawn by. */
  function generate(more?:{drawing:Drawn;use:'plan'|'near'}) {
    if(!more){if(!blocked&&current)void draw(controls,current.liked,source);return;}
    const {drawing:d,use}=more,{mode,scenery='auto',guidance=3,taste}=d.request;
    const next:MapAiControls={...controls,mode,scenery,guidance,liked:taste!=='any',detail:d.detail,seed:randomMapAiSeed(),
      basis:'map',use,style:use==='plan',...(use==='near'?{strength:SMALL_CHANGES}:{}),source:{drawing:d.id,name:defaultMapAiFileName(mode,d.seed),mode}};
    setControls(next);
    void draw(next,choices.find(c=>c.mode===mode)?.liked??0,next.source);
  }
  async function draw(controls:MapAiControls,likedMaps:number,source?:MapAiChosen) {
    const requestId=newMapAiRequestId();
    const request=buildMapAiRequest(controls,{requestId,likedMaps,source});
    const run=new AbortController();
    active.current?.abort();
    active.current=run;
    setRunning(true);setError('');setProgress(null);setElapsed(0);
    const started=performance.now();
    const timer=window.setInterval(()=>{
      setElapsed(Math.round((performance.now()-started)/1000));
      fetchMapAiProgress(requestId,run.signal).then(next=>{if(next&&!run.signal.aborted)setProgress(next);}).catch(()=>undefined);
    },700);
    try {
      const result=await requestMapAi(request,run.signal);
      if(run.signal.aborted)return;
      const drawn:Drawn[]=[],at=new Date().toISOString();
      let unreadable=0;
      for(const [i,{id,pmsBase64,...item}] of result.maps.entries()){
        try {
          decodeMapAiPms(pmsBase64);
          drawn.push({...item,id:id??requestId+'-'+i,at,request,detail:request.detail??'normal',seconds:result.seconds,device:result.device,
            kept:!!id,pms:pmsBase64});
        } catch { unreadable++; }
      }
      if(drawn.length){setDrawings(list=>[...list,...drawn]);setSelected(drawn[0].id);void readKept();}
      if(unreadable)setError(tp(unreadable,'{n} map from the Map AI could not be read.','{n} maps from the Map AI could not be read.'));
      else if(!drawn.length)setError(t('The Map AI returned no map.'));
      // The next press draws new maps unless the seed is kept to try other settings on the same layout.
      if(!keepSeed)setControls(c=>c.seed===request.seed?{...c,seed:randomMapAiSeed()}:c);
    } catch(failure) {
      if(run.signal.aborted)return;
      setError(failure instanceof TypeError?t('Could not reach the Map AI. Check that the local server is running.'):
        (failure as Error).message||t('The Map AI could not draw this map.'));
      setAttempt(n=>n+1);
    } finally {
      window.clearInterval(timer);
      if(active.current===run){active.current=null;setRunning(false);setProgress(null);}
    }
  }

  const note=checking&&!status&&!statusFailed?t('Checking the Map AI…'):mapAiStatusText(status,statusFailed);
  const sizeOptions:[MapAiSizeChoice,string][]=[['auto',t('Auto · like maps of this mode')],['small',t('Small map')],
    ['medium',t('Medium map')],['large',t('Large map')],['custom',t('Custom size')]];
  const [low,high]=MAP_AI_CUSTOM_RANGE;
  const share=progress&&progress.total>0?Math.min(1,progress.done/progress.total):0;
  const layoutStep=LAYOUT_DETAILS.indexOf(controls.layout);
  const closeness=near?t('{n}% may change',{n:controls.strength}):[t('loosely'),t('moderately'),t('closely')][layoutStep];
  return <div className="grid gap-4 text-zinc-300 lg:grid-cols-[300px_minmax(0,1fr)]"
    // Enter in a control must not create the map that happens to be selected.
    onKeyDown={e=>{if(e.key==='Enter'&&e.target instanceof HTMLInputElement)e.preventDefault();}}>
    <div className="flex min-w-0 flex-col gap-3 lg:sticky lg:top-0 lg:max-h-[calc(95vh-310px)] lg:self-start">
    <div className="min-h-0 space-y-3 lg:overflow-y-auto lg:pr-2">
      {note&&<section className={'space-y-2 rounded-lg border p-3 leading-relaxed '+(statusFailed||status&&status.state!=='ready'?
        'border-amber-500/35 bg-amber-500/10 text-amber-100':'border-zinc-700 bg-zinc-950/40')}>
        <p role="status">{note}</p>
        {!checking&&(statusFailed||status?.state!=='ready')&&<div className="flex flex-wrap items-center gap-3">
          {status?.state==='no-model'&&<a href="/admin" target="_blank" rel="noopener noreferrer" className="text-cyan-300 underline">{t('Open the AI training')} ↗</a>}
          <button type="button" className="rounded border border-zinc-600 px-2 py-1 hover:bg-zinc-800" onClick={()=>setAttempt(n=>n+1)}>{t('Retry')}</button>
        </div>}
        {status?.state==='no-model'&&<p>{t('A training needs Python with PyTorch, a strong graphics card, a large library of your own maps and about ten and a half hours.')}</p>}
        {status?.state==='no-model'&&status.noPython&&<p className="text-amber-200">{t('Python with PyTorch and NumPy is not on this computer yet.')}</p>}
        {!checking&&status?.state!=='ready'&&<p className="text-[11px] text-zinc-400">{t('A blank map can still be created in the Blank map tab.')}</p>}
      </section>}
      {status&&status.state!=='no-model'&&!choices.length&&<p role="status" className="text-amber-200">
        {t('The installed model has too few training maps for any game mode.')}</p>}
      {current&&<fieldset disabled={running} className="min-w-0 space-y-3">
        <Field label={t('Game mode')} hint={<>
          {t('Learned from {n} maps of this mode, {k} of them rated four stars or more.',{n:current.maps.toLocaleString(locale),k:current.liked.toLocaleString(locale)})}
          {' '}{t('The library holds a few more: some are set aside to check the training.')}
          {current.few&&<span className="mt-0.5 block text-amber-200">{t('Few examples of this mode, so the maps come out rougher.')}</span>}
        </>}>
          <select className={SELECT} value={controls.mode} onChange={e=>set({mode:e.target.value as MapAiMode})}>
            {choices.map(c=><option key={c.mode} value={c.mode}>
              {tText(MAP_AI_MODE_NAMES[c.mode])}
              {c.few?' · '+t('few examples'):''}
            </option>)}
          </select>
        </Field>
        <Field label={t('Size')}>
          <select className={SELECT} value={controls.size} disabled={basis==='map'} onChange={e=>set({size:e.target.value as MapAiSizeChoice})}>
            {sizeOptions.map(([id,label])=><option key={id} value={id}>{label}</option>)}
          </select>
        </Field>
        {controls.size==='custom'&&basis!=='map'&&<div className="grid grid-cols-2 gap-2">
          <Field label={t('Width')}>
            <input type="number" className={NUMBER} min={low} max={high} step={16} value={controls.width}
              onChange={e=>{if(Number.isFinite(e.target.valueAsNumber))set({width:e.target.valueAsNumber});}}/>
          </Field>
          <Field label={t('Height')}>
            <input type="number" className={NUMBER} min={low} max={high} step={16} value={controls.height}
              onChange={e=>{if(Number.isFinite(e.target.valueAsNumber))set({height:e.target.valueAsNumber});}}/>
          </Field>
          <p className={'col-span-2 text-[11px] '+(sizeProblem==='range'?'text-amber-200':'text-zinc-500')} role={sizeProblem==='range'?'alert':undefined}>
            {t('Playable area in world units, {low}–{high}.',{low,high})}
            {sizeProblem==='range'&&' '+t('Change the size to a value in this range before generating.')}</p>
          {tooLarge&&<p role="alert" className="col-span-2 text-[11px] text-amber-200">{t('This size is too large in total. The wider a map is, the lower it has to be: 16,000 units wide allows about 3,900 high, and 8,000 allows 8,000.')}</p>}
        </div>}
        <Field label={t('Base the layout on')} hint={<>
          {basis==='map'?controls.use==='plan'?t('Its broad layout, its size and the places of its starts and flags stay. Every shape is drawn anew.'):
            t('The map stays recognisable, and some of it is drawn anew.'):basis==='free'?t('Drawn from nothing: the look of the mode, but seldom a plan that makes sense.'):
            t('The broad layout and the symmetry come from one of your maps of this mode rated four stars or more. Every shape is drawn anew.')}
          {controls.size==='custom'&&basis==='free'&&' '+t('A size of your own cannot follow a rated map.')}
        </>}>
          <select className={SELECT} value={basis} onChange={e=>set({basis:e.target.value as MapAiBasis})}>
            <option value="rated" disabled={controls.size==='custom'}>{t('A map you rated highly')}</option>
            <option value="map">{t('A map of your choice')}</option>
            <option value="free">{t('Nothing')}</option>
          </select>
        </Field>
        {basis==='map'&&<>
          <MapAiSourcePicker mode={controls.mode} near={near} source={source} problem={facts?.problem} onChoose={follow}
            picture={drawings.filter(d=>d.id===source?.drawing).map(d=>pictureOf(d,pictures))[0]}/>
          <div className="space-y-1">
            <span className="font-semibold text-zinc-300">{t('What to take from it')}</span>
            <div className="flex gap-1" role="group" aria-label={t('What to take from it')}>
              {([['plan',t('Only its plan')],['near',t('The whole map, changed a little')]] as const).map(([use,name])=>
                <button key={use} type="button" aria-pressed={controls.use===use} onClick={()=>set({use})}
                  className={'flex-1 rounded-md px-2 py-1 '+(controls.use===use?'bg-cyan-500/15 font-semibold text-cyan-200 ring-1 ring-cyan-500/40':'text-zinc-300 hover:bg-zinc-800')}>{name}</button>)}
            </div>
          </div>
        </>}
        {basis!=='free'&&<label className="block space-y-1">
          <span className="flex justify-between"><span className="font-semibold">{t('How closely to follow it')}</span><span>{closeness}</span></span>
          {/* Further right is closer for both, although a map to stay close to is sent with how much may change. */}
          {near?
            <input type="range" min={5} max={90} step={5} value={100-controls.strength} aria-valuetext={closeness} className="w-full accent-cyan-400"
              onChange={e=>set({strength:100-Number(e.target.value)})}/>:
            <input type="range" min={0} max={2} step={1} value={layoutStep} aria-valuetext={closeness} className="w-full accent-cyan-400"
              onChange={e=>set({layout:LAYOUT_DETAILS[Number(e.target.value)]})}/>}
        </label>}
        {basis==='map'&&!near&&<label className="flex items-start gap-2">
          <input type="checkbox" className="mt-0.5 accent-emerald-500" checked={controls.style} onChange={e=>set({style:e.target.checked})}/>
          <span>{t('Take its style and colours too')}</span>
        </label>}
        <details className="rounded-lg border border-zinc-700 bg-zinc-950/40 px-2.5 py-1.5">
          <summary className="cursor-pointer select-none font-semibold text-zinc-300">{t('Advanced')}</summary>
          <div className="space-y-2.5 pb-1 pt-2">
            {basis==='free'&&<Field label={t('Symmetry')}>
              <select className={SELECT} value={controls.symmetric} onChange={e=>set({symmetric:e.target.value as MapAiControls['symmetric']})}>
                <option value="auto">{t('Auto · like maps of this mode')}</option>
                <option value="yes">{t('Symmetric')}</option>
                <option value="no">{t('Not symmetric')}</option>
              </select>
            </Field>}
            <div className="grid grid-cols-2 gap-2">
              <Field label={t('Scenery')}>
                <select className={SELECT} value={controls.scenery} onChange={e=>set({scenery:e.target.value as MapAiControls['scenery']})}>
                  <option value="auto">{t('Auto · like maps of this mode')}</option>
                  <option value="none">{t('No scenery')}</option>
                  <option value="light">{t('Light scenery')}</option>
                  <option value="medium">{t('Medium scenery')}</option>
                  <option value="rich">{t('Lots of scenery')}</option>
                </select>
              </Field>
              <Field label={t('Polygon detail')}>
                <select className={SELECT} value={controls.detail} onChange={e=>set({detail:e.target.value as MapAiControls['detail']})}>
                  {detailChoices().map(([detail,name])=><option key={detail} value={detail}>{name}</option>)}
                </select>
              </Field>
            </div>
            <label className={'flex items-start gap-2 '+(likedOk?'':'text-zinc-500')}>
              <input type="checkbox" className="mt-0.5 accent-emerald-500" disabled={!likedOk} checked={likedOk&&controls.liked}
                onChange={e=>set({liked:e.target.checked})}/>
              <span>{t('In the style of my highest-rated maps')}
                {!likedOk&&<span className="block text-[11px]">{t('Needs at least {n} maps of this mode rated four stars or more. There are {k} now.',
                  {n:MAP_AI_TASTE_MIN,k:current.liked})}</span>}</span>
            </label>
            <label className="block space-y-1">
              <span className="flex justify-between"><span>{t('How strictly to follow the mode')}</span>
                <span className="font-mono">{controls.guidance.toLocaleString(locale,{minimumFractionDigits:1})}</span></span>
              <input type="range" min={1} max={6} step={0.5} value={controls.guidance} className="w-full accent-cyan-400"
                onChange={e=>set({guidance:Number(e.target.value)})}/>
              <span className="block text-[11px] text-zinc-500">{t('Higher values draw more typical maps, lower values more varied ones.')}</span>
            </label>
            <div className="flex items-end gap-2">
              <Field label={t('Seed')}>
                <input type="number" className={NUMBER} min={0} max={MAP_AI_MAX_SEED} step={1} value={controls.seed}
                  onChange={e=>{const v=e.target.valueAsNumber;if(Number.isFinite(v))set({seed:Math.min(MAP_AI_MAX_SEED,Math.max(0,Math.floor(v)))});}}/>
              </Field>
              <button type="button" className="flex shrink-0 items-center gap-1 rounded-md border border-zinc-700 px-2 py-1 hover:bg-zinc-800"
                onClick={()=>set({seed:randomMapAiSeed()})}><Dices size={13}/>{t('New seed')}</button>
            </div>
            <label className="flex items-center gap-2">
              <input type="checkbox" className="accent-emerald-500" checked={keepSeed} onChange={e=>setKeepSeed(e.target.checked)}/>
              {t('Keep the seed for the next run')}
            </label>
          </div>
        </details>
      </fieldset>}
    </div>
    {current&&<div className="sticky bottom-0 shrink-0 space-y-2 bg-zinc-900 pt-1 lg:static">
      {error&&<p role="alert" className="flex items-start gap-1.5 text-red-300"><AlertTriangle size={14} className="mt-0.5 shrink-0"/>{error}</p>}
      <div className="flex items-center gap-2">
        <span className="font-semibold text-zinc-300">{t('Number of maps')}</span>
        <div className="flex flex-1 gap-1" role="group" aria-label={t('Number of maps')}>
          {([1,2,4] as const).map(n=><button key={n} type="button" disabled={running} aria-pressed={controls.count===n} onClick={()=>set({count:n})}
            className={'flex-1 rounded-md px-2 py-1 font-mono disabled:opacity-50 '+(controls.count===n?'bg-cyan-500/15 font-semibold text-cyan-200 ring-1 ring-cyan-500/40':'text-zinc-300 hover:bg-zinc-800')}>{n}</button>)}
        </div>
      </div>
      <button type="button" disabled={blocked} onClick={()=>generate()}
        className="flex w-full items-center justify-center gap-2 rounded-md bg-cyan-600 px-3 py-2 text-xs font-bold text-white hover:bg-cyan-500 disabled:cursor-default disabled:opacity-55">
        {running?<Loader2 size={14} className="animate-spin"/>:<Sparkles size={14}/>}
        {running?t('Generating…'):t('Generate')}
      </button>
    </div>}
    </div>

    <section aria-label={t('Generated maps')} className="min-w-0 space-y-2">
      {running?<div className="flex aspect-[16/9] flex-col items-center justify-center gap-3 rounded-lg border border-zinc-700 bg-zinc-950/40 p-6">
        <div role="status" className="w-full max-w-sm space-y-2 text-center">
          <p className="text-cyan-100">{t(progress?.stage||'starting')}</p>
          <div className="h-1.5 overflow-hidden rounded-full bg-zinc-800" role="progressbar" aria-valuemin={0} aria-valuemax={100}
            aria-valuenow={Math.round(share*100)} aria-label={t('Progress')}>
            <div className="h-full rounded-full bg-cyan-400 transition-[width] duration-500" style={{width:Math.max(3,share*100)+'%'}}/>
          </div>
          <p className="text-[11px] text-zinc-500">{t('{n} s · a map takes from a few seconds to about a minute',{n:elapsed})}</p>
        </div>
      </div>:shown.length?<>
        <p className="text-[11px] text-zinc-500">{t('Drawn in {s} s on {device}. Click a map to choose it.',
          {s:shown[0].seconds.toLocaleString(locale),device:shown[0].device||'?'})}</p>
        <div className={shown.length>1?'grid grid-cols-2 gap-3':''}>
          {shown.map((d,i)=><DrawingCard key={d.id} drawing={d} map={d.map} label={t('Variant {n} · seed {seed}',{n:i+1,seed:d.seed})}
            picked={d.id===selected} small={shown.length>1} making={making.has(d.id)} onPick={()=>pick(d)} onDetail={detail=>void make(d.id,detail)}
            onMore={idle&&choices.some(c=>c.mode===d.request.mode)?use=>generate({drawing:d,use}):undefined}
            onPicture={(url,finished)=>takePicture(d,url,finished)}/>)}
        </div>
      </>:<div className="flex aspect-[16/9] items-center justify-center rounded-lg border border-dashed border-zinc-700 bg-zinc-950/40 p-6 text-center leading-relaxed text-zinc-500">
        {t('Choose a game mode and press Generate. The maps appear here; click one to create it.')}
      </div>}
      {earlier.length>0&&<EarlierDrawings drawings={earlier} pictures={pictures} selected={selected} onPick={pick}/>}
    </section>
  </div>;
}
