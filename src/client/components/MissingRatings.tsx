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

export const counted=(count:RatingCount)=>t('rated or in a category: {n} · excluded: {x}',{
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
    <span className="min-w-0 tabular-nums text-zinc-300">{t('After')} · {counted(after)}{hint&&<span className="block text-zinc-400">{hint}</span>}</span>
  </div>;
  return <section role="alert" className="space-y-2 rounded-lg border border-amber-600/70 bg-amber-950/30 p-3 text-xs leading-relaxed text-zinc-200">
    <h3 className="flex items-center gap-2 text-sm font-bold text-amber-200"><TriangleAlert size={16}/>{missing.damaged?t('The file with your ratings is damaged'):
      onlyFreed?t('Excluded maps are not excluded any more'):t('Ratings and categories are missing')}</h3>
    {missing.damaged&&<p>{t('It cannot be read, and no training starts until you decide. Whatever you choose, the damaged file is kept under another name.')}</p>}
    {!!missing.freed&&<p>{tp(missing.freed,'{n} map you had excluded would be learned from again.','{n} maps you had excluded would be learned from again.',{n:missing.freed.toLocaleString(locale)})}{' '}
      {onlyFreed&&t('Either an older file took the place of your ratings, or you lifted these exclusions yourself. No training starts until you decide.')}</p>}
    {!onlyFreed&&!missing.damaged&&<p>{tp(missing.lost,'At the last training ({time}) {n} more map had a rating or a category.','At the last training ({time}) {n} more maps had a rating or a category.',
      {n:missing.lost.toLocaleString(locale),time:new Date(missing.trainedAt).toLocaleString(locale,{dateStyle:'short',timeStyle:'short'})})}{' '}
      {t('Either an older or an empty file took the place of your ratings, or you removed them yourself. No training starts until you decide.')}</p>}
    <p className="tabular-nums text-zinc-300">{t('Now')} · {counted(missing.now)}</p>
    {onlyFreed?option('add',t('Exclude them again'),missing.added,t('Your other ratings and categories stay as they are.')):missing.changed?<>
      {option('replace',t('Put everything back as at the last training'),missing.full,
        tp(missing.changed,'Also changes {n} map that has another rating or category now.','Also changes {n} maps that have another rating or category now.',
          {n:missing.changed.toLocaleString(locale)}))}
      {option('add',t('Only add the missing ones'),missing.added,t('Keeps the ratings and categories you have changed since.'))}
    </>:option('add',missing.damaged?t('Put back what the last training knew'):t('Add the missing ones'),missing.added)}
    {copy&&<p>{t('There is also a copy of your work from {time} ({count}). You can put it back in Settings.',{
      time:new Date(copy.at).toLocaleString(locale,{dateStyle:'short',timeStyle:'short'}),count:counted(copy.count)})}</p>}
    {!missing.damaged&&<p className="text-zinc-400">{t('The file with your ratings is copied first.')}</p>}
    {sure?<div className="flex flex-wrap items-center gap-2">
      <span className="text-amber-200">{t('Sure? The models will then also learn from maps you had excluded.')}</span>
      <button type="button" className={button} disabled={busy} onClick={()=>void decide('accept')}>{t('Yes, train without them')}</button>
      <button type="button" className={button} disabled={busy} onClick={()=>setSure(false)}>{t('Cancel')}</button>
    </div>:<button type="button" className="text-zinc-300 underline disabled:opacity-50" disabled={busy} onClick={()=>setSure(true)}>
      {t('They are meant to be gone')}</button>}
    {problem&&<p className="text-rose-300">{t('This did not work and nothing was changed. Try again.')}</p>}
  </section>;
}
