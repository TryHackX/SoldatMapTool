import type { MapQueryRequest } from '@shared/apiTypes';
import { extraMode, type ExtraMode, type QualityOrder, type SuggestedMode, type TrainingFilter, type TrainingMode } from '@shared/trainingLabels';

/** The filters of the ratings window, as its controls show them. */
export interface RatingFilters {
  scope: 'results' | 'current' | 'library' | 'pack';
  search: string;
  show: '' | 'unrated' | 'rated' | 'uncategorised' | 'excluded';
  /** Id of one of his categories */
  category: string;
  order: '' | QualityOrder;
  labels: '' | 'labelled' | 'unrated' | 'corrected';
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
  excludedCopies: boolean;
  mistakes: boolean;
}
export const NO_FILTERS: RatingFilters = {
  scope: 'results', search: '', show: '', category: '', order: '', labels: '', stars: '', mode: '', aiMode: '', suggested: '', candidates: '',
  noPrefix: false, needsReview: false, uncertain: false, disagreement: false, stale: false, excludedCopies: false, mistakes: false,
};
const keys = Object.keys(NO_FILTERS) as (keyof RatingFilters)[];
/** The filters behind "More filters" */
const MORE = keys.filter(key => !['scope', 'search', 'show', 'category', 'order'].includes(key));
export const moreFilters = (filters: RatingFilters) => MORE.filter(key => filters[key] !== NO_FILTERS[key]).length;

/** What a filter demands of every map it shows: a category of the owner, his stars, his exclusion, a guess from the file name,
 * a file that did not change since he judged it, and which of the server's label states. Two filters that demand opposites together show nothing. */
type Facts = { category?: boolean; stars?: boolean; excluded?: boolean; guess?: boolean; fresh?: boolean; state?: string };
function facts(filters: RatingFilters, key: keyof RatingFilters, excludes: (category: string) => boolean): Facts {
  if (filters[key] === NO_FILTERS[key]) return {};
  switch (key) {
    case 'show': return { unrated: { stars: false }, rated: { stars: true, state: 'rated' }, uncategorised: { category: false, excluded: false },
      excluded: { category: true, excluded: true, state: 'excluded' }, '': {} }[filters.show];
    case 'category': return { category: true, excluded: excludes(filters.category) };
    case 'mode': return { category: true, excluded: filters.mode === 'exclude' };
    case 'labels': return { category: true, state: filters.labels, ...(filters.labels !== 'labelled' && { excluded: false }), ...(filters.labels === 'unrated' && { stars: false }) };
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

/** What the server is asked for. */
export function filterRequest(filters: RatingFilters, library: { query: MapQueryRequest; ids: string[]; activeId: string | null }): TrainingFilter {
  const { scope, search, show, category, order, labels, stars, mode, aiMode, suggested, candidates, ...switches } = filters;
  return {
    query: scope === 'results' ? library.query : scope === 'pack' ? { statusFilter: 'in_pack', packMapIds: library.ids } : undefined,
    onlyId: scope === 'current' ? library.activeId ?? undefined : undefined,
    search, mode: mode || undefined, aiMode: aiMode || undefined, suggested: suggested || undefined, qualityOrder: order || undefined,
    labelState: labels || (show === 'rated' || show === 'excluded' ? show : undefined),
    categoryId: category ? Number(category) : show === 'uncategorised' ? 0 : undefined,
    rating: stars ? Number(stars) : show === 'unrated' ? 0 : undefined,
    rscsCandidates: candidates === 'rscs', candidatesFor: extraMode(candidates) ? candidates : undefined, ...switches,
  };
}

const storage = 'sms.training.filters';
/** The filters and the place in the list, for the next time the window is opened. The place counts only for the same request. */
export function rememberFilters(filters: RatingFilters, request: TrainingFilter, offset: number) {
  try { sessionStorage.setItem(storage, JSON.stringify({ filters, offset, of: JSON.stringify(request) })); } catch { /* Storage is optional. */ }
}
export function rememberedFilters(library: Parameters<typeof filterRequest>[1]): { filters: RatingFilters; offset: number } {
  const filters = { ...NO_FILTERS };
  try {
    const saved = JSON.parse(sessionStorage.getItem(storage) ?? '{}');
    for (const key of keys) if (typeof saved.filters?.[key] === typeof NO_FILTERS[key]) Object.assign(filters, { [key]: saved.filters[key] });
    if (filters.scope === 'pack' && !library.ids.length || filters.scope === 'current' && !library.activeId) filters.scope = 'results';
    if (Number.isSafeInteger(saved.offset) && saved.of === JSON.stringify(filterRequest(filters, library))) return { filters, offset: saved.offset };
  } catch { /* Then the window starts with all maps. */ }
  return { filters, offset: 0 };
}
