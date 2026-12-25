import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import { ChartNoAxesCombined, GraduationCap } from 'lucide-react';
import type { LearningKind, MatchedScore, TrainingHistory } from '@shared/trainingResults';
import { locale,t } from '../i18n';

const Results=lazy(()=>import('./TrainingResults'));
export const learningSections=['maps','scenery'] as const;
const event='sms-training-read';
const key=(kind:LearningKind)=>'sms.trainingSeen.'+kind;
const seen={maps:0,scenery:0};
function readTime(kind:LearningKind){
  try{return Math.max(seen[kind],Number(localStorage.getItem(key(kind)))||0);}
  catch{return seen[kind];}
}
export function acknowledge(kind:LearningKind,time:number){
  if(time<=readTime(kind))return;
  seen[kind]=time;
  try{localStorage.setItem(key(kind),String(time));}catch{/* In-memory state in private windows. */}
  window.dispatchEvent(new Event(event));
}

export function changeLabel(score:MatchedScore){
  const n=score.correct-score.before;
  if(!n)return t('Unchanged');
  const diff=(100*n/score.total).toLocaleString(locale,{maximumFractionDigits:2,signDisplay:'always'});
  return t('{diff} pp',{diff});
}
export type ResultKind=LearningKind;
export const kindLabel=(kind:ResultKind)=>kind==='maps'?t('Maps'):t('Pictures of scenery');

export function ReportButton({kind,children,className}:{kind:ResultKind;children?:ReactNode;className?:string}){
  const [open,setOpen]=useState(false);
  return <>
    <button type="button" className={className??'inline-flex items-center gap-1 text-cyan-200 hover:underline'}
      onClick={()=>setOpen(true)} aria-haspopup="dialog">
      {children??<><ChartNoAxesCombined size={14}/>{t('Training results')}</>}
    </button>
    {open&&<Suspense fallback={null}><Results initial={kind} onClose={()=>setOpen(false)}/></Suspense>}
  </>;
}

/** The way into the ratings window. A dot stands on it when a training has finished since it was last opened. */
export function RateButton({onOpen}:{onOpen:()=>void}){
  const [data,setData]=useState<TrainingHistory>();
  const [,refresh]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    let busy=false;
    const update=()=>refresh(n=>n+1);
    async function read(){
      if(document.hidden||busy)return;
      busy=true;
      try{
        const res=await fetch('/api/admin/generator/results?latest=1',{signal:controller.signal});
        if(res.ok){
          const value:TrainingHistory=await res.json();
          if(!controller.signal.aborted)setData(value);
        }
      }catch{/* The editor remains usable during a server restart. */}
      finally{busy=false;}
    }
    void read();
    const timer=window.setInterval(read,20000);
    window.addEventListener(event,update);
    window.addEventListener('storage',update);
    document.addEventListener('visibilitychange',read);
    return ()=>{
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener(event,update);
      window.removeEventListener('storage',update);
      document.removeEventListener('visibilitychange',read);
    };
  },[]);
  const fresh=learningSections.filter(kind=>(data?.[kind][0]?.time??0)>readTime(kind));
  return <button type="button" title={fresh.length?t('A training has finished. Its result stands in this window.'):t('Your stars and categories, and the maps the AI is not sure about')}
    onClick={()=>{for(const kind of fresh)acknowledge(kind,data![kind][0].time);onOpen();}}
    className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-md border border-cyan-400/30 bg-cyan-400/10 px-2 py-1.5 text-xs font-semibold text-cyan-100 hover:bg-cyan-400/20">
    <GraduationCap size={14}/>{t('Rate and sort')}
    {!!fresh.length&&<span role="status" aria-label={t('New training result')} className="size-2 rounded-full bg-cyan-300"/>}
  </button>;
}
