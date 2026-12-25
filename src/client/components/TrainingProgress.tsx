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
    <GraduationCap size={14}/>{data.missing?t('trainings_wait_ratings_and_categories'):t('cannot_read_corrections_automatic')}</p>;
  const time=data.nextAt&&new Date(data.nextAt).toLocaleString(locale,{hour:'2-digit',minute:'2-digit',
    ...(new Date(data.nextAt).toDateString()===new Date().toDateString()?{}:{day:'numeric',month:'short'})});
  const message=data.running?t('training_in_progress'):data.failedAt?
      time?t('the_last_training_brought_no_result_next',{time}):
      data.failure&&!data.trainedAt?t('the_first_training_failed_settings_ai'):
      t('the_last_training_brought_no_result'):
    !data.goal?t('training_by_hand'):time?t('next_run_after_time',{time}):'';
  return <div role="status" className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] leading-4 text-zinc-400">
    <GraduationCap size={14} className="text-cyan-300"/>
    <span>{kind==='maps'?t('map_edits_for_training'):t('scenery_edits_for_training')}</span>
    <strong className="font-mono text-cyan-200">{data.pending}{data.goal>0&&' / '+data.goal}</strong>
    {message&&<span className={data.failedAt?'text-amber-300':''}>{message}</span>}
    <ReportButton kind={kind}>{t('training_results')}{data.result&&' · '+data.result.correct+'/'+data.result.total}</ReportButton>
    {data.result?.own&&data.result.matched&&clearlyWorse(data.result.matched)&&
      <span className="text-amber-300">{t('after_the_last_training_the_ai')}</span>}
    {created&&data.created&&created!==data.created&&<span className="text-emerald-300">{t('there_is_a_newer_list_of_pictures_open')}</span>}
  </div>;
}
