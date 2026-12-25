import { useCallback, useEffect, useMemo, useState } from 'react';
import type { IndexMetaResponse, MapQueryRequest, StatusFilterMode } from '@shared/apiTypes';
import { describeSearchTerm, parseSearchQuery, withoutSearchTerm } from '@shared/searchQuery';
import { locale, t, tName } from '../i18n';
import { aiCategoryName } from './modeNames';
import { validSourceSelection } from './sourceSelection';

export interface ExtraFilterState {
  weather: number | 'any';
  requireColliders: boolean;
  requireWaypoints: boolean;
  requireCaseMismatch: boolean;
}
const NO_EXTRA: ExtraFilterState = { weather: 'any', requireColliders: false, requireWaypoints: false, requireCaseMismatch: false };

/** The filters of the library as they are remembered over a restart */
export interface SavedFilters {
  statusFilter?: StatusFilterMode;
  selectedModeGroupIds?: string[];
  selectedPrefixes?: string[];
  selectedSubprefixes?: string[];
  selectedSourceIds?: string[];
  aiCategories?: string[];
  aiMinStars?: number;
  extraFilters?: ExtraFilterState;
  searchQuery?: string;
}

/** What the sidebar shows: kept outside of it, because it is gone while a map is edited or the panel is hidden */
export interface SidebarView {
  tab: 'modes' | 'ai';
  /** The groups that are unfolded */
  groups: string[];
  problems: boolean;
  moreFilters: boolean;
  search: string;
}

/** The sidebar as it was left; without that the tab with the filter that is on */
export function savedSidebar(view: Partial<SidebarView> | undefined, filters: SavedFilters): SidebarView {
  return {
    tab: view?.tab === 'ai' || view?.tab === 'modes' ? view.tab : strings(filters.aiCategories).length > 0 ? 'ai' : 'modes',
    groups: strings(view?.groups), problems: view?.problems === true, moreFilters: view?.moreFilters === true, search: '',
  };
}

/** A filter that is on, as the list names it, with the way to switch it off */
export interface ActiveFilter {
  id: string;
  label: string;
  remove: () => void;
}

export const statusName = (mode: StatusFilterMode): string => ({
  all: t('All maps'),
  custom: t('Own maps'),
  vanilla: t('From the game'),
  in_pack: t('Selected'),
  broken: t('Missing files'),
  incompatible: t("Won't load in game"),
  duplicates: t('Exact copies'),
  favorites: t('Favorites'),
})[mode];

export const WEATHERS = [[0, 'No weather'], [1, 'Rain'], [2, 'Sandstorm'], [3, 'Snow']] as const;

export const prefixName = (prefix: string): string => (prefix === '__none__' ? t('(no prefix)') : prefix);

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((x) => typeof x === 'string') : []);
const without = (value: string) => (list: string[]) => list.filter((x) => x !== value);

