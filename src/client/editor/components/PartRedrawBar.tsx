import { Check, Lasso, Scan, Sparkles, X } from 'lucide-react';
import { SOLDAT_MAP_LIMITS } from '@shared/pmsParser';
import { locale, t, tp } from '../../i18n';
import type { PartFacts } from '../partJoin';
import { AT_ONCE, type PartDetail, type PartKeep, type PartRedraw } from '../usePartRedraw';
import { MapAiJobState } from './MapAiJobState';

const BUTTON = 'flex items-center justify-center gap-1 rounded border border-zinc-700 px-2 py-1 hover:bg-zinc-800 disabled:opacity-40 cursor-pointer disabled:cursor-default';
const choice = (chosen: boolean) => 'rounded px-2 py-1 cursor-pointer disabled:opacity-40 disabled:cursor-default ' + (chosen ? 'bg-cyan-500/15 font-semibold text-cyan-200 ring-1 ring-cyan-500/40' : 'text-zinc-300 hover:bg-zinc-800');
/** With less room than this the outlines may come out coarse, or some ground may not fit. */
const TIGHT = 400;

function problemText({ problem, groups = [] }: PartFacts): string {
  switch (problem) {
    case undefined: return '';
    case 'empty-map': return t('the_map_has_no_terrain_yet_draw_some');
    case 'large-map': return t('this_map_is_too_large_for_the_map_ai');
    case 'small': return t('the_frame_is_too_small_make_it_larger');
    case 'outside': return t('the_frame_lies_beside_the_map');
    case 'locked': return t('the_polygons_are_locked_unlock_them');
    case 'locked-group': return t('ground_in_this_part_belongs_to_a_locked', { groups: groups.join(', ') });
    case 'across': return t('both_halves_are_edited_together_so');
    case 'full': return t('the_game_allows_polygons_in_a_map', { n: SOLDAT_MAP_LIMITS.maxPolys.toLocaleString(locale) });
  }
}

