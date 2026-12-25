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
  const kinds = both ? [[REACH_COLOURS[2], t('reachable')]] : [[REACH_COLOURS[0], t('only_alpha')], [REACH_COLOURS[1], t('only_bravo')], [REACH_COLOURS[2], t('both_teams')]];
  return (
    <section data-map-ui aria-label={t('where_a_soldier_can_get_to')} className="absolute top-3 left-3 z-10 w-72 max-w-[calc(100%-1.5rem)] space-y-2 rounded-lg border border-zinc-700 bg-zinc-900/95 p-2.5 text-xs text-zinc-200 shadow-xl cursor-default">
      <div className="flex items-center gap-2 font-semibold">
        <span className="flex-1">{t('where_a_soldier_can_get_to')}</span>
        {pending && <Loader2 role="status" aria-label={t('calculating')} className="w-3.5 h-3.5 animate-spin text-cyan-300" />}
        <button type="button" onClick={reach.toggle} aria-label={t('close')} title={t('close')} className="rounded p-0.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 cursor-pointer"><X className="w-3.5 h-3.5" /></button>
      </div>
      <div className="flex gap-1.5">
        <button type="button" aria-pressed={!from && !picking} onClick={reach.fromAllStarts} className={choice(!from && !picking)}>{t('from_all_starts')}</button>
        <button type="button" aria-pressed={!!from || picking} onClick={() => reach.setPicking(true)} title={t('click_a_place_on_the_map_and_the_colour')} className={choice(!!from || picking)}>{t('from_a_point')}</button>
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-zinc-300">
        {kinds.map(([colour, name]) => <span key={name} className="flex items-center gap-1.5"><span aria-hidden className="h-2.5 w-2.5 rounded-sm" style={{ background: colour }} />{name}</span>)}
      </div>
      <div aria-live="polite" className="space-y-1 leading-snug empty:hidden">
        {picking ? <p className="text-cyan-200">{t('click_a_place_on_the_map')}</p>
          : failed ? <p className="text-amber-200">{t('this_could_not_be_calculated')}</p>
          : noStarts ? <p className="text-zinc-300">{t('the_map_has_no_start_yet_place_one')}</p>
          : picture && !pending && <>
              {!from && hints.map((hint) => <p key={hint.id} className="text-amber-200">{hint.message}</p>)}
              {!from && !hints.length && flags && picture.complete && certain && <p className="text-emerald-200">{t('every_flag_can_be_reached')}</p>}
              {!certain ? <p className="text-zinc-400">{t('what_is_coloured_can_be_reached_without')}</p>
                : !picture.complete && <p className="text-zinc-400">{t('the_map_is_too_large_to_look')}</p>}
            </>}
      </div>
    </section>
  );
}
