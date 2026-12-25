import { Clock3 } from 'lucide-react';
import { TRAINING_BOUNDS, type AutomaticTraining, type TrainingQueue } from '@shared/courseModel';
import { locale, t, tText } from '../i18n';
import { changeLabel,ReportButton } from './LearningTools';

interface Props {
  value:AutomaticTraining;
  queue?:TrainingQueue;
  active?:'maps'|'scenery';
  disabled:boolean;
  dirty:boolean;
  /** Python was looked for and is not there */
  noPython?:boolean;
  update:(value:AutomaticTraining)=>void;
}
const date=(n:number)=>new Date(n).toLocaleString(locale,{dateStyle:'short',timeStyle:'short'});
const labels={
  maps:'Changed maps',scenery:'Corrected scenery files',
  quietMinutes:'Wait after last edit (min)',intervalMinutes:'Shortest time between two trainings of a model (min)',
};

export function AutomaticTrainingPanel({value,queue,active,disabled,dirty,noPython,update}:Props) {
  function field(key:keyof typeof TRAINING_BOUNDS) {
    const [min,max]=TRAINING_BOUNDS[key];
    const v=value[key], valid=Number.isSafeInteger(v)&&v>=min&&v<=max;
    return <label className="block min-w-0">
      <span>{t(labels[key])}</span>
      <input className="mt-1 block w-full min-w-0 rounded-md border border-zinc-700 bg-zinc-950 p-2 text-sm tabular-nums aria-invalid:border-rose-400"
        type="number" inputMode="numeric" min={min} max={max} step={1} aria-invalid={!valid}
        value={Number.isFinite(v)?v:''} onChange={e=>update({...value,[key]:e.target.valueAsNumber})}/>
      {!valid&&<span className="text-rose-300">{t('Enter a whole number from {min} to {max}.',{min,max})}</span>}
    </label>;
  }
  return <section className="rounded-lg border border-zinc-700 bg-zinc-950/60 p-3 text-xs leading-relaxed">
    <fieldset disabled={disabled} className="min-w-0 space-y-3">
      <label className="flex items-center gap-2 text-sm font-bold">
        <input type="checkbox" className="size-4 accent-emerald-500" checked={value.enabled}
          onChange={e=>update({...value,enabled:e.target.checked})}/>
        {t('Train automatically after corrections')}
      </label>
      {noPython&&value.enabled&&<p role="alert" className="text-amber-200">{t('No training starts by itself now: Python with PyTorch and NumPy is not on this computer. After you installed them, press “Check again” in Settings → Problems.')}</p>}
      <div className="grid gap-3 sm:grid-cols-2">
        {(['maps','scenery'] as const).map(kind=>{
          const item=queue?.[kind];
          return <div key={kind} className="min-w-0 space-y-1 rounded-md bg-zinc-900 p-2">
            {field(kind)}
            {queue?.missing?<p className="text-amber-200">{t('Trainings wait: ratings and categories are missing.')}</p>:
              item?.unavailable?<p className="text-amber-200">{t('Cannot read corrections. Automatic training is paused for this model.')}</p>:
              item&&<>
                <p className="font-semibold tabular-nums text-emerald-300">{t('Pending changes · {n}',{n:item.pending.toLocaleString(locale)})}</p>
                {item.trainedAt&&<p className="text-zinc-400">{t('Last full training · {time}',{time:date(item.trainedAt)})}</p>}
                {item.result&&<p className="tabular-nums text-cyan-100">{item.result.own?t('Test on your categories'):t('Recognition test')} · {item.result.correct}/{item.result.total}
                  {item.result.matched&&' · '+changeLabel(item.result.matched)}</p>}
                {item.failedAt&&<p className="text-amber-200">{t('Unfinished attempt · {time}. Changes retained.',{time:date(item.failedAt)})}</p>}
                {item.failedAt&&item.failure&&<p role="alert" className="break-words text-amber-100">
                  {t('Nothing was published and the installed model is unchanged. Your ratings and categories are kept for the next run.')}
                  <span className="mt-0.5 block text-zinc-400">{t('Reason from the trainer:')} {tText(item.failure)}</span>
                  <span className="block text-zinc-500">{t('Details: data/logs/training-<date>.log')}</span>
                </p>}
                {active===kind?<p className="text-cyan-300">{queue?.automatic?t('Automatic training in progress'):t('Training in progress')}</p>:
                  !dirty&&(!value.enabled||!value[kind]?<p>{t('Only when you start it')}</p>:
                  item.nextAt?<p className="flex items-start gap-1 text-cyan-300"><Clock3 size={14} className="mt-0.5 shrink-0"/>
                    {item.nextAt<=Date.now()?t('Queued for the next available slot'):t('Earliest start · {time}',{time:date(item.nextAt)})}</p>:
                    item.failure&&!item.trainedAt?<p className="text-zinc-400">{t('It does not start by itself again. When the cause is gone, start it with the button.')}</p>:
                    <p className="text-zinc-400">{t('Changes still needed · {n}',{n:value[kind]-item.pending})}</p>)}
              </>}
          </div>;
        })}
        {field('quietMinutes')}
        {field('intervalMinutes')}
      </div>
    </fieldset>
    <div className="my-2 flex flex-wrap gap-3">
      <ReportButton kind="maps">{t('Map training results')}</ReportButton>
      <ReportButton kind="scenery">{t('Scenery training results')}</ReportButton>
    </div>
    {dirty&&<p className="mt-2 text-amber-200">{t('Save the new settings to update the schedule.')}</p>}
    <p className="mt-2 text-zinc-300">{t('For maps your ratings and categories count, for scenery the pictures you corrected.')}</p>
    <p className="mt-1 text-zinc-400">{t('Every map and every picture counts once. A change you take back does not count any more. With 0 the model is trained only when you start it.')}</p>
    <p className="mt-1 text-zinc-400">{t('The program trains one model at a time. What you change during a training counts for the next one. After a failed training it waits at least 30 minutes.')}</p>
  </section>;
}
