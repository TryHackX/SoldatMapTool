import { Crosshair, Footprints } from 'lucide-react';
import type { TunnelPoint } from '@shared/climbTunnel';
import { t } from '../../i18n';
import type { useTunnelFullRun } from '../useTunnelFullRun';
import type { TunnelTrialResult } from '../tunnelTrial';
import { TunnelRunSplits } from './TunnelRunSplits';
import { describeSectionTrial, describeTrial } from './tunnelTrialJob';

interface Props {
  knotIndex: number;
  pending?: boolean;
  full: ReturnType<typeof useTunnelFullRun>;
  onLocate: (point: TunnelPoint) => void;
  onChooseVariant?: (knot: number, point?: TunnelPoint) => void;
}

/** What the run through the tunnel gave. Its way and the place where it stopped are drawn on the map. */
export function ProjectRouteTrial({knotIndex,pending,full,onLocate,onChooseVariant}: Props) {
  const {report,busy} = full;
  const section = full.section?.knot===knotIndex ? full.section : null;
  const locate = (trial?: TunnelTrialResult) => {
    const stop = trial && !trial.reached ? trial.trace.at(-1) : undefined;
    return stop && <button type="button" onClick={()=>onLocate(stop)}
      className="inline-flex items-center gap-1.5 text-xs text-amber-200 hover:underline">
      <Crosshair size={13}/>{t('show_stopping_point_on_the_map')}</button>;
  };
  return <section aria-label={t('tunnel_pilot')} className="space-y-2 rounded-lg border border-zinc-700 bg-zinc-950/60 p-2.5">
    {pending && <p className="text-[11px] text-zinc-400">{t('the_pilot_uses_the_section_preview')}</p>}
    <div role="status" className="text-[11px] text-zinc-200">{busy ? t('trying_the_moves') :
      full.error ? t('the_movement_of_the_soldier_could_not') : report && describeTrial(report.trial,report.sketch)}</div>
    {report && <>
      {report.sketch && <p className="text-[11px] text-amber-200">{t('this_trial_runs_between_the_ends')}</p>}
      {locate(report.trial)}
    </>}
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs">
      {!report && !busy && <button type="button" onClick={full.again}
        className="inline-flex items-center gap-1.5 rounded border border-emerald-800 px-2 py-1.5 font-medium text-emerald-300">
        <Footprints size={15} aria-hidden="true"/>{t('check_the_entire_tunnel')}
      </button>}
      <button type="button" disabled={busy} onClick={()=>full.checkSection(knotIndex)}
        className="text-zinc-300 hover:text-white disabled:opacity-50">{t('check_this_section')}</button>
      {busy && <button type="button" onClick={full.cancel} className="text-zinc-300 hover:text-white">{t('cancel')}</button>}
    </div>
    {section && <div className="text-[11px] text-zinc-300">
      <p>{section.trial ? describeSectionTrial(section.trial,knotIndex) : t('the_movement_of_the_soldier_could_not')}</p>
      {locate(section.trial)}
    </div>}
    {report && <TunnelRunSplits trial={report.trial} reference={report.reference} onChooseVariant={onChooseVariant}/>}
  </section>;
}
