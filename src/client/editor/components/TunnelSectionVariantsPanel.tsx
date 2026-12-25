import { useEffect, useId, useRef, useState } from 'react';
import { Check, CircleHelp, CircleX, Dice5, LoaderCircle, Play } from 'lucide-react';
import type { PmsMapData } from '@shared/pmsParser';
import type { TunnelProject } from '@shared/tunnelProject';
import { locale, t, type TextKey } from '../../i18n';
import { startSectionVariantTrials, type SectionVariantReport } from '../sectionVariantTrials';
import type { TunnelTrialResult } from '../tunnelTrial';
import { MAX_SEED, randomSeed } from './TunnelControls';

interface Props {
  map: PmsMapData;
  project: TunnelProject;
  knotIndex: number;
  locked: boolean;
  selected: SectionVariantReport | null;
  fromSplit?: boolean;
  onPreview: (variant: SectionVariantReport | null) => void;
  onApply: (variant: SectionVariantReport) => void;
  onClose: () => void;
}

interface Batch {
  phase: 'running' | 'complete' | 'stopped' | 'error';
  baseline?: TunnelTrialResult;
  candidates: SectionVariantReport[];
}

const styles = {
  chamber: 'chamber', pinch: 'pinch', step: 'stepped_landing', spring: 'spring_landing',
} as const satisfies Record<string, TextKey>;
const rejections = {
  clearance: 'too_little_clearance', manual: 'terrain_changed_by_hand',
  neighbour: 'would_cut_into_another_passage', unchanged: 'same_geometry', invalid: 'faulty_shapes',
  'no-landing': 'no_editable_landing',
} as const satisfies Record<string, TextKey>;
const field = 'mt-1 block w-full rounded-md border border-zinc-700 bg-zinc-950 px-2 py-1.5 text-xs text-zinc-100 focus:border-cyan-400 disabled:opacity-50';
const secondary = 'rounded-md border border-zinc-700 px-2 py-1.5 text-zinc-200 hover:bg-zinc-800 disabled:opacity-40';
const time = new Intl.NumberFormat(locale, {minimumFractionDigits:2, maximumFractionDigits:2});
const number = new Intl.NumberFormat(locale, {maximumFractionDigits:2});

function centiseconds(trial?: TunnelTrialResult) {
  if (trial?.reached && typeof trial.sectionTicks === 'number' && trial.sectionTicks > 0) return Math.round(trial.sectionTicks * 100 / 60);
}

function differences(report: SectionVariantReport, project: TunnelProject, knotIndex: number) {
  const change = report.change, original = project.sections[knotIndex - 1];
  const width = (change.widthOffset ?? original.widthOffset ?? 0) - (original.widthOffset ?? 0);
  const lift = (change.landingHeight ?? original.landingHeight) - original.landingHeight;
  const bend = change.point && Math.hypot(change.point.x - project.knots[knotIndex].x, change.point.y - project.knots[knotIndex].y);
  const signed = (v: number) => (v > 0 ? '+' : '') + number.format(v);
  const values: string[] = [];
  if (width) values.push(t('width_delta', {delta:signed(width)}));
  if (lift) values.push(t('landing_delta', {delta:signed(lift)}));
  if (bend) values.push(t('bend_shift', {n:number.format(bend)}));
  if (change.bounce !== undefined && change.bounce !== original.bounce) {
    values.push(change.bounce ? t('bounce_2',{n:number.format(change.bounce)}) :
      change.bounce === null ? t('generated_material') : t('normal_ground'));
  }
  return values.join(' · ');
}

function trialStatus(trial?: TunnelTrialResult) {
  if (!trial) return t('awaiting_trial');
  if (trial.reached) return t('pilot_passed');
  if (trial.reason === 'budget') return t('unconfirmed_search_limit');
  if (trial.reason === 'no-run-up') return t('unconfirmed_no_safe_start');
  if (trial.reason === 'invalid-route' || trial.reason === 'missing-spawn' || trial.reason === 'missing-flag') return t('no_valid_trial');
  return t('unconfirmed_pilot_stopped');
}

interface ResultRowProps {
  name: string;
  group: string;
  current: boolean;
  trial?: TunnelTrialResult;
  rejection?: SectionVariantReport['reason'];
  summary?: string;
  referenceTime?: number;
  fastest?: boolean;
  onSelect: () => void;
}