/** "Draw a part again", over the map: the frame, the settings, and the proposals to look at */
export function PartRedrawBar({ part: p }: { part: PartRedraw }) {
  const { job, facts, framing, proposals, at } = p, drawn = proposals.length > 0, problem = facts ? problemText(facts) : '';
  const ready = !job.problem && !job.checking && !!p.mode && !!p.frame && !!facts && !facts.problem && !job.running;
  const keeps: [PartKeep, string, string][] = [
    [0, t('anew'), t('nothing_of_the_present_ground_is_kept')], [0.1, t('similar'), t('the_broad_shapes_stay')], [0.3, t('near'), t('the_outlines_stay_only_details_change')],
  ];
  const details: [PartDetail, string, string][] = [
    ['hand', t('few_polygons'), t('simple_outlines_that_are_easy_to_edit')], ['normal', t('finer_outlines'), t('rounder_shapes_with_two_to_three_times')],
  ];
  return (
    <section data-map-ui aria-label={t('draw_a_part_again')}
      // A setting or a drawing that was just clicked has no use for Enter: it means the drawing
      onKeyDown={(e) => { if (e.key === 'Enter' && (e.target as HTMLElement).hasAttribute('aria-pressed')) { e.preventDefault(); p.go(); } }}
      className="absolute top-3 left-1/2 z-10 w-[36rem] max-w-[calc(100%-1.5rem)] -translate-x-1/2 space-y-2 rounded-lg border border-zinc-700 bg-zinc-900/95 p-2.5 text-xs text-zinc-200 shadow-xl cursor-default">
      <div className="flex items-center gap-2">
        <h3 className="flex flex-1 items-center gap-1.5 font-semibold text-cyan-100"><Sparkles aria-hidden className="h-3.5 w-3.5" />{t('draw_a_part_again')}</h3>
        {framing && <div role="group" aria-label={t('how_to_outline_the_part')} className="flex gap-1">
          <button type="button" aria-pressed={!p.freehand} onClick={() => p.setFreehand(false)} className={choice(!p.freehand) + ' flex items-center gap-1'}><Scan aria-hidden className="h-3.5 w-3.5" />{t('frame')}</button>
          <button type="button" aria-pressed={p.freehand} onClick={() => p.setFreehand(true)} className={choice(p.freehand) + ' flex items-center gap-1'}><Lasso aria-hidden className="h-3.5 w-3.5" />{t('freehand')}</button>
        </div>}
        {drawn && <button type="button" onClick={p.again} title={t('drops_these_drawings_and_lets')} className={BUTTON}><Scan aria-hidden className="h-3.5 w-3.5" />{t('another_part')}</button>}
        <button type="button" onClick={p.close} aria-label={t('close')} title={t('close_escape')} className="rounded p-0.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 cursor-pointer"><X aria-hidden className="h-3.5 w-3.5" /></button>
      </div>

      {framing && <p className="leading-snug text-zinc-400">{!p.frame ? (p.freehand ? t('hold_the_button_and_draw_around_the_part') : t('drag_a_frame_over_the_part'))
        : t('drag_the_frame_to_move')}</p>}
      {problem && <p role="alert" className="leading-snug text-amber-200">{problem}</p>}
      {facts && !facts.problem && !drawn && <>
        {facts.room < TIGHT && <p className="leading-snug text-amber-200">{tp(facts.room, 'the_game_allows_only_more_polygons', { n: facts.room.toLocaleString(locale) })}</p>}
        {facts.noColliders && <p className="leading-snug text-amber-200">{t('the_map_has_as_many_colliders')}</p>}
        {facts.hidden > 0 && <p className="leading-snug text-zinc-300">{tp(facts.hidden, 'hidden_things_in_this_part_are_drawn')}</p>}
      </>}

      {!job.running && <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
        <div role="group" aria-label={t('how_close_to_the_present_ground')} title={t('how_close_to_the_present_ground')} className="flex items-center gap-1">
          <span className="mr-1 text-zinc-400">{t('how_close')}</span>
          {keeps.map(([keep, name, hint]) => <button key={keep} type="button" aria-pressed={p.keep === keep} title={hint} onClick={() => p.setKeep(keep)} className={choice(p.keep === keep)}>{name}</button>)}
        </div>
        <div role="group" aria-label={t('outlines')} className="flex items-center gap-1">
          <span className="mr-1 text-zinc-400">{t('outlines')}</span>
          {details.map(([detail, name, hint]) => <button key={detail} type="button" aria-pressed={p.detail === detail} title={hint} onClick={() => p.setDetail(detail)} className={choice(p.detail === detail)}>{name}</button>)}
        </div>
      </div>}
      <MapAiJobState job={job} about={t('a_drawing_usually_takes_10_to_40_seconds')} step={t('drawing_of_total', { n: p.step, total: AT_ONCE })} />

      {p.joining && <p role="status" className="text-zinc-400">{t('putting_the_drawing_into_the_map')}</p>}
      {p.failed && <p role="alert" className="text-red-300">{t('this_drawing_could_not_be_put')}</p>}
      {p.outdated && <p role="alert" className="leading-snug text-amber-200">{t('you_changed_the_map_after_this_was_drawn')}</p>}
      {p.unfit > 0 && <div role="alert" className="flex flex-wrap items-center gap-2 leading-snug text-amber-200">
        <p className="min-w-0 flex-1">{tp(p.unfit, 'polygons_of_this_drawing_are_over')}
          {p.detail === 'hand' && ' ' + t('choose_a_smaller_part_or_delete_polygons')}</p>
        {p.detail === 'normal' && <button type="button" onClick={() => p.setDetail('hand')} className={BUTTON + ' text-zinc-100'}>{t('few_polygons')}</button>}
      </div>}

      <div className="flex flex-wrap items-center gap-1">
        {(!drawn || p.mode === 'rscs') && <p className={'text-[11px] leading-snug ' + (drawn ? 'w-full ' : 'min-w-0 flex-1 ') + (p.mode === 'rscs' ? 'text-amber-200' : 'text-zinc-500')}>{t('meant_for_natural_ground_walls')}</p>}
        {drawn && <div role="group" aria-label={t('what_the_map_shows')} className="flex min-w-0 flex-wrap items-center gap-1">
          {[t('as_it_is'), ...proposals.map((_, i) => String(i + 1))].map((name, i) => (
            <button key={i} type="button" aria-pressed={at === i} aria-label={i ? t('drawing', { n: i }) : name} title={i < 10 ? t('key_key', { key: i }) : undefined} onClick={() => p.look(i)}
              className={choice(at === i) + ' min-w-7 border border-zinc-700'}>{name}</button>
          ))}
        </div>}
        <div className="ml-auto flex items-center gap-1.5">
          {!job.running && <button type="button" disabled={!ready} onClick={() => void p.draw()} title={drawn ? undefined : t('draws_three_proposals_enter')}
            className={drawn ? BUTTON : 'flex items-center gap-1 rounded bg-cyan-600 px-2.5 py-1 font-semibold text-white hover:bg-cyan-500 disabled:opacity-40 cursor-pointer disabled:cursor-default'}>
            <Sparkles aria-hidden className="h-3.5 w-3.5" />{drawn ? t('three_more') : t('draw_three')}</button>}
          {drawn && <button type="button" disabled={!p.shown} onClick={p.take} title={t('puts_it_on_the_map_enter')}
            className="flex items-center gap-1 rounded bg-emerald-600 px-2.5 py-1 font-semibold text-white hover:bg-emerald-500 disabled:opacity-40 cursor-pointer disabled:cursor-default"><Check aria-hidden className="h-3.5 w-3.5" />{t('take_this_one')}</button>}
        </div>
      </div>
    </section>
  );
}
