import { useEffect, useMemo, useState } from 'react';
import { Crosshair, MousePointer2, Plus, Replace, RotateCcw, Trash2 } from 'lucide-react';
import { computePropAabb, type PmsMapData } from '@shared/pmsParser';
import { terrainKey } from '@shared/terrainKey';
import { lessonModes, point, type LessonMode } from '../choiceHistory';
import type { useEditorLesson } from '../useEditorLesson';
import { t } from '../../i18n';
import { mapAssetSource } from '../../renderer/mapAssetSource';

const modes:Record<LessonMode,string>={symmetric:'DM',ctf:'CTF',trenchwars:'TW',climb:'Climb',rscs:'RSCS',other:'Other'};
const reasons={choice:'Your edits',near:'Nearby art',mate:'Often together',role:'Similar use',texture:'Texture match',mode:'Game mode'};
type Suggestion={name:string;reason:keyof typeof reasons};
const action='flex items-center justify-center gap-1 rounded border border-zinc-700 px-1.5 py-1.5 text-[11px] font-medium hover:bg-zinc-800 disabled:opacity-40';
const button=(active:boolean)=>action+(active?' bg-cyan-500/10 text-cyan-200 border-cyan-600':' text-zinc-300');

export function SceneryAssistant({lesson,map,props,replace,onChange,onPick,onChoose,onFocus,onRemove,locked,mixed,brush,onInspect,tip}:{
  onInspect:()=>void;tip?:string;
  lesson:ReturnType<typeof useEditorLesson>;map:PmsMapData;props:number[];replace:boolean;onChange:(value:boolean)=>void;
  onPick:(name:string)=>void;onChoose:()=>void;onFocus:()=>void;onRemove:()=>void;locked:boolean;mixed:boolean;brush:string;
}){
  const {mode,setMode,active,stats,counts,status,total}=lesson;
  const [results,setResults]=useState<Suggestion[]>();
  const [page,setPage]=useState(0);
  const [failed,setFailed]=useState(false);
  const [retry,setRetry]=useState(0);
  const [confirm,setConfirm]=useState(false);
  const first=map.props[props[0]];
  const name=first?map.scenery[first.style-1]?.filename:undefined;
  const source=mapAssetSource(map);
  const query=useMemo(()=>{
    const centre=first&&point(map,first,map.polyBounds);
    const spot=centre??{file:'',x:.5,y:.5,width:64,height:64,angle:0,level:0,flip:false};
    const near=map.props.flatMap(p=>{
      if(!p.active||p===first&&replace)return [];
      const file=map.scenery[p.style-1]?.filename;
      if(!file)return [];
      const a=computePropAabb(p);
      const distance=Math.hypot((a.left+a.right)/2-map.polyBounds.left-spot.x*map.polyBounds.width,
        (a.top+a.bottom)/2-map.polyBounds.top-spot.y*map.polyBounds.height);
      return [{file,distance}];
    }).sort((a,b)=>a.distance-b.distance);
    return JSON.stringify({mode,texture:map.texture,terrain:terrainKey(map),replace,
      point:{...spot,file:replace?name??'':''},near:[...new Set(near.map(n=>n.file))].slice(0,8)});
  },[mode,map,first,name,replace]);
  useEffect(()=>{
    const controller=new AbortController();
    setFailed(false);setResults(undefined);setPage(0);
    const timer=window.setTimeout(async()=>{
      try{
        const res=await fetch('/api/editor/choices/suggestions',{method:'POST',headers:{'Content-Type':'application/json'},
          body:query,signal:AbortSignal.any([controller.signal,AbortSignal.timeout(20000)])});
        if(!res.ok)throw Error();
        const data=await res.json();
        if(!controller.signal.aborted)setResults(data);
      }catch{if(!controller.signal.aborted)setFailed(true);}
    },240);
    return ()=>{controller.abort();window.clearTimeout(timer);};
  },[query,lesson.revision,retry]);
  const disabled=status==='pending'||status==='error';
  return <section className="space-y-2.5 text-[11px]">
    <div className="space-y-1.5 rounded-lg border border-zinc-700 bg-zinc-950/60 p-2">
      <div className="flex items-center justify-between gap-1">
        <label className="flex items-center gap-1.5 font-semibold text-zinc-100">
          <input type="checkbox" className="accent-emerald-500" checked={active} disabled={disabled}
            onChange={()=>{setConfirm(false);lesson.toggle();}}/>{t('Learn from edits')}
        </label>
        <select aria-label={t('Game mode')} className="max-w-20 rounded border border-zinc-700 bg-zinc-900 p-1"
          value={mode} onChange={e=>setMode(e.target.value as LessonMode)}>
          {lessonModes.map(m=><option key={m} value={m}>{m==='other'?t('Other'):modes[m]}</option>)}
        </select>
      </div>
      {active?<div className="space-y-1">
        <p className="leading-snug text-zinc-400">{t('Learns which pictures you add, remove and replace in this place. Undo also removes the lesson.')}</p>
        <div className="flex flex-wrap gap-x-3 text-zinc-300 tabular-nums">
          <span>{t('Added')} · {counts.added}</span><span>{t('Removed')} · {counts.removed}</span>
          <span>{t('Replaced')} · {counts.replaced}</span>
        </div>
        {!!lesson.skipped&&<p className="text-amber-300">{t('Invalid objects omitted · {n}',{n:lesson.skipped})}</p>}
        <div className="flex items-center justify-between gap-1">
          <span role="status" className={status==='error'?'text-amber-300':'text-emerald-300'}>
            {status==='pending'?t('Saving…'):status==='saved'?t('AI updated'):status==='error'?t('Lesson not saved'):t('Ready to learn')}
          </span>
          {status==='error'?<button className="underline" onClick={lesson.retry}>{t('Retry')}</button>:
            !!total&&!confirm&&<button type="button" className="text-zinc-400 hover:text-white" onClick={()=>setConfirm(true)}>{t('Forget session')}</button>}
        </div>
        {confirm&&<div className="flex flex-wrap gap-2 text-amber-200">
          <p>{t('Withdraw these lessons and keep your map edits?')}</p>
          <button type="button" onClick={()=>{lesson.forget();setConfirm(false);}}>{t('Withdraw')}</button>
          <button type="button" onClick={()=>setConfirm(false)}>{t('Cancel')}</button>
        </div>}
      </div>:<p className="text-zinc-400">{t('Only new edits are learned. AI suggestions are available with learning off.')}</p>}
      {stats&&<p className="border-t border-zinc-800 pt-1.5 text-zinc-400">{t('All editor examples · {n}',{n:stats.examples})}</p>}
    </div>
    <div className="space-y-1.5">
      <button type="button" className={action+' w-full text-cyan-200'} onClick={onInspect}><Crosshair size={12}/>{t('Find another object to review')}</button>
      {tip&&<p role="status" className="text-cyan-100">{tip}</p>}
      <div className="flex gap-1">
        <button type="button" className={action+' flex-1'} onClick={onChoose}>
          <MousePointer2 size={12}/>{t('Select scenery')}</button>
        <button type="button" className={action} disabled={!first} onClick={onFocus} title={t('Focus selection')} aria-label={t('Focus selection')}><Crosshair size={14}/></button>
        <button type="button" className={action+' text-rose-300'} disabled={!first||mixed||locked} onClick={onRemove}>
          <Trash2 size={12}/>{t('Remove')}</button>
      </div>
      {first&&<div className="truncate text-zinc-300" title={name}>{props.length>1?t('Selected sceneries · {n}',{n:props.length}):name}</div>}
      {(locked||mixed)&&<p className="text-amber-300">{locked?t('Show and unlock the selected scenery layer.'):t('Select only scenery to remove it here.')}</p>}
      <div className="grid grid-cols-2 gap-1">
        <button type="button" className={button(!replace)} aria-pressed={!replace} onClick={()=>onChange(false)}><Plus size={13}/>{t('Add')}</button>
        <button type="button" disabled={!first||locked} className={button(replace)} aria-pressed={replace} onClick={()=>onChange(true)}><Replace size={13}/>{t('Replace')}</button>
      </div>
      <p className="leading-snug text-zinc-400">{replace?t('Click a suggestion or library image to replace the selection.'):
        t('Choose an image and click the map. Drag to size the new object.')}</p>
      {!replace&&brush&&<p className="truncate text-cyan-200" title={brush}>{t('Brush')} · {brush}</p>}
    </div>
    <div>
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <h3 className="font-semibold text-zinc-200">{replace?t('Suggested replacements'):t('Fits this scene')}</h3>
        {results&&results.length>6&&<button type="button" className="inline-flex items-center gap-1 text-cyan-300"
          onClick={()=>setPage(n=>(n+1)%Math.ceil(results.length/6))}><RotateCcw size={11}/>{t('More ideas')}</button>}
      </div>
      {failed?<button type="button" className="text-amber-200" onClick={()=>setRetry(n=>n+1)}>{t('No suggestions. Retry')}</button>:
        !results?<p role="status" className="text-zinc-400">{t('Finding compatible images…')}</p>:
        !results.length?<p className="text-zinc-400">{t('No suggestions. Choose from the library below.')}</p>:
        <div className="grid grid-cols-3 gap-1">{results.slice(page*6,page*6+6).map(item=>
          <button type="button" key={item.name} title={item.name+' · '+t(reasons[item.reason])} disabled={replace&&locked}
            className="group min-w-0 overflow-hidden rounded border border-zinc-700 bg-zinc-800/80 hover:border-cyan-400 disabled:opacity-40"
            onClick={()=>onPick(item.name)}>
            <img className="h-12 w-full object-contain p-1" src={'/api/assets?category=scenery-gfx&name='+encodeURIComponent(item.name)+'&convert=png&colorkey=1'+
              (source?'&mapId='+encodeURIComponent(source.mapId)+'&scope='+encodeURIComponent(source.key):'')} alt={item.name}/>
            <span className="block truncate bg-zinc-950 px-0.5 py-1 text-[10px] text-zinc-300 group-hover:text-cyan-200">{t(reasons[item.reason])}</span>
          </button>)}</div>}
    </div>
    <h3 className="border-t border-zinc-700 pt-2 font-semibold">{t('Scenery library')}</h3>
  </section>;
}