function ResultRow({name,group,current,trial,rejection,summary,referenceTime,fastest,onSelect}: ResultRowProps) {
  const description = useId();
  const elapsed = centiseconds(trial);
  const delta = elapsed !== undefined && referenceTime !== undefined ? elapsed - referenceTime : undefined;
  const Icon = rejection ? CircleX : trial?.reached ? Check : CircleHelp;
  return <label className={'block rounded-md border px-2.5 py-2 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-cyan-300 ' +
    (rejection ? 'border-zinc-800 text-zinc-400' : current ? 'cursor-pointer border-cyan-500 bg-cyan-950/40' : 'cursor-pointer border-zinc-700 bg-zinc-950/60 hover:border-zinc-500')}>
    <input type="radio" name={group} aria-label={name}
      aria-describedby={[description, elapsed !== undefined ? description+'-time' : '', summary ? description+'-details' : ''].filter(Boolean).join(' ')} checked={current}
      disabled={!!rejection} onChange={onSelect} className="sr-only"/>
    <span className="flex items-start justify-between gap-1.5">
      <span className="min-w-0">
        <span className="flex items-center gap-1.5 font-semibold">
          <span aria-hidden="true" className={'h-2 w-2 shrink-0 rounded-full border ' + (current ? 'border-cyan-300 bg-cyan-300' : 'border-zinc-600')}/>
          {name}
        </span>
        <span id={description} className={'mt-0.5 flex items-start gap-1 text-[11px] ' + (rejection || !trial?.reached ? 'text-amber-200' : 'text-emerald-300')}>
          <Icon size={12} className="mt-0.5 shrink-0" aria-hidden="true"/>
          {rejection ? t(rejections[rejection]) : trialStatus(trial)}
        </span>
      </span>
      {elapsed !== undefined && <span id={description+'-time'} className="shrink-0 text-right font-mono tabular-nums">
        {fastest && <span className="block text-[10px] font-sans text-emerald-300">{t('fastest_variant')}</span>}
        <span className="text-zinc-100">{t('s_s', {s:time.format(elapsed / 100)})}</span>
        {delta !== undefined && <span className="block text-[10px] text-zinc-400" title={t('difference_from_current_section')}>
          {delta ? t('s_s', {s:(delta > 0 ? '+' : '−') + time.format(Math.abs(delta) / 100)}) : t('same_time')}
        </span>}
      </span>}
    </span>
    {summary && <span id={description+'-details'} className="mt-1 block text-[11px] leading-snug text-zinc-400">{summary}</span>}
  </label>;
}

