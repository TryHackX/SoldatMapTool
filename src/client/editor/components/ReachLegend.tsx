import { Loader2, X } from 'lucide-react';
import { t } from '../../i18n';
import { REACH_COLOURS, type ReachView } from '../useReach';
import type { EditorValidationIssueUI } from './EditorRightDock';

/** What the colours of the view mean, and what the search says about the flags */
export function ReachLegend({ reach, hints, certain, flags }: {
  reach: ReachView;
  hints: readonly EditorValidationIssueUI[];
  /** False on climbs: a place without colour may still be reached there */
  certain: boolean;
  flags: boolean;
}) {
  const { picture, from, picking, pending, failed } = reach, noStarts = !!picture && !picture.teams.length;
  const both = !!picture?.teams.some((team) => team.everybody);
  const choice = (chosen: boolean) => `flex-1 rounded border px-2 py-1 cursor-pointer ${chosen ? 'border-cyan-500 bg-cyan-500/20 text-cyan-100' : 'border-zinc-700 text-zinc-300 hover:bg-zinc-800'}`;
  const kinds = both ? [[REACH_COLOURS[2], t('Reachable')]] : [[REACH_COLOURS[0], t('Only Alpha')], [REACH_COLOURS[1], t('Only Bravo')], [REACH_COLOURS[2], t('Both teams')]];
  return (
    <section data-map-ui aria-label={t('Where a soldier can get to')} className="absolute top-3 left-3 z-10 w-72 max-w-[calc(100%-1.5rem)] space-y-2 rounded-lg border border-zinc-700 bg-zinc-900/95 p-2.5 text-xs text-zinc-200 shadow-xl cursor-default">
      <div className="flex items-center gap-2 font-semibold">
        <span className="flex-1">{t('Where a soldier can get to')}</span>
        {pending && <Loader2 role="status" aria-label={t('Calculating…')} className="w-3.5 h-3.5 animate-spin text-cyan-300" />}
        <button type="button" onClick={reach.toggle} aria-label={t('Close')} title={t('Close')} className="rounded p-0.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 cursor-pointer"><X className="w-3.5 h-3.5" /></button>
      </div>
      <div className="flex gap-1.5">
        <button type="button" aria-pressed={!from && !picking} onClick={reach.fromAllStarts} className={choice(!from && !picking)}>{t('From all starts')}</button>
        <button type="button" aria-pressed={!!from || picking} onClick={() => reach.setPicking(true)} title={t('Click a place on the map, and the colour shows how far a soldier gets from there')} className={choice(!!from || picking)}>{t('From a point')}</button>
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-zinc-300">
        {kinds.map(([colour, name]) => <span key={name} className="flex items-center gap-1.5"><span aria-hidden className="h-2.5 w-2.5 rounded-sm" style={{ background: colour }} />{name}</span>)}
      </div>
      <div aria-live="polite" className="space-y-1 leading-snug empty:hidden">
        {picking ? <p className="text-cyan-200">{t('Click a place on the map.')}</p>
          : failed ? <p className="text-amber-200">{t('This could not be calculated.')}</p>
          : noStarts ? <p className="text-zinc-300">{t('The map has no start yet. Place one, or choose a point.')}</p>
          : picture && !pending && <>
              {!from && hints.map((hint) => <p key={hint.id} className="text-amber-200">{hint.message}</p>)}
              {!from && !hints.length && flags && picture.complete && certain && <p className="text-emerald-200">{t('Every flag can be reached.')}</p>}
              {!certain ? <p className="text-zinc-400">{t('What is coloured can be reached. Without jets good players get further than this, so other places may be reachable too.')}</p>
                : !picture.complete && <p className="text-zinc-400">{t('The map is too large to look at everything, so other places may be reachable too.')}</p>}
            </>}
      </div>
    </section>
  );
}
