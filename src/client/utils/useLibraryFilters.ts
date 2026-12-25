import { useCallback, useEffect, useMemo, useState } from 'react';
import type { IndexMetaResponse, MapQueryRequest, StatusFilterMode } from '@shared/apiTypes';
import { cleanMapWorks } from '@shared/mapWork';
import { askOwnWord, cleanOwnWord, type OwnWordFilter } from '@shared/ownWord';
import { cleanFilters, leastStars, NO_EXTRA, strings, type ExtraFilterState, type SavedFilters, type SavedView } from '@shared/savedViews';
import { TRAINING_MODES } from '@shared/trainingLabels';
import { describeSearchTerm, parseSearchQuery, withoutSearchTerm } from '@shared/searchQuery';
import { locale, searchFilters, t, tName, type TextKey } from '../i18n';
import { aiCategoryName, WORK_NAMES } from './modeNames';
import { validSourceSelection } from './sourceSelection';

export type { ExtraFilterState, SavedFilters };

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
    tab: view?.tab === 'ai' || view?.tab === 'modes' ? view.tab : strings(filters.aiCategories).length > 0 || cleanMapWorks(filters.works).length > 0 ? 'ai' : 'modes',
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
  all: t('all_maps'),
  custom: t('own_maps'),
  vanilla: t('from_the_game'),
  in_pack: t('selected'),
  broken: t('missing_files'),
  incompatible: t('wont_load_in_game'),
  duplicates: t('exact_copies'),
  favorites: t('favourites'),
})[mode];

/** Each part of the filter by the owner's own word, with its name and with what is left of the filter without it */
export const ownWordParts = (filter?: OwnWordFilter): Array<{ id: string; label: string; rest?: OwnWordFilter }> => {
  if (!filter) return [];
  if (filter === 'excluded') return [{ id: 'excluded', label: t('excluded_maps') }];
  const { stars, category } = filter;
  return [
    ...(stars ? [{ id: 'stars', label: stars === 'with' ? t('with_my_stars') : t('without_my_stars'), rest: askOwnWord(filter, { stars: undefined }) }] : []),
    ...(category ? [{ id: 'category', label: category === 'with' ? t('with_my_category') : t('without_my_category'), rest: askOwnWord(filter, { category: undefined }) }] : []),
  ];
};

export const WEATHERS = [[0, 'no_weather'], [1, 'rain_2'], [2, 'sandstorm_2'], [3, 'snow_2']] as const satisfies ReadonlyArray<readonly [number, TextKey]>;

export const prefixName = (prefix: string): string => (prefix === '__none__' ? t('no_prefix') : prefix);

const without = (value: string) => (list: string[]) => list.filter((x) => x !== value);

