import { useEffect, useRef, useState } from 'react';
import { shownStars, type MapEstimates, type QualityHint, type TrainingMap, type TrainingPage } from '@shared/trainingLabels';
import { locale, t, tp } from '../i18n';
import { jobRequest } from '../utils/jobRequest';
import { modes } from '../utils/modeNames';

const number=(stars:number)=>shownStars(stars).toLocaleString(locale,{minimumFractionDigits:1,maximumFractionDigits:1});

/**
 * What the AI thinks of a map, above the owner's stars. `rated`: he gave this one stars, and the number does not know them.
 * `narrow`: in the rows of the library the word "Tentative" stands in the tooltip only.
 */
export function QualityBadge({hint,rated,narrow}:{hint?:QualityHint;rated:boolean;narrow?:boolean}){
  if(!hint)return null;
  const step=hint.was===undefined?0:shownStars(hint.stars)-shownStars(hint.was);
  const title=[narrow&&hint.tentative&&t('Tentative'),rated&&t('What the AI would give this map if it did not know your stars for it.'),
    t('AI prediction · {mode} · {n} rated families. Only your stars are saved.',{mode:t(modes[hint.mode]),n:hint.inMode}),
    step!==0&&t('When you opened this window it was {was} ★, now it is {now} ★, because of the stars you gave since.',{was:number(hint.was!),now:number(hint.stars)}),
  ].filter(Boolean).join('\n');
  return <span className={(narrow?'text-[10px] whitespace-nowrap':'text-[11px]')+' tabular-nums '+(hint.tentative?'text-zinc-400':'text-cyan-200')} title={title}>
    AI ≈ {number(hint.stars)} ★{step!==0&&<span className={step>0?'text-emerald-300':'text-rose-300'}> {step>0?'▲':'▼'} {number(Math.abs(step))}</span>}
    {hint.tentative&&!narrow?' · '+t('Tentative'):''}
  </span>;
}

/** The estimates of maps shown outside the ratings window, by their id. They are asked for again when `revision` changes, as it has to with the ratings. */
export function useEstimates(ids:readonly string[],revision?:string|number):MapEstimates['estimates']{
  const [estimates,setEstimates]=useState<MapEstimates['estimates']>({});
  const body=JSON.stringify({ids}), known=useRef<string|number>(undefined);
  useEffect(()=>{
    if(!ids.length)return;
    const abort=new AbortController();
    // The first answer after a start takes the server a second, in which it can do nothing else: the map itself comes first.
    const timer=window.setTimeout(()=>{
      jobRequest<MapEstimates>('/api/library/training/estimates',{method:'POST',headers:{'Content-Type':'application/json'},body,signal:abort.signal})
        .then(answer=>{
          // Numbers of rows that were scrolled away stay, as long as no rating has changed
          const keep=known.current===revision;
          known.current=revision;
          setEstimates(before=>keep?{...before,...answer.estimates}:answer.estimates);
        }).catch(()=>{ /* The number is a hint: without an answer its place stays as it is. */ });
    },250);
    return ()=>{window.clearTimeout(timer);abort.abort();};
  },[body,revision]);
  return estimates;
}

/** The map that got the last stars and what the AI had thought of it before */
export type LastRated=Pick<TrainingMap,'id'|'baseName'>&{expected?:number};

/** What the owner's last stars did. The line keeps its place while it is empty. */
export function LearnedLine({last,shown,moved,open}:{last?:LastRated;shown:string;moved:TrainingPage['moved'];open:(map:TrainingMap)=>void}){
  return <p role="status" className="min-h-4 min-w-0 shrink-0 text-[11px] leading-4 text-zinc-400">
    {last?.expected!==undefined&&(last.id===shown?t('The AI had expected {n} ★.',{n:number(last.expected)})
      :t('{map}: the AI had expected {n} ★.',{map:last.baseName,n:number(last.expected)}))}
    {last&&moved&&<span title={t('Compared with when you opened this window')}>
      {' '}{tp(moved.count,'Because of your stars it now sees {n} map differently:','Because of your stars it now sees {n} maps differently, most of all')}
      {moved.most.map(({map,from,to},i)=><span key={map.id}>{i?', ':' '}
        <button type="button" className="text-cyan-200 hover:underline" title={t('Show this map')} onClick={()=>open(map)}>{map.baseName}</button>
        {' '}({number(from)} → {number(to)})</span>)}
    </span>}
  </p>;
}
