import { useState } from 'react';
import { ListPlus, Plus, Search, SlidersHorizontal } from 'lucide-react';
import { EXTRA_MODES, LOW_TRAINING_CONFIDENCE, MODE_NAMES, TRAINING_MODES, type TrainingPage } from '@shared/trainingLabels';
import { locale, t, type TextKey } from '../i18n';
import { moreFilters, NO_FILTERS, ownWordOfFilters, type RatingFilters } from '../utils/ratingFilters';
import { LookHint, LookThrough } from './LookThrough';
import { OwnWordButtons } from './OwnWordChoice';
import { button, field, formatStars, modeOptions, name, starNumber, starValues } from './TrainingMapReview';

const ORDERS: [RatingFilters['order'], TextKey][] = [['', 'order_of_the_library'], ['best', 'best_first_ai'], ['weak', 'weakest_first_ai'], ['uncertain', 'most_uncertain_ratings'],
  ['useful', 'most_useful_to_rate_ctf_dm'], ['differs', 'you_and_the_ai_differ_most']];
const stars = (n: number) => n.toLocaleString(locale, { maximumFractionDigits: 2 });
const guesses = TRAINING_MODES.filter(mode => mode !== 'exclude');

/** Which maps the ratings window shows and in which order. */
export function RatingFilterBar({ page, filters, change, clear, activeId, packed, locked, manage, onManage, onList, onSameGround }: {
  page?: TrainingPage;
  filters: RatingFilters;
  change: (change: Partial<RatingFilters>) => void;
  clear: () => void;
  activeId: string | null;
  /** Maps are ticked in the library */
  packed: boolean;
  locked: boolean;
  manage: boolean;
  onManage: () => void;
  onList: () => void;
  onSameGround?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const count = moreFilters(filters), quality = page?.quality;
  const pick = <K extends keyof RatingFilters>(key: K) => (event: { target: { value: string } }) => change({ [key]: event.target.value } as Partial<RatingFilters>);
  const check = (key: 'noPrefix' | 'needsReview' | 'uncertain' | 'disagreement' | 'corrected', label: string, title?: string, disabled?: boolean) =>
    <label className="flex items-center gap-1.5" title={title}>
      <input type="checkbox" className="accent-cyan-400" checked={filters[key]} disabled={disabled && !filters[key]} onChange={event => change({ [key]: event.target.checked })}/>{label}
    </label>;
  const noModel = page?.aiState !== 'ready';
  return <>
    <div className="flex flex-wrap items-center gap-2">
      <label className={'flex min-w-48 flex-1 items-center gap-1 ' + field}>
        <Search size={14} className="shrink-0 text-zinc-500"/>
        <input aria-label={t('search_names_titles_and_sources')} placeholder={t('search_names_titles_and_sources')}
          type="search" maxLength={160} value={filters.search} className="min-w-0 flex-1 bg-transparent" onChange={pick('search')}/>
      </label>
      <select className={field} aria-label={t('map_scope')} value={filters.scope} onChange={pick('scope')}>
        <option value="results">{t('current_library_filter')}</option>
        <option value="library">{t('all_maps')}</option>
        <option value="current" disabled={!activeId}>{t('current_map')}</option>
        <option value="pack" disabled={!packed}>{t('selected_maps')}</option>
      </select>
    </div>
    <div className="flex flex-wrap items-center gap-2">
      <OwnWordButtons value={ownWordOfFilters(filters)} counts={page?.ownWords} onExcluded={excluded => change({ excluded })}
        onAnswer={(of, given) => change({ ...(of === 'stars' ? { ownStars: given ?? '' } : { ownCategory: given ?? '' }), excluded: false })}/>
      <select className={field} value={filters.category} aria-label={t('filter_by_category')} onChange={pick('category')}>
        <option value="">{t('all_categories')}</option>
        {page?.categories.map(c => <option key={c.id} value={c.id}>{name(c)}</option>)}
      </select>
      <select className={field + ' disabled:opacity-50'} aria-label={t('order_of_the_maps')} disabled={!quality?.suggested && !filters.order} value={filters.order} onChange={pick('order')}>
        {ORDERS.map(([order, title]) => <option key={order} value={order}>{t(title)}</option>)}
      </select>
      <LookThrough filters={filters} change={change} onSameGround={onSameGround}/>
      <button type="button" className={button + ' text-cyan-200'} aria-expanded={open} onClick={() => setOpen(on => !on)}><SlidersHorizontal size={13}/>
        {t(open ? 'hide_filters' : 'more_filters')}{count ? ' · ' + count : ''}
      </button>
      {(Object.keys(NO_FILTERS) as (keyof RatingFilters)[]).some(key => key !== 'scope' && filters[key] !== NO_FILTERS[key]) && <button type="button" className="px-1 text-cyan-200 hover:underline" onClick={clear}>{t('clear_filters')}</button>}
    </div>
    <LookHint filters={filters}/>
    {open && <div className="grid gap-2 rounded-lg border border-zinc-800 bg-zinc-950/40 p-2">
      <div className="flex flex-wrap items-center gap-2">
        {check('needsReview', t('needs_review'), t('maps_without_a_recognised_mode'))}
        <select className={field} value={filters.candidates} aria-label={t('to_check_in_the_whole_library')}
          onChange={event => change({ ...(event.target.value && { ...NO_FILTERS, scope: 'library' }), candidates: event.target.value as RatingFilters['candidates'] })}>
          <option value="">{t('to_check_in_the_whole_library')}</option>
          {(['rscs', ...EXTRA_MODES] as const).map(key =>
            <option key={key} value={key}>{t(MODE_NAMES[key])} · {t('to_check', { n: (key === 'rscs' ? page?.rscs : page?.additional?.[key])?.candidates ?? 0 })}</option>)}
        </select>
        <select className={field} value={filters.stars} aria-label={t('filter_by_source_rating')} onChange={pick('stars')}>
          <option value="">{t('any_rating')}</option>
          {/* Whole stars include the half above them, as in ratingMatches. */}
          {[.5, ...starValues].map(n => <option key={n} value={n}>{n >= 1 && n < 5 ? starNumber(n) + '–' + formatStars(n + .5) : formatStars(n)}</option>)}
        </select>
        <select className={field} value={filters.mode} aria-label={t('filter_by_training_mode')} onChange={pick('mode')}>
          <option value="">{t('any_mode_set_by_hand')}</option>{modeOptions}
        </select>
        <select className={field + ' disabled:opacity-50'} aria-label={t('filter_by_ai_suggestion')} value={filters.aiMode} disabled={noModel && !filters.aiMode} onChange={pick('aiMode')}>
          <option value="">{t('any_ai_suggestion')}</option>
          {guesses.map(mode => <option key={mode} value={mode}>AI · {t(MODE_NAMES[mode])}</option>)}
        </select>
        <select className={field} value={filters.suggested} aria-label={t('filter_by_automatic_detection')} onChange={pick('suggested')}>
          <option value="">{t('any_suggested_mode')}</option>
          {guesses.map(mode => <option key={mode} value={mode}>{t('automatic_mode', { mode: t(MODE_NAMES[mode]) })}</option>)}
        </select>
        {check('noPrefix', t('no_prefix_2'))}
        {check('uncertain', t('low_ai_confidence'), t('maps_without_your_category_2', { n: LOW_TRAINING_CONFIDENCE * 100 }), noModel)}
        {check('corrected', t('corrected'), t('your_category_differs_from_the_original'))}
        {check('disagreement', t('ai_disagrees'), t('maps_without_your_category'), noModel)}
        {/* A list of its own over the whole library, whatever was chosen before */}
        {(!!page?.stale || filters.stale) && <button type="button" aria-pressed={filters.stale} onClick={() => change({ ...NO_FILTERS, scope: 'library', stale: !filters.stale })}
          className={'rounded px-2 py-1 hover:underline ' + (filters.stale ? 'bg-amber-300 text-zinc-950' : 'text-amber-200')}>{t('changed_files', { n: (page?.stale ?? 0).toLocaleString(locale) })}</button>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={button} disabled={locked} onClick={onList}><ListPlus size={14}/>{t('rate_from_list')}</button>
        <button type="button" className={button} aria-expanded={manage} disabled={locked} onClick={onManage}><Plus size={14}/>{t('manage_categories')}</button>
        {quality && <details className="min-w-0 flex-1 basis-72 text-[11px] leading-relaxed text-zinc-400">
          <summary className="w-fit cursor-pointer text-cyan-200 hover:underline">{t('how_ai_predicts_your_ratings_examples', { n: quality.families })}</summary>
          <p>{t('ai_learns_from_your_stars_after_each')}</p>
          {quality.validation ? <p>
            {t('tested_on_map_families_it_did_not_know', { n: quality.validation.count, err: stars(quality.validation.error),
              base: stars(quality.validation.baseline), ok: Math.round(100 * quality.validation.withinOne / quality.validation.count) })}
            {quality.validation.error >= quality.validation.baseline && <span className="ml-1 text-amber-200">{t('the_ai_does_not_guess_better_than')}</span>}
          </p> : <p>{t('rate_at_least_20_unrelated_maps')}</p>}
          {filters.order === 'useful' && (['ctf', 'symmetric', 'trenchwars'] as const).map(key => {
            const score = quality.byMode?.[key];
            return score && <p key={key} className="tabular-nums">{t('mode_map_families_mean_error_err',
              { mode: t(MODE_NAMES[key]), n: score.count, err: stars(score.error), base: stars(score.baseline) })}</p>;
          })}
        </details>}
      </div>
    </div>}
    {page && noModel && <p className="text-[11px] leading-relaxed text-zinc-400">
      {page.aiState === 'error' ? <span className="text-amber-300">{t('ai_suggestions_are_unavailable_you_can')}</span>
        : t('give_maps_a_category_and_start')}</p>}
  </>;
}
