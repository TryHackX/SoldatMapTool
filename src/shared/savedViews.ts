import type { MapSortField, StatusFilterMode } from './apiTypes';
import { cleanMapWorks, type MapWork } from './mapWork';
import { cleanOwnWord, type OwnWordFilter } from './ownWord';

export interface ExtraFilterState {
  weather: number | 'any';
  requireColliders: boolean;
  requireWaypoints: boolean;
  requireCaseMismatch: boolean;
}
export const NO_EXTRA: ExtraFilterState = { weather: 'any', requireColliders: false, requireWaypoints: false, requireCaseMismatch: false };

/** The filters of the library as they are remembered over a restart and kept in a saved view */
export interface SavedFilters {
  statusFilter?: StatusFilterMode;
  selectedModeGroupIds?: string[];
  selectedPrefixes?: string[];
  selectedSubprefixes?: string[];
  selectedSourceIds?: string[];
  aiCategories?: string[];
  aiMinStars?: number;
  ownWord?: OwnWordFilter;
  works?: MapWork[];
  extraFilters?: ExtraFilterState;
  searchQuery?: string;
}

/** Filters, order and search text of the library under a name of the owner */
export interface SavedView {
  id: string;
  name: string;
  filters: SavedFilters;
  sortField: MapSortField;
  sortDir: 'asc' | 'desc';
  /** How the categories and folders with an id were called when it was saved, to be named when they are gone */
  names?: Record<string, string>;
}

export const STATUS_FILTERS: readonly StatusFilterMode[] = ['all', 'custom', 'vanilla', 'broken', 'duplicates', 'incompatible', 'favorites', 'in_pack'];
export const SORT_FIELDS: readonly MapSortField[] = ['name', 'size', 'width', 'height', 'polys', 'props', 'mtime', 'rating'];

export const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((x) => typeof x === 'string') : []);
/** A least number of stars, 0 for any */
export const leastStars = (value: unknown): number => (Number(value) > 0 && Number(value) <= 5 ? Number(value) : 0);
export const viewName = (name: unknown): string => (typeof name === 'string' ? name.replace(/\s+/g, ' ').trim().slice(0, 60) : '');

/** Only what a filter can be; everything else is as if it was not set. */
export function cleanFilters(value: unknown): SavedFilters {
  const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const extra = (raw.extraFilters && typeof raw.extraFilters === 'object' ? raw.extraFilters : {}) as Record<string, unknown>;
  const list = (key: string) => strings(raw[key]).filter((one) => one.length <= 400).slice(0, 200);
  return {
    statusFilter: STATUS_FILTERS.find((mode) => mode === raw.statusFilter) ?? 'all',
    selectedModeGroupIds: list('selectedModeGroupIds'),
    selectedPrefixes: list('selectedPrefixes'),
    selectedSubprefixes: list('selectedSubprefixes'),
    selectedSourceIds: list('selectedSourceIds'),
    aiCategories: list('aiCategories'),
    aiMinStars: leastStars(raw.aiMinStars),
    ownWord: cleanOwnWord(raw.ownWord),
    works: cleanMapWorks(raw.works),
    extraFilters: {
      weather: Number.isInteger(extra.weather) ? extra.weather as number : 'any',
      requireColliders: extra.requireColliders === true, requireWaypoints: extra.requireWaypoints === true, requireCaseMismatch: extra.requireCaseMismatch === true,
    },
    searchQuery: typeof raw.searchQuery === 'string' ? raw.searchQuery.slice(0, 4096) : '',
  };
}

/** A view as it may be stored, or nothing when it has no name */
export function cleanView(value: unknown, id: unknown): SavedView | undefined {
  const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>, name = viewName(raw.name);
  if (!name || typeof id !== 'string' || !id) return undefined;
  const sortField = SORT_FIELDS.find((field) => field === raw.sortField) ?? 'name';
  const names = Object.entries(raw.names && typeof raw.names === 'object' ? raw.names : {}).filter(([, one]) => typeof one === 'string').slice(0, 50);
  return {
    id, name, filters: cleanFilters(raw.filters), sortField,
    sortDir: raw.sortDir === 'asc' || raw.sortDir === 'desc' ? raw.sortDir : sortField === 'name' ? 'asc' : 'desc',
    ...(names.length && { names: Object.fromEntries(names.map(([key, one]) => [key, String(one).slice(0, 200)])) }),
  };
}