/** What the library shows: the filters of the sidebar and the search text, their names for the list, and their part of the query. */
export function useLibraryFilters(saved: SavedFilters, meta: IndexMetaResponse | null) {
  const [statusFilter, setStatusFilter] = useState<StatusFilterMode>(saved.statusFilter ?? 'all');
  const [selectedModeGroupIds, setSelectedModeGroupIds] = useState(() => strings(saved.selectedModeGroupIds));
  const [selectedPrefixes, setSelectedPrefixes] = useState(() => strings(saved.selectedPrefixes));
  const [selectedSubprefixes, setSelectedSubprefixes] = useState(() => strings(saved.selectedSubprefixes));
  const [selectedSourceIds, setSelectedSourceIds] = useState(() => strings(saved.selectedSourceIds));
  const [aiCategories, setAiCategories] = useState(() => strings(saved.aiCategories));
  const [aiMinStars, setAiMinStars] = useState(() => {
    const stars = Number(saved.aiMinStars);
    return stars > 0 && stars <= 5 ? stars : 0;
  });
  const [extraFilters, setExtraFilters] = useState<ExtraFilterState>(() => ({ ...NO_EXTRA, ...(saved.extraFilters ?? {}) }));
  const [searchQuery, setSearchQuery] = useState(typeof saved.searchQuery === 'string' ? saved.searchQuery : '');
  const [debouncedSearch, setDebouncedSearch] = useState(searchQuery);
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(searchQuery), 110);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  // After each finished scan (start-up, Settings saved) the source filter keeps only sources that still exist
  useEffect(() => {
    if (!meta || meta.scanStatus.scanning) return;
    setSelectedSourceIds((prev) => validSourceSelection(prev, meta.sources));
  }, [meta]);

  // A plain click picks one category and clears the others (prefix-based and AI-based alike); clicking the sole selection
  // clears it. Ctrl+click adds or removes one. Prefix and AI categories picked with Ctrl both apply, e.g. ctf_ maps the
  // AI sees as climbs.
  const toggleCategory = (level: 'group' | 'prefix' | 'ai', value: string, multi: boolean) => {
    const current = { group: selectedModeGroupIds, prefix: selectedPrefixes, ai: aiCategories };
    const set = { group: setSelectedModeGroupIds, prefix: setSelectedPrefixes, ai: setAiCategories };
    if (multi) {
      set[level]((prev) => (prev.includes(value) ? prev.filter((x) => x !== value) : [...prev, value]));
      return;
    }
    const sole = current[level].includes(value) && Object.values(current).flat().length + selectedSubprefixes.length === 1;
    clearCategories();
    if (!sole) set[level]([value]);
  };
  const clearCategories = () => {
    setSelectedModeGroupIds([]);
    setSelectedPrefixes([]);
    setSelectedSubprefixes([]);
    setAiCategories([]);
  };
  /** Only the maps of one series; the prefix window lists them */
  const showSeries = (subprefix: string) => {
    clearCategories();
    setSelectedSubprefixes([subprefix]);
  };
  const toggleSource = (id: string) =>
    setSelectedSourceIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  const searchTag = useCallback((tag: string) => {
    setSearchQuery((q) => {
      const present = parseSearchQuery(q).terms.some(
        (term) => term.kind === 'field' && term.field === 'tag' && !term.negate && term.value === tag.toLowerCase()
      );
      return present ? q : `${q.trim()} ${/\s/.test(tag) ? `tag:"${tag}"` : `tag:${tag}`}`.trim();
    });
  }, []);
  /** Everything, the search text as well */
  const clearAll = () => {
    setStatusFilter('all');
    clearCategories();
    setSelectedSourceIds([]);
    setAiMinStars(0);
    setExtraFilters(NO_EXTRA);
    setSearchQuery('');
    setDebouncedSearch('');
  };

  const query: MapQueryRequest = useMemo(
    () => ({
      statusFilter,
      modeGroupIds: selectedModeGroupIds.length > 0 ? selectedModeGroupIds : undefined,
      prefixes: selectedPrefixes.length > 0 ? selectedPrefixes : undefined,
      subprefixes: selectedSubprefixes.length > 0 ? selectedSubprefixes : undefined,
      sourceIds: selectedSourceIds.length > 0 ? selectedSourceIds : undefined,
      aiCategories: aiCategories.length > 0 ? aiCategories : undefined,
      aiMinStars: aiMinStars > 0 ? aiMinStars : undefined,
      searchQuery: debouncedSearch || undefined,
      weather: extraFilters.weather,
      requireColliders: extraFilters.requireColliders || undefined,
      requireWaypoints: extraFilters.requireWaypoints || undefined,
      requireCaseMismatch: extraFilters.requireCaseMismatch || undefined,
    }),
    [statusFilter, selectedModeGroupIds, selectedPrefixes, selectedSubprefixes, selectedSourceIds, aiCategories, aiMinStars,
      debouncedSearch, extraFilters]
  );

  const active = useMemo(() => {
    const list: ActiveFilter[] = [];
    const add = (id: string, label: string, remove: () => void) => list.push({ id, label, remove });
    if (statusFilter !== 'all') add('status', statusName(statusFilter), () => setStatusFilter('all'));
    for (const id of selectedModeGroupIds) {
      add('group ' + id, tName(meta?.modeGroups.find((g) => g.id === id)?.name ?? id), () => setSelectedModeGroupIds(without(id)));
    }
    for (const id of selectedPrefixes) add('prefix ' + id, prefixName(id), () => setSelectedPrefixes(without(id)));
    for (const id of selectedSubprefixes) add('series ' + id, id, () => setSelectedSubprefixes(without(id)));
    for (const id of aiCategories) {
      add('ai ' + id, t('AI: {category}', { category: aiCategoryName(id) }), () => setAiCategories(without(id)));
    }
    if (aiMinStars > 0) add('stars', t('At least {n} ★', { n: aiMinStars.toLocaleString(locale) }), () => setAiMinStars(0));
    for (const id of selectedSourceIds) {
      add('source ' + id, tName(meta?.sources.find((s) => s.id === id)?.label ?? id), () => setSelectedSourceIds(without(id)));
    }
    const weather = WEATHERS.find(([value]) => value === extraFilters.weather);
    if (weather) add('weather', t(weather[1]), () => setExtraFilters((prev) => ({ ...prev, weather: 'any' })));
    if (extraFilters.requireColliders) {
      add('colliders', t('Has colliders'), () => setExtraFilters((prev) => ({ ...prev, requireColliders: false })));
    }
    if (extraFilters.requireWaypoints) {
      add('waypoints', t('Has bot waypoints'), () => setExtraFilters((prev) => ({ ...prev, requireWaypoints: false })));
    }
    if (extraFilters.requireCaseMismatch) {
      add('case', t('Letter case mismatch (Linux)'), () => setExtraFilters((prev) => ({ ...prev, requireCaseMismatch: false })));
    }
    // Plain words stand in the search field and need no second place
    const { terms, structured } = parseSearchQuery(searchQuery);
    if (structured) {
      terms.forEach((term, i) => add('search ' + i, describeSearchTerm(term, t), () => setSearchQuery((q) => withoutSearchTerm(q, i))));
    }
    return list;
  }, [statusFilter, selectedModeGroupIds, selectedPrefixes, selectedSubprefixes, selectedSourceIds, aiCategories, aiMinStars,
    extraFilters, searchQuery, meta]);

  const remembered: SavedFilters = useMemo(
    () => ({ statusFilter, selectedModeGroupIds, selectedPrefixes, selectedSubprefixes, selectedSourceIds, aiCategories, aiMinStars,
      extraFilters, searchQuery }),
    [statusFilter, selectedModeGroupIds, selectedPrefixes, selectedSubprefixes, selectedSourceIds, aiCategories, aiMinStars,
      extraFilters, searchQuery]
  );

  return {
    statusFilter, setStatusFilter,
    selectedModeGroupIds, selectedPrefixes, selectedSourceIds, aiCategories, toggleCategory, clearCategories, toggleSource, showSeries,
    aiMinStars, setAiMinStars,
    extraFilters, setExtraFilters,
    searchQuery, setSearchQuery, debouncedSearch, searchTag,
    query, active, clearAll, remembered,
  };
}