export function TunnelSectionVariantsPanel({map,project,knotIndex,locked,selected,fromSplit,onPreview,onApply,onClose}: Props) {
  const [count,setCount] = useState(4);
  const [seed,setSeed] = useState(() => String(randomSeed()));
  const [batch,setBatch] = useState<Batch | null>(null);
  const job = useRef<Worker | null>(null);
  const generation = useRef(0);
  const group = useId();
  const working = batch?.phase === 'running';
  const validSeed = /^\d+$/.test(seed) && Number(seed) <= MAX_SEED;

  useEffect(() => {
    if (fromSplit) run(Number(seed));
    else setBatch(null);
    return () => { generation.current++; job.current?.terminate(); job.current = null; };
  }, [map,project,knotIndex,fromSplit]);

  function stop() {
    generation.current++;
    job.current?.terminate();
    job.current = null;
    setBatch(prev => prev && {...prev,phase:'stopped'});
  }

  function run(batchSeed: number) {
    if (job.current || !Number.isInteger(batchSeed) || batchSeed < 0 || batchSeed > MAX_SEED) return;
    const token = ++generation.current;
    onPreview(null);
    setBatch({phase:'running',candidates:[]});
    function fail() {
      if (token !== generation.current) return;
      job.current = null;
      setBatch(prev => prev && {...prev,phase:'error'});
    }
    try {
      job.current = startSectionVariantTrials({map,project,knotIndex,seed:batchSeed,count}, event => {
        if (token !== generation.current) return;
        if (event.kind === 'baseline') setBatch(prev => prev && {...prev,baseline:event.trial});
        else if (event.kind === 'candidate') setBatch(prev => prev && {...prev,candidates:[...prev.candidates,event.candidate]});
        else if (event.kind === 'done') {
          job.current = null;
          setBatch(prev => prev && {...prev,phase:'complete'});
        }
      }, fail);
    } catch { fail(); }
  }

  function clearResults() {
    setBatch(null);
    onPreview(null);
  }

  function reroll() {
    const next = randomSeed();
    const distinct = next === Number(seed) ? (next + 1) & MAX_SEED : next;
    setSeed(String(distinct));
    run(distinct);
  }

  const selectedResult = selected && batch?.candidates.find(item => item === selected);
  const times = batch?.candidates.map(item => centiseconds(item.trial)).filter((v): v is number => v !== undefined) ?? [];
  const best = batch?.phase === 'complete' && times.length > 1 ? Math.min(...times) : undefined;
  return <section aria-label={t('compare_section_variants')} className="space-y-3 text-xs text-zinc-200">
    {fromSplit && <h3 className="text-sm font-semibold text-cyan-200">{t('variants_for_section',{n:knotIndex})}</h3>}
    <p className="text-[11px] leading-relaxed text-zinc-400">{t('the_pilot_times_each_section_between')}</p>
    <form className="space-y-2" onSubmit={event => { event.preventDefault(); if (validSeed) run(Number(seed)); }}>
      <div className="grid grid-cols-[minmax(4rem,0.7fr)_minmax(0,1fr)] gap-2">
        <label>{t('variant_count')}
          <select value={count} className={field} disabled={working} onChange={e=>{setCount(Number(e.target.value)); clearResults();}}>
            {[2,3,4].map(n=><option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        <label>{t('seed')}
          <input type="number" min={0} max={MAX_SEED} step={1} value={seed} className={field+' font-mono'} disabled={working}
            onChange={e=>{setSeed(e.target.value); clearResults();}}/>
        </label>
      </div>
      <div className="flex flex-wrap gap-1.5">
        <button type="submit" disabled={working || !validSeed} className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-md bg-cyan-400 px-2 py-2 font-semibold text-zinc-950 hover:bg-cyan-300 disabled:bg-zinc-800 disabled:text-zinc-500">
          {working ? <LoaderCircle size={13} aria-hidden="true" className="animate-spin"/> : <Play size={13} aria-hidden="true"/>}
          {working ? t('testing_variants') : t('generate_and_test')}
        </button>
        {working
          ? <button type="button" className={secondary} onClick={stop}>{t('stop_trials')}</button>
          : <button type="button" className={secondary+' inline-flex items-center gap-1'} onClick={reroll}
              title={t('generate_and_test_with_a_new_seed')}><Dice5 size={14} aria-hidden="true"/>{t('try_others')}</button>}
      </div>
    </form>
    {batch && <>
      <div role="status" aria-live="polite" className="text-[11px] text-zinc-400">
        {working ? t('tested_of_total_variants',{n:batch.candidates.length,total:count})
          : batch.phase==='error' ? t('the_trials_could_not_be_finished_you_can')
          : batch.phase==='stopped' ? t('trials_stopped_completed_results')
          : t('choose_a_result_to_preview_its_terrain')}
      </div>
      {(batch.baseline || batch.candidates.length > 0) && <fieldset className="min-w-0 space-y-1.5">
        <legend className="sr-only">{t('choose_a_section_preview')}</legend>
        {batch.baseline && <ResultRow name={t('current_section')} group={group} current={!selectedResult} trial={batch.baseline} onSelect={()=>onPreview(null)}/>}
        {batch.candidates.map(item => <ResultRow key={item.style} name={t(styles[item.style])} group={group}
          current={item === selectedResult} trial={item.trial} rejection={item.reason} referenceTime={centiseconds(batch.baseline)}
          fastest={best !== undefined && centiseconds(item.trial) === best}
          summary={differences(item,project,knotIndex)} onSelect={()=>onPreview(item)}/>)}
      </fieldset>}
    </>}
    {locked && <p className="text-[11px] text-amber-200">{t('unlock_polygons_to_rebuild_this_section')}</p>}
    <div className="sticky bottom-0 flex gap-2 bg-zinc-900 py-1">
      <button type="button" className={secondary} onClick={onClose}>{fromSplit ? t('back_to_splits') : t('back_to_editing')}</button>
      <button type="button" disabled={locked || !selectedResult || !!selectedResult.reason}
        onClick={()=>{if (!locked && selectedResult && !selectedResult.reason) onApply(selectedResult);}}
        className="flex-1 rounded-md bg-cyan-400 px-2 py-2 font-semibold text-zinc-950 hover:bg-cyan-300 disabled:bg-zinc-800 disabled:text-zinc-500">
        {t('apply_selected_variant')}
      </button>
    </div>
  </section>;
}
