import { useState } from 'react';
import { ListPlus, Plus, Search, SlidersHorizontal } from 'lucide-react';
import { EXTRA_MODES, LOW_TRAINING_CONFIDENCE, TRAINING_MODES, type TrainingPage } from '@shared/trainingLabels';
import { locale, t } from '../i18n';
import { modes } from '../utils/modeNames';
import { moreFilters, NO_FILTERS, type RatingFilters } from '../utils/ratingFilters';
import { button, field, formatStars, modeOptions, name, starNumber, starValues } from './TrainingMapReview';

const SHOWN: [RatingFilters['show'], string][] = [['', 'All maps'], ['unrated', 'Unrated'], ['rated', 'Rated maps'], ['uncategorised', 'Without my category'], ['excluded', 'Excluded maps']];
const ORDERS: [RatingFilters['order'], string][] = [['', 'Order of the library'], ['best', 'Best first · AI'], ['weak', 'Weakest first · AI'], ['uncertain', 'Most uncertain ratings'],
  ['useful', 'Most useful to rate · CTF, DM and Trenchwars'], ['differs', 'You and the AI differ most']];
const stars = (n: number) => n.toLocaleString(locale, { maximumFractionDigits: 2 });
const guesses = TRAINING_MODES.filter(mode => mode !== 'exclude');

