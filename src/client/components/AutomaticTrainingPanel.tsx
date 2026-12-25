import { Clock3 } from 'lucide-react';
import { TRAINING_BOUNDS, type AutomaticTraining, type TrainingQueue } from '@shared/courseModel';
import { locale, t, tText, type TextKey } from '../i18n';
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
const labels:Record<keyof typeof TRAINING_BOUNDS,TextKey>={
  maps:'changed_maps',scenery:'corrected_scenery_files',
  quietMinutes:'wait_after_last_edit_min',intervalMinutes:'shortest_time_between_two_trainings',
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
      {!valid&&<span className="text-rose-300">{t('enter_a_whole_number_from_min_to_max',{min,max})}</span>}
    </label>;
  }
  return <section className="rounded-lg border border-zinc-700 bg-zinc-950/60 p-3 text-xs leading-relaxed">
    <fieldset disabled={disabled} className="min-w-0 space-y-3">
      <label className="flex items-center gap-2 text-sm font-bold">
        <input type="checkbox" className="size-4 accent-emerald-500" checked={value.enabled}
          onChange={e=>update({...value,enabled:e.target.checked})}/>
        {t('train_automatically_after_corrections')}
      </label>
      {noPython&&value.enabled&&<p role="alert" className="text-amber-200">{t('no_training_starts_by_itself_now_python')}</p>}
      <div className="grid gap-3 sm:grid-cols-2">
        {(['maps','scenery'] as const).map(kind=>{
          const item=queue?.[kind];
          return <div key={kind} className="min-w-0 space-y-1 rounded-md bg-zinc-900 p-2">
            {field(kind)}
            {queue?.missing?<p className="text-amber-200">{t('trainings_wait_ratings_and_categories')}</p>:
              item?.unavailable?<p className="text-amber-200">{t('cannot_read_corrections_automatic')}</p>:
              item&&<>
                <p className="font-semibold tabular-nums text-emerald-300">{t('pending_changes',{n:item.pending.toLocaleString(locale)})}</p>
                {item.trainedAt&&<p className="text-zinc-400">{t('last_full_training_time',{time:date(item.trainedAt)})}</p>}
                {item.result&&<p className="tabular-nums text-cyan-100">{item.result.own?t('test_on_your_categories'):t('recognition_test')} · {item.result.correct}/{item.result.total}
                  {item.result.matched&&' · '+changeLabel(item.result.matched)}</p>}
                {item.failedAt&&<p className="text-amber-200">{t('unfinished_attempt_time_changes_retained',{time:date(item.failedAt)})}</p>}
                {item.failedAt&&item.failure&&<p role="alert" className="break-words text-amber-100">
                  {t('nothing_was_published_and_the_installed')}
                  <span className="mt-0.5 block text-zinc-400">{t('reason_from_the_trainer')} {tText(item.failure)}</span>
                  <span className="block text-zinc-500">{t('details_data_logs_training_date_log')}</span>
                </p>}
                {active===kind?<p className="text-cyan-300">{queue?.automatic?t('automatic_training_in_progress'):t('training_in_progress')}</p>:
                  !dirty&&(!value.enabled||!value[kind]?<p>{t('only_when_you_start_it')}</p>:
                  item.nextAt?<p className="flex items-start gap-1 text-cyan-300"><Clock3 size={14} className="mt-0.5 shrink-0"/>
                    {item.nextAt<=Date.now()?t('queued_for_the_next_available_slot'):t('earliest_start_time',{time:date(item.nextAt)})}</p>:
                    item.failure&&!item.trainedAt?<p className="text-zinc-400">{t('it_does_not_start_by_itself_again_when')}</p>:
                    <p className="text-zinc-400">{t('changes_still_needed',{n:value[kind]-item.pending})}</p>)}
              </>}
          </div>;
        })}
        {field('quietMinutes')}
        {field('intervalMinutes')}
      </div>
    </fieldset>
    <div className="my-2 flex flex-wrap gap-3">
      <ReportButton kind="maps">{t('map_training_results')}</ReportButton>
      <ReportButton kind="scenery">{t('scenery_training_results')}</ReportButton>
    </div>
    {dirty&&<p className="mt-2 text-amber-200">{t('save_the_new_settings_to_update')}</p>}
    <p className="mt-2 text-zinc-300">{t('for_maps_your_ratings_and_categories')}</p>
    <p className="mt-1 text-zinc-400">{t('every_map_and_every_picture_counts_once')}</p>
    <p className="mt-1 text-zinc-400">{t('the_program_trains_one_model_at_a_time')}</p>
  </section>;
}
