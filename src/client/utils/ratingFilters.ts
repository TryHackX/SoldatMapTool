import type { MapQueryRequest } from '@shared/apiTypes';
import { cleanOwnWord, type Given } from '@shared/ownWord';
import { extraMode, type ExtraMode, type QualityOrder, type SuggestedMode, type TrainingFilter, type TrainingMode } from '@shared/trainingLabels';

/** The filters of the ratings window, as its controls show them. */
export interface RatingFilters {
  scope: 'results' | 'current' | 'library' | 'pack';
  search: string;
  ownStars: '' | Given;
  ownCategory: '' | Given;
  excluded: boolean;
  /** Id of one of his categories */
  category: string;
  order: '' | QualityOrder;
  stars: string;
  mode: '' | TrainingMode;
  aiMode: '' | SuggestedMode;
  suggested: '' | SuggestedMode;
  candidates: '' | 'rscs' | ExtraMode;
  noPrefix: boolean;
  needsReview: boolean;
  uncertain: boolean;
  disagreement: boolean;
  stale: boolean;
  corrected: boolean;
  excludedCopies: boolean;
  mistakes: boolean;
}
export const NO_FILTERS: RatingFilters = {
  scope: 'results', search: '', ownStars: '', ownCategory: '', excluded: false, category: '', order: '', stars: '', mode: '', aiMode: '', suggested: '', candidates: '',
  noPrefix: false, needsReview: false, uncertain: false, disagreement: false, stale: false, corrected: false, excludedCopies: false, mistakes: false,
};
const keys = Object.keys(NO_FILTERS) as (keyof RatingFilters)[];
/** The filters behind "More filters" */
const MORE = keys.filter(key => !['scope', 'search', 'ownStars', 'ownCategory', 'excluded', 'category', 'order'].includes(key));
export const moreFilters = (filters: RatingFilters) => MORE.filter(key => filters[key] !== NO_FILTERS[key]).length;

/** What a filter demands of every map it shows: a category of the owner, his stars, his exclusion, a guess from the file name,
 * and a file that did not change since he judged it. Two filters that demand opposites together show nothing. */
type Facts = { category?: boolean; stars?: boolean; excluded?: boolean; guess?: boolean; fresh?: boolean };
function facts(filters: RatingFilters, key: keyof RatingFilters, excludes: (category: string) => boolean): Facts {
  if (filters[key] === NO_FILTERS[key]) return {};
  switch (key) {
    case 'ownStars': return { stars: filters.ownStars === 'with', excluded: false };
    case 'ownCategory': return { category: filters.ownCategory === 'with', excluded: false };
    case 'excluded': return { category: true, excluded: true };
    case 'category': return { category: true, excluded: excludes(filters.category) };
    case 'mode': return { category: true, excluded: filters.mode === 'exclude' };
    case 'corrected': return { category: true, excluded: false };
    case 'order': return { stars: filters.order === 'differs', excluded: false, fresh: true };
    case 'stars': return { stars: true };
    case 'suggested': return { guess: filters.suggested !== 'other' };
    case 'needsReview': return { category: false, excluded: false, guess: false };
    case 'disagreement': return { category: false, excluded: false, guess: true };
    case 'uncertain': return { category: false, excluded: false };
    case 'candidates': return { category: false, excluded: false, fresh: true };
    case 'excludedCopies': return { category: false, stars: false, excluded: false, fresh: true };
    case 'mistakes': return { category: true, excluded: false, fresh: true };
    case 'stale': return { category: false, stars: false, excluded: false, fresh: false };
    default: return {};
  }
}

/** The filters after a change. What contradicts the change is switched off, so that no hidden filter empties the list. */
export function changeFilter(filters: RatingFilters, change: Partial<RatingFilters>, excludes: (category: string) => boolean = () => false): RatingFilters {
  const next = { ...filters, ...change };
  const wanted: Facts = Object.assign({}, ...keys.filter(key => key in change).map(key => facts(next, key, excludes)));
  for (const key of keys) {
    if (key in change) continue;
    const other = facts(next, key, excludes);
    if ((Object.keys(other) as (keyof Facts)[]).some(fact => wanted[fact] !== undefined && wanted[fact] !== other[fact])) Object.assign(next, { [key]: NO_FILTERS[key] });
  }
  return next;
}

export const ownWordOfFilters = ({ ownStars: stars, ownCategory: category, excluded }: RatingFilters) => cleanOwnWord(excluded ? 'excluded' : { stars, category });

/** What the server is asked for. */
export function filterRequest(filters: RatingFilters, library: { query: MapQueryRequest; ids: string[]; activeId: string | null }): TrainingFilter {
  const { scope, search, ownStars: _stars, ownCategory: _category, excluded: _excluded, category, order, stars, mode, aiMode, suggested, candidates, ...switches } = filters;
  return {
    query: scope === 'results' ? library.query : scope === 'pack' ? { statusFilter: 'in_pack', packMapIds: library.ids } : undefined,
    onlyId: scope === 'current' ? library.activeId ?? undefined : undefined,
    search, mode: mode || undefined, aiMode: aiMode || undefined, suggested: suggested || undefined, qualityOrder: order || undefined,
    ownWord: ownWordOfFilters(filters), categoryId: category ? Number(category) : undefined, rating: stars ? Number(stars) : undefined,
    rscsCandidates: candidates === 'rscs', candidatesFor: extraMode(candidates) ? candidates : undefined, ...switches,
  };
}

const storage = 'sms.training.filters';
/** The filters and the place in the list, for the next time the window is opened. The place counts only for the same request. */
export function rememberFilters(filters: RatingFilters, request: TrainingFilter, offset: number) {
  try { sessionStorage.setItem(storage, JSON.stringify({ filters, offset, of: JSON.stringify(request) })); } catch { /* Storage is optional. */ }
}
/** Remembered by version 2.27, which had one choice of five and a list of label states instead */
const fromOlder = ({ show, labels }: Record<string, unknown>): Partial<RatingFilters> => ({
  ...((show === 'unrated' || labels === 'unrated') && { ownStars: 'without' }), ...(show === 'rated' && { ownStars: 'with' }),
  ...(show === 'uncategorised' && { ownCategory: 'without' }), ...((labels === 'labelled' || labels === 'unrated') && { ownCategory: 'with' }),
  ...(show === 'excluded' && { excluded: true }), ...(labels === 'corrected' && { corrected: true }),
});
export function rememberedFilters(library: Parameters<typeof filterRequest>[1]): { filters: RatingFilters; offset: number } {
  const filters = { ...NO_FILTERS };
  try {
    const saved = JSON.parse(sessionStorage.getItem(storage) ?? '{}');
    const last = { ...fromOlder(saved.filters ?? {}), ...saved.filters };
    for (const key of keys) if (typeof last[key] === typeof NO_FILTERS[key]) Object.assign(filters, { [key]: last[key] });
    if (filters.scope === 'pack' && !library.ids.length || filters.scope === 'current' && !library.activeId) filters.scope = 'results';
    if (Number.isSafeInteger(saved.offset) && saved.of === JSON.stringify(filterRequest(filters, library))) return { filters, offset: saved.offset };
  } catch { /* Then the window starts with all maps. */ }
  return { filters, offset: 0 };
}