/** What the library shows: the filters of the sidebar and the search text, their names for the list, and their part of the query. */
export function useLibraryFilters(saved: SavedFilters, meta: IndexMetaResponse | null) {
  const [statusFilter, setStatusFilter] = useState<StatusFilterMode>(saved.statusFilter ?? 'all');
  const [selectedModeGroupIds, setSelectedModeGroupIds] = useState(() => strings(saved.selectedModeGroupIds));
  const [selectedPrefixes, setSelectedPrefixes] = useState(() => strings(saved.selectedPrefixes));
  const [selectedSubprefixes, setSelectedSubprefixes] = useState(() => strings(saved.selectedSubprefixes));
  const [selectedSourceIds, setSelectedSourceIds] = useState(() => strings(saved.selectedSourceIds));
  const [aiCategories, setAiCategories] = useState(() => strings(saved.aiCategories));
  const [aiMinStars, setAiMinStars] = useState(() => leastStars(saved.aiMinStars));
  const [ownWord, setOwnWord] = useState(() => cleanOwnWord(saved.ownWord));
  const [works, setWorks] = useState(() => cleanMapWorks(saved.works));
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
      const present = parseSearchQuery(q, searchFilters()).terms.some(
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
    setOwnWord(undefined);
    setWorks([]);
    setExtraFilters(NO_EXTRA);
    setSearchQuery('');
    setDebouncedSearch('');
  };
  /** Sets every filter as the view has it. Answers the names of the categories and folders that are gone and were left out. */
  const openView = ({ filters, names }: SavedView): string[] => {
    const next = cleanFilters(filters), gone: string[] = [];
    const there = (ids: string[], known?: Array<{ id: string }>) => ids.filter((id) => {
      if (!known || known.some((one) => one.id === id)) return true;
      gone.push(tName(names?.[id] ?? id));
      return false;
    });
    setStatusFilter(next.statusFilter!);
    setSelectedModeGroupIds(there(next.selectedModeGroupIds!, meta?.modeGroups));
    setSelectedPrefixes(next.selectedPrefixes!);
    setSelectedSubprefixes(next.selectedSubprefixes!);
    setSelectedSourceIds(there(next.selectedSourceIds!, meta?.sources));
    setAiCategories(there(next.aiCategories!, [...TRAINING_MODES, 'uncertain', 'unknown'].map((id) => ({ id }))));
    setAiMinStars(next.aiMinStars!);
    setOwnWord(next.ownWord);
    setWorks(next.works!);
    setExtraFilters(next.extraFilters!);
    setSearchQuery(next.searchQuery!);
    setDebouncedSearch(next.searchQuery!);
    return gone;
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
      ownWord,
      works: works.length > 0 ? works : undefined,
      searchQuery: debouncedSearch || undefined,
      weather: extraFilters.weather,
      requireColliders: extraFilters.requireColliders || undefined,
      requireWaypoints: extraFilters.requireWaypoints || undefined,
      requireCaseMismatch: extraFilters.requireCaseMismatch || undefined,
    }),
    [statusFilter, selectedModeGroupIds, selectedPrefixes, selectedSubprefixes, selectedSourceIds, aiCategories, aiMinStars,
      ownWord, works, debouncedSearch, extraFilters]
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
      add('ai ' + id, t('ai_category', { category: aiCategoryName(id) }), () => setAiCategories(without(id)));
    }
    if (aiMinStars > 0) add('stars', t('at_least', { n: aiMinStars.toLocaleString(locale) }), () => setAiMinStars(0));
    for (const { id, label, rest } of ownWordParts(ownWord)) add('own ' + id, label, () => setOwnWord(rest));
    for (const work of works) add('work ' + work, t(WORK_NAMES[work][0]), () => setWorks((now) => now.filter((one) => one !== work)));
    for (const id of selectedSourceIds) {
      add('source ' + id, tName(meta?.sources.find((s) => s.id === id)?.label ?? id), () => setSelectedSourceIds(without(id)));
    }
    const weather = WEATHERS.find(([value]) => value === extraFilters.weather);
    if (weather) add('weather', t(weather[1]), () => setExtraFilters((prev) => ({ ...prev, weather: 'any' })));
    if (extraFilters.requireColliders) {
      add('colliders', t('has_colliders'), () => setExtraFilters((prev) => ({ ...prev, requireColliders: false })));
    }
    if (extraFilters.requireWaypoints) {
      add('waypoints', t('has_bot_waypoints'), () => setExtraFilters((prev) => ({ ...prev, requireWaypoints: false })));
    }
    if (extraFilters.requireCaseMismatch) {
      add('case', t('letter_case_mismatch_linux'), () => setExtraFilters((prev) => ({ ...prev, requireCaseMismatch: false })));
    }
    // Plain words stand in the search field and need no second place
    const { terms, structured } = parseSearchQuery(searchQuery, searchFilters());
    if (structured) {
      terms.forEach((term, i) => add('search ' + i, describeSearchTerm(term, t), () => setSearchQuery((q) => withoutSearchTerm(q, i, searchFilters()))));
    }
    return list;
  }, [statusFilter, selectedModeGroupIds, selectedPrefixes, selectedSubprefixes, selectedSourceIds, aiCategories, aiMinStars,
    ownWord, works, extraFilters, searchQuery, meta]);

  const remembered: SavedFilters = useMemo(
    () => ({ statusFilter, selectedModeGroupIds, selectedPrefixes, selectedSubprefixes, selectedSourceIds, aiCategories, aiMinStars,
      ownWord, works, extraFilters, searchQuery }),
    [statusFilter, selectedModeGroupIds, selectedPrefixes, selectedSubprefixes, selectedSourceIds, aiCategories, aiMinStars,
      ownWord, works, extraFilters, searchQuery]
  );

  return {
    statusFilter, setStatusFilter,
    selectedModeGroupIds, selectedPrefixes, selectedSourceIds, aiCategories, toggleCategory, clearCategories, toggleSource, showSeries,
    aiMinStars, setAiMinStars, ownWord, setOwnWord, works, setWorks, openView,
    extraFilters, setExtraFilters,
    searchQuery, setSearchQuery, debouncedSearch, searchTag,
    query, active, clearAll, remembered,
  };
}