/** Which maps the ratings window shows and in which order. */
export function RatingFilterBar({ page, filters, change, clear, activeId, packed, locked, manage, onManage, onList }: {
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
}) {
  const [open, setOpen] = useState(false);
  const count = moreFilters(filters), quality = page?.quality;
  const pick = <K extends keyof RatingFilters>(key: K) => (event: { target: { value: string } }) => change({ [key]: event.target.value } as Partial<RatingFilters>);
  const check = (key: 'noPrefix' | 'needsReview' | 'uncertain' | 'disagreement', label: string, title?: string, disabled?: boolean) =>
    <label className="flex items-center gap-1.5" title={title}>
      <input type="checkbox" className="accent-cyan-400" checked={filters[key]} disabled={disabled && !filters[key]} onChange={event => change({ [key]: event.target.checked })}/>{label}
    </label>;
  // A list of its own over the whole library, whatever was chosen before
  const alone = (key: 'stale' | 'excludedCopies', n: number, label: string, title?: string) => (n > 0 || filters[key]) &&
    <button type="button" aria-pressed={filters[key]} title={title} onClick={() => change({ ...NO_FILTERS, scope: 'library', [key]: !filters[key] })}
      className={'rounded px-2 py-1 hover:underline ' + (filters[key] ? 'bg-amber-300 text-zinc-950' : 'text-amber-200')}>{label}</button>;
  const noModel = page?.aiState !== 'ready';
  return <>
    <div className="flex flex-wrap items-center gap-2">
      <label className={'flex min-w-48 flex-1 items-center gap-1 ' + field}>
        <Search size={14} className="shrink-0 text-zinc-500"/>
        <input aria-label={t('Search names, titles and sources')} placeholder={t('Search names, titles and sources')}
          type="search" maxLength={160} value={filters.search} className="min-w-0 flex-1 bg-transparent" onChange={pick('search')}/>
      </label>
      <select className={field} aria-label={t('Map scope')} value={filters.scope} onChange={pick('scope')}>
        <option value="results">{t('Current library filter')}</option>
        <option value="library">{t('All maps')}</option>
        <option value="current" disabled={!activeId}>{t('Current map')}</option>
        <option value="pack" disabled={!packed}>{t('Selected maps')}</option>
      </select>
    </div>
    <div className="flex flex-wrap items-center gap-2">
      <div role="group" aria-label={t('Review status')} className="flex flex-wrap gap-0.5 rounded-lg border border-zinc-700 bg-zinc-950 p-0.5">
        {SHOWN.map(([show, title]) => <button type="button" key={show} aria-pressed={filters.show === show} onClick={() => change({ show })}
          className="rounded-md px-2.5 py-1.5 font-medium text-zinc-300 hover:bg-zinc-800 aria-pressed:bg-cyan-400/15 aria-pressed:text-cyan-200">{t(title)}</button>)}
      </div>
      <select className={field} value={filters.category} aria-label={t('Filter by category')} onChange={pick('category')}>
        <option value="">{t('All categories')}</option>
        {page?.categories.map(c => <option key={c.id} value={c.id}>{name(c)}</option>)}
      </select>
      <select className={field + ' disabled:opacity-50'} aria-label={t('Order of the maps')} disabled={!quality?.suggested && !filters.order} value={filters.order} onChange={pick('order')}>
        {ORDERS.map(([order, title]) => <option key={order} value={order}>{t(title)}</option>)}
      </select>
      <button type="button" className={button + ' text-cyan-200'} aria-expanded={open} onClick={() => setOpen(on => !on)}><SlidersHorizontal size={13}/>
        {t(open ? 'Hide filters' : 'More filters')}{count ? ' · ' + count : ''}
      </button>
      {(Object.keys(NO_FILTERS) as (keyof RatingFilters)[]).some(key => key !== 'scope' && filters[key] !== NO_FILTERS[key]) && <button type="button" className="px-1 text-cyan-200 hover:underline" onClick={clear}>{t('Clear filters')}</button>}
    </div>
    {open && <div className="grid gap-2 rounded-lg border border-zinc-800 bg-zinc-950/40 p-2">
      <div className="flex flex-wrap items-center gap-2">
        {check('needsReview', t('Needs review'), t('No detected mode and no manual category'))}
        <select className={field} value={filters.candidates} aria-label={t('To check in the whole library')}
          onChange={event => change({ ...(event.target.value && { ...NO_FILTERS, scope: 'library' }), candidates: event.target.value as RatingFilters['candidates'] })}>
          <option value="">{t('To check in the whole library')}</option>
          {(['rscs', ...EXTRA_MODES] as const).map(key =>
            <option key={key} value={key}>{t(modes[key])} · {t('To check · {n}', { n: (key === 'rscs' ? page?.rscs : page?.additional?.[key])?.candidates ?? 0 })}</option>)}
        </select>
        <select className={field} value={filters.labels} aria-label={t('Your categories')} onChange={pick('labels')}>
          <option value="">{t('Your categories')}</option>
          <option value="labelled">{t('With my category')}</option>
          <option value="unrated">{t('With my category, without stars')}</option>
          <option value="corrected">{t('Corrected')}</option>
        </select>
        <select className={field} value={filters.stars} aria-label={t('Filter by source rating')} onChange={pick('stars')}>
          <option value="">{t('Any rating')}</option>
          {/* Whole stars include the half above them, as in ratingMatches. */}
          {[.5, ...starValues].map(n => <option key={n} value={n}>{n >= 1 && n < 5 ? starNumber(n) + '–' + formatStars(n + .5) : formatStars(n)}</option>)}
        </select>
        <select className={field} value={filters.mode} aria-label={t('Filter by training mode')} onChange={pick('mode')}>
          <option value="">{t('Any manual mode')}</option>{modeOptions}
        </select>
        <select className={field + ' disabled:opacity-50'} aria-label={t('Filter by AI suggestion')} value={filters.aiMode} disabled={noModel && !filters.aiMode} onChange={pick('aiMode')}>
          <option value="">{t('Any AI suggestion')}</option>
          {guesses.map(mode => <option key={mode} value={mode}>AI · {t(modes[mode])}</option>)}
        </select>
        <select className={field} value={filters.suggested} aria-label={t('Filter by automatic detection')} onChange={pick('suggested')}>
          <option value="">{t('Any suggested mode')}</option>
          {guesses.map(mode => <option key={mode} value={mode}>{t('Automatic · {mode}', { mode: t(modes[mode]) })}</option>)}
        </select>
        {check('noPrefix', t('No prefix'))}
        {check('uncertain', t('Low AI confidence'), t('Unlabelled maps with no AI suggestion or less than {n}% confidence', { n: LOW_TRAINING_CONFIDENCE * 100 }), noModel)}
        {check('disagreement', t('AI disagrees'), t('Show unlabelled maps where AI and the automatic rules suggest different modes'), noModel)}
        {alone('stale', page?.stale ?? 0, t('Changed files · {n}', { n: (page?.stale ?? 0).toLocaleString(locale) }))}
        {alone('excludedCopies', page?.excludedCopies ?? 0, t('Copies of excluded maps · {n}', { n: (page?.excludedCopies ?? 0).toLocaleString(locale) }),
          t('Maps without your rating or category whose ground is that of a map you excluded'))}
      </div>
      {filters.labels === 'corrected' && <p className="text-[11px] text-zinc-400">{t('Your category differs from the original suggestion.')}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={button} disabled={locked} onClick={onList}><ListPlus size={14}/>{t('Rate from list')}</button>
        <button type="button" className={button} aria-expanded={manage} disabled={locked} onClick={onManage}><Plus size={14}/>{t('Manage categories')}</button>
        {quality && <details className="min-w-0 flex-1 basis-72 text-[11px] leading-relaxed text-zinc-400">
          <summary className="w-fit cursor-pointer text-cyan-200 hover:underline">{t('How AI predicts your ratings · {n} examples', { n: quality.families })}</summary>
          <p>{t('AI learns from your stars after each save. Predictions never fill in ratings. Sort unrated maps to review them in order.')}</p>
          {quality.validation ? <p>
            {t('Tests on unseen families · {n}   Mean error · {err} ★   Median baseline · {base} ★   Within 1 ★ · {ok}%', { n: quality.validation.count, err: stars(quality.validation.error),
              base: stars(quality.validation.baseline), ok: Math.round(100 * quality.validation.withinOne / quality.validation.count) })}
            {quality.validation.error >= quality.validation.baseline && <span className="ml-1 text-amber-200">{t('No advantage over the median yet.')}</span>}
          </p> : <p>{t('Rate at least 20 unrelated maps with different scores to start getting predictions.')}</p>}
          {filters.order === 'useful' && (['ctf', 'symmetric', 'trenchwars'] as const).map(key => {
            const score = quality.byMode?.[key];
            return score && <p key={key} className="tabular-nums">{t('{mode} · {n} families · Mean error {err} ★ · Median baseline {base} ★',
              { mode: t(modes[key]), n: score.count, err: stars(score.error), base: stars(score.baseline) })}</p>;
          })}
        </details>}
      </div>
    </div>}
    {page && noModel && <p className="text-[11px] leading-relaxed text-zinc-400">
      {page.aiState === 'error' ? <span className="text-amber-300">{t('AI suggestions are unavailable. You can still assign categories manually.')}</span>
        : t('Give maps a category and start the training under Settings → AI training to get suggestions of the AI.')}</p>}
  </>;
}
