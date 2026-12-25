import { useEffect, useRef, useState } from 'react';
import { Footprints, Flag, Route } from 'lucide-react';
import type { TunnelResult } from '@shared/climbTunnel';
import type { PmsMapData } from '@shared/pmsParser';
import type { ChamberKind } from '@shared/tunnelChambers';
import type { useDraftRun } from '../useDraftRun';
import { drawTunnelPreview } from './drawTunnelPreview';
import { describeTrial } from './tunnelTrialJob';
import { locale, t, type TextKey } from '../../i18n';

const seconds = new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const roomNames: Record<ChamberKind, TextKey> = {
  alcove: 'alcove', gallery: 'long_gallery', shaft: 'shaft', ice: 'ice_passage', rest: 'rest_landing',
};

const issues = {
  short: 'draw_a_longer_route_between_start',
  tight: 'this_turn_is_too_tight_move_a_knot',
  crossing: 'the_route_crosses_itself_move_a_knot',
  limit: 'the_tunnel_is_over_the_limits',
} as const satisfies Record<string, TextKey>;
interface PreviewProps {
  draft: TunnelResult;
  run: ReturnType<typeof useDraftRun>;
  contextMap?: PmsMapData;
  markers: boolean;
  onChooseSeed: (seed: number) => void;
}

export function TunnelPreview({ draft, run, contextMap, markers, onChooseSeed }: PreviewProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [line, setLine] = useState(false);
  const { trial, phase, variant } = run;
  const working = phase === 'busy' || phase === 'searching';
  useEffect(() => { if (canvas.current) drawTunnelPreview(canvas.current, draft, line, trial, contextMap); }, [draft, line, trial, contextMap]);
  if (!draft.validation.ok) return <p role="status" className="rounded-lg border border-amber-700/60 bg-amber-950/40 p-3 text-xs text-amber-200">
    {t(issues[draft.validation.reason ?? 'tight'])}</p>;
  return <div className="overflow-hidden rounded-lg border border-zinc-700 bg-zinc-950">
    <canvas ref={canvas} width={900} height={435} className="block h-auto w-full" aria-label={t('tunnel_terrain_preview')} />
    <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-[11px] text-zinc-300">
      <span className="inline-flex items-center gap-1"><i className="h-2 w-2 rounded-full bg-red-300" /> {t('start')}
        <Flag size={11} className="ml-2 text-sky-300" />{t('finish')}</span>
      <button type="button" aria-pressed={line} onClick={() => setLine(!line)} className={line ? 'text-cyan-300' : 'text-zinc-400'}><Route size={13} className="mr-1 inline" />{t('route_axis')}</button>
    </div>
    <div className="border-t border-zinc-800 px-3 py-2 space-y-1.5">
      {contextMap && (contextMap.polygons.length > 0 || contextMap.colliders.length > 0) &&
        <p className="text-[11px] text-stone-300">{t('what_is_already_on_the_map_is_shown')}</p>}
      <div className="text-[11px] text-zinc-400">{t('polygons_minimum_clearance_w_u', { n: draft.polygons.length, w: draft.validation.minClearance })}</div>
      {draft.chamberReport && <details className="text-[11px] text-zinc-400">
        <summary className="cursor-pointer">{t('chambers_d_marking_polygons',
          {n: draft.chamberReport.rooms.length, d: draft.chamberReport.decorations})}</summary>
        <ol className="mt-1 max-h-36 overflow-auto">{draft.chamberReport.rooms.map(r =>
          <li key={r.start} className="flex justify-between gap-2"><span>{t(roomNames[r.kind])}</span>
            <span className="tabular-nums">{Math.round(r.start)}–{Math.round(r.end)} u</span></li>)}</ol>
      </details>}
    </div>
    <section aria-label={t('pilot_run')} className="space-y-2 border-t border-zinc-800 bg-zinc-900/60 px-3 py-2.5">
      <h4 className="flex items-center gap-1.5 text-xs font-semibold text-zinc-200"><Footprints size={14} />{t('pilot_run')}</h4>
      <p role="status" className={'text-xs ' + (trial?.reached ? 'text-emerald-300' : trial || phase === 'error' || phase === 'limit' ? 'text-amber-300' : 'text-zinc-300')}>
        {phase === 'busy' ? t('trying_the_moves') : phase === 'error' ? t('the_movement_of_the_soldier_could_not') :
          phase === 'limit' ? t('the_tunnel_and_the_open_map_together') :
          trial ? describeTrial(trial, !!contextMap && !markers) : t('the_pilot_has_not_checked_this_route_yet')}
      </p>
      {working ? <button type="button" onClick={run.cancel} className="text-xs text-zinc-300">{t('cancel')}</button> :
        !trial && phase !== 'limit' && <button type="button" onClick={run.run}
          className="rounded border border-emerald-700 bg-emerald-950 px-2.5 py-1.5 text-xs font-medium text-emerald-200 hover:bg-emerald-900">
          {contextMap && !markers ? t('check_between_sketch_endpoints') : t('check_from_start_to_flag')}
        </button>}
      {trial && (trial.reason === 'budget' || trial.reason === 'pilot-stalled') && !variant &&
        <button type="button" onClick={run.findVariant} disabled={phase === 'searching'}
          className="block text-left text-xs text-cyan-300 disabled:text-zinc-400">
          {phase === 'searching' ? t('testing_variant_of_4', { n: Math.max(1, run.attempt) }) : t('find_a_variant_the_pilot_can_finish')}
        </button>}
      {variant && <div aria-live="polite" className="text-[11px] text-zinc-300">
        {variant.trial && variant.seed !== undefined ?
          <button type="button" className="text-cyan-300 underline" onClick={() => {
            const seed = run.acceptVariant();
            if (seed !== undefined) onChooseSeed(seed);
          }}>{t('use_tested_seed_seed_s_s', { seed: variant.seed, s: seconds.format(variant.trial.ticks / 60) })}</button> :
          t('the_pilot_stopped_in_all_variants_try', { n: variant.attempted })}
      </div>}
    </section>
  </div>;
}
