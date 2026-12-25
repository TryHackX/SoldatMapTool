import { useCallback, useEffect, useState } from 'react';
import { TriangleAlert } from 'lucide-react';
import type { OwnWorkCopy, OwnWorkStatus } from '@shared/apiTypes';
import type { MissingRatings as Missing, RatingCount } from '@shared/trainingLabels';
import { locale, t, tp } from '../i18n';
import { jobRequest } from '../utils/jobRequest';
import { button, primary } from './TrainingMapReview';

const url='/api/library/training/missing';
type Action='add'|'replace'|'accept';

/** What is missing now, read again when `key` changes, and a way to ask again. */
export function useMissingRatings(key:unknown):[Missing|undefined,()=>void] {
  const [missing,setMissing]=useState<Missing>();
  const read=useCallback(()=>{
    jobRequest<Missing|null>(url).then(found=>setMissing(found??undefined),()=>{ /* The window reports a store it cannot read. */ });
  },[]);
  useEffect(read,[read,key]);
  return [missing,read];
}

export const counted=(count:RatingCount)=>t('rated_or_in_a_category_excluded_x',{
  n:count.records.toLocaleString(locale),x:count.excluded.toLocaleString(locale)});

/** An older or an empty file took the place of the owner's ratings. Every training waits for his choice here.
 * `onDone` gets the number of records written. */
export function MissingRatings({missing,onDone}:{missing:Missing;onDone:(count:number)=>void}) {
  const [busy,setBusy]=useState(false);
  const [sure,setSure]=useState(false);
  const [problem,setProblem]=useState(false);
  const [copy,setCopy]=useState<OwnWorkCopy>();
  useEffect(()=>{
    jobRequest<OwnWorkStatus>('/api/own-work').then(({copies})=>{
      // The newest one that is not itself from after the loss
      const most=Math.max(...copies.map(({count})=>count.records));
      setCopy(copies.find(({count})=>count.records>missing.now.records&&count.records>=most*.9));
    },()=>{ /* Settings say what is wrong with the copies. */ });
  },[missing.now.records]);
  // Every record is there, but maps he had excluded are not excluded any more.
  const onlyFreed=!missing.damaged&&missing.now.records>0&&missing.freed>0&&missing.lost<=20;
  async function decide(action:Action) {
    setBusy(true);setProblem(false);
    try {
      const {count}=await jobRequest<{count:number}>(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action})});
      onDone(count);
    } catch(error) {
      // Somebody has decided in another window.
      if((error as Error).message==='changed')onDone(0);else setProblem(true);
    } finally { setBusy(false); }
  }
  const option=(action:Action,label:string,after:RatingCount,hint?:string)=><div className="flex flex-wrap items-center gap-x-3 gap-y-1">
    <button type="button" className={action==='replace'||onlyFreed||!missing.changed?primary:button} disabled={busy} onClick={()=>void decide(action)}>{label}</button>
    <span className="min-w-0 tabular-nums text-zinc-300">{t('after_2')} · {counted(after)}{hint&&<span className="block text-zinc-400">{hint}</span>}</span>
  </div>;
  return <section role="alert" className="space-y-2 rounded-lg border border-amber-600/70 bg-amber-950/30 p-3 text-xs leading-relaxed text-zinc-200">
    <h3 className="flex items-center gap-2 text-sm font-bold text-amber-200"><TriangleAlert size={16}/>{missing.damaged?t('the_file_with_your_ratings_is_damaged'):
      onlyFreed?t('excluded_maps_are_not_excluded_any_more'):t('ratings_and_categories_are_missing')}</h3>
    {missing.damaged&&<p>{t('it_cannot_be_read_and_no_training_starts')}</p>}
    {!!missing.freed&&<p>{tp(missing.freed,'maps_you_had_excluded_would_be_learned_2',{n:missing.freed.toLocaleString(locale)})}{' '}
      {onlyFreed&&t('either_an_older_file_took_the_place')}</p>}
    {!onlyFreed&&!missing.damaged&&<p>{tp(missing.lost,'at_the_last_training_time_more_maps_had',
      {n:missing.lost.toLocaleString(locale),time:new Date(missing.trainedAt).toLocaleString(locale,{dateStyle:'short',timeStyle:'short'})})}{' '}
      {t('either_an_older_or_an_empty_file_took')}</p>}
    <p className="tabular-nums text-zinc-300">{t('now_2')} · {counted(missing.now)}</p>
    {onlyFreed?option('add',t('exclude_them_again'),missing.added,t('your_other_ratings_and_categories_stay')):missing.changed?<>
      {option('replace',t('put_everything_back_as_at_the_last'),missing.full,
        tp(missing.changed,'also_changes_maps_that_have_another',
          {n:missing.changed.toLocaleString(locale)}))}
      {option('add',t('only_add_the_missing_ones'),missing.added,t('keeps_the_ratings_and_categories'))}
    </>:option('add',missing.damaged?t('put_back_what_the_last_training_knew'):t('add_the_missing_ones'),missing.added)}
    {copy&&<p>{t('there_is_also_a_copy_of_your_work',{
      time:new Date(copy.at).toLocaleString(locale,{dateStyle:'short',timeStyle:'short'}),count:counted(copy.count)})}</p>}
    {!missing.damaged&&<p className="text-zinc-400">{t('the_file_with_your_ratings_is_copied')}</p>}
    {sure?<div className="flex flex-wrap items-center gap-2">
      <span className="text-amber-200">{t('sure_the_models_will_then_also_learn')}</span>
      <button type="button" className={button} disabled={busy} onClick={()=>void decide('accept')}>{t('yes_train_without_them')}</button>
      <button type="button" className={button} disabled={busy} onClick={()=>setSure(false)}>{t('cancel')}</button>
    </div>:<button type="button" className="text-zinc-300 underline disabled:opacity-50" disabled={busy} onClick={()=>setSure(true)}>
      {t('they_are_meant_to_be_gone')}</button>}
    {problem&&<p className="text-rose-300">{t('this_did_not_work_and_nothing')}</p>}
  </section>;
}
