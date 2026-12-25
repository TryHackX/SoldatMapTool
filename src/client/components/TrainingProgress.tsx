import { useEffect, useState } from 'react';
import { GraduationCap } from 'lucide-react';
import type { TrainingQueueItem } from '@shared/courseModel';
import { locale,t } from '../i18n';
import { clearlyWorse } from '@shared/trainingResults';
import { ReportButton } from './LearningTools';

type Activity=TrainingQueueItem & {goal:number;running:boolean;created?:string;missing?:boolean};

export function TrainingProgress({kind,revision,created}:{kind:'maps'|'scenery';revision?:number;created?:string}){
  const [data,setData]=useState<Activity>();
  useEffect(()=>{
    const controller=new AbortController();
    let timer:number;
    async function read(){
      if(controller.signal.aborted)return;
      try{
        if(document.visibilityState!=='hidden'){
          const response=await fetch('/api/admin/generator/activity?kind='+kind,{signal:controller.signal});
          if(!response.ok)throw Error();
          const item:Activity=await response.json();
          if(!controller.signal.aborted)setData(item);
        }
      }catch{if(!controller.signal.aborted)setData(undefined);}
      if(!controller.signal.aborted)timer=window.setTimeout(read,20000);
    }
    // The answer takes the server a moment, so it is not asked for while one star follows another.
    timer=window.setTimeout(read,data?2500:650);
    return ()=>{controller.abort();window.clearTimeout(timer);};
  },[revision,kind]);
  if(!data)return null;
  if(data.missing||data.unavailable)return <p role="status" className="flex items-center gap-2 text-[11px] text-amber-300">
    <GraduationCap size={14}/>{data.missing?t('Trainings wait: ratings and categories are missing.'):t('Cannot read corrections. Automatic training is paused for this model.')}</p>;
  const time=data.nextAt&&new Date(data.nextAt).toLocaleString(locale,{hour:'2-digit',minute:'2-digit',
    ...(new Date(data.nextAt).toDateString()===new Date().toDateString()?{}:{day:'numeric',month:'short'})});
  const message=data.running?t('Training in progress'):data.failedAt?
      time?t('The last training brought no result. Next attempt after {time}.',{time}):
      data.failure&&!data.trainedAt?t('The first training failed. Settings → AI training says why; the next one is started there.'):
      t('The last training brought no result.'):
    !data.goal?t('Training by hand'):time?t('Next run after {time}',{time}):'';
  return <div role="status" className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] leading-4 text-zinc-400">
    <GraduationCap size={14} className="text-cyan-300"/>
    <span>{kind==='maps'?t('Map edits for training'):t('Scenery edits for training')}</span>
    <strong className="font-mono text-cyan-200">{data.pending}{data.goal>0&&' / '+data.goal}</strong>
    {message&&<span className={data.failedAt?'text-amber-300':''}>{message}</span>}
    <ReportButton kind={kind}>{t('Training results')}{data.result&&' · '+data.result.correct+'/'+data.result.total}</ReportButton>
    {data.result?.own&&data.result.matched&&clearlyWorse(data.result.matched)&&
      <span className="text-amber-300">{t('After the last training the AI recognises your maps clearly worse than before.')}</span>}
    {created&&data.created&&created!==data.created&&<span className="text-emerald-300">{t('There is a newer list of pictures. Open the window with the pictures again to use it.')}</span>}
  </div>;
}
