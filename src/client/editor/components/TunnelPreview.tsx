import { useEffect, useRef, useState } from 'react';
import { Footprints, Flag, Route } from 'lucide-react';
import type { TunnelResult } from '@shared/climbTunnel';
import type { PmsMapData } from '@shared/pmsParser';
import type { ChamberKind } from '@shared/tunnelChambers';
import type { useDraftRun } from '../useDraftRun';
import { drawTunnelPreview } from './drawTunnelPreview';
import { describeTrial } from './tunnelTrialJob';
import { locale, t } from '../../i18n';

const seconds = new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const roomNames: Record<ChamberKind, string> = {
  alcove: 'Alcove', gallery: 'Long gallery', shaft: 'Shaft', ice: 'Ice passage', rest: 'Rest landing',
};

const issues = {
  short: 'Draw a longer route between start and finish.',
  tight: 'This turn is too tight. Move a knot or reduce the tunnel width.',
  crossing: 'The route crosses itself. Move a knot to separate the passages.',
  limit: 'The tunnel is over the limits of the game. Shorten the route.',
};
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
    <canvas ref={canvas} width={900} height={435} className="block h-auto w-full" aria-label={t('Tunnel terrain preview')} />
    <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-[11px] text-zinc-300">
      <span className="inline-flex items-center gap-1"><i className="h-2 w-2 rounded-full bg-red-300" /> {t('Start')}
        <Flag size={11} className="ml-2 text-sky-300" />{t('Finish')}</span>
      <button type="button" aria-pressed={line} onClick={() => setLine(!line)} className={line ? 'text-cyan-300' : 'text-zinc-400'}><Route size={13} className="mr-1 inline" />{t('Route axis')}</button>
    </div>
    <div className="border-t border-zinc-800 px-3 py-2 space-y-1.5">
      {contextMap && (contextMap.polygons.length > 0 || contextMap.colliders.length > 0) &&
        <p className="text-[11px] text-stone-300">{t('What is already on the map is shown in beige: terrain and colliders.')}</p>}
      <div className="text-[11px] text-zinc-400">{t('{n} polygons · minimum clearance {w} u', { n: draft.polygons.length, w: draft.validation.minClearance })}</div>
      {draft.chamberReport && <details className="text-[11px] text-zinc-400">
        <summary className="cursor-pointer">{t('{n} chambers · {d} marking polygons',
          {n: draft.chamberReport.rooms.length, d: draft.chamberReport.decorations})}</summary>
        <ol className="mt-1 max-h-36 overflow-auto">{draft.chamberReport.rooms.map(r =>
          <li key={r.start} className="flex justify-between gap-2"><span>{t(roomNames[r.kind])}</span>
            <span className="tabular-nums">{Math.round(r.start)}–{Math.round(r.end)} u</span></li>)}</ol>
      </details>}
    </div>
    <section aria-label={t('Pilot run')} className="space-y-2 border-t border-zinc-800 bg-zinc-900/60 px-3 py-2.5">
      <h4 className="flex items-center gap-1.5 text-xs font-semibold text-zinc-200"><Footprints size={14} />{t('Pilot run')}</h4>
      <p role="status" className={'text-xs ' + (trial?.reached ? 'text-emerald-300' : trial || phase === 'error' || phase === 'limit' ? 'text-amber-300' : 'text-zinc-300')}>
        {phase === 'busy' ? t('Trying the moves…') : phase === 'error' ? t('The movement of the soldier could not be tried.') :
          phase === 'limit' ? t('The tunnel and the open map together are over the limits of the game.') :
          trial ? describeTrial(trial, !!contextMap && !markers) : t('The pilot has not checked this route yet.')}
      </p>
      {working ? <button type="button" onClick={run.cancel} className="text-xs text-zinc-300">{t('Cancel')}</button> :
        !trial && phase !== 'limit' && <button type="button" onClick={run.run}
          className="rounded border border-emerald-700 bg-emerald-950 px-2.5 py-1.5 text-xs font-medium text-emerald-200 hover:bg-emerald-900">
          {contextMap && !markers ? t('Check between sketch endpoints') : t('Check from start to flag')}
        </button>}
      {trial && (trial.reason === 'budget' || trial.reason === 'pilot-stalled') && !variant &&
        <button type="button" onClick={run.findVariant} disabled={phase === 'searching'}
          className="block text-left text-xs text-cyan-300 disabled:text-zinc-400">
          {phase === 'searching' ? t('Testing variant {n} of 4…', { n: Math.max(1, run.attempt) }) : t('Find a variant the pilot can finish')}
        </button>}
      {variant && <div aria-live="polite" className="text-[11px] text-zinc-300">
        {variant.trial && variant.seed !== undefined ?
          <button type="button" className="text-cyan-300 underline" onClick={() => {
            const seed = run.acceptVariant();
            if (seed !== undefined) onChooseSeed(seed);
          }}>{t('Use tested seed {seed} ({s} s)', { seed: variant.seed, s: seconds.format(variant.trial.ticks / 60) })}</button> :
          t('The pilot stopped in all {n} variants. Try moving a bend or widening the tunnel.', { n: variant.attempted })}
      </div>}
    </section>
  </div>;
}
