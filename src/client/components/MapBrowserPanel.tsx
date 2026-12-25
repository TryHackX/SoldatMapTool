import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { MapCompactEntry, MapSortField } from '@shared/apiTypes';
import { PAGE_SIZE, type ListJump } from '../utils/mapPages';
import type { ActiveFilter } from '../utils/useLibraryFilters';
import { ActiveFilters, ClearAllFilters } from './ActiveFilters';
import { RateButton } from './LearningTools';
import { GRID_ROW_HEIGHT, LIST_ROW_HEIGHT, MapGridCard, MapListRow } from './MapRows';
import { useEstimates } from './QualityBadge';
import { locale, t } from '../i18n';
import { ArrowDown, ArrowUp, HelpCircle, LayoutGrid, List, Package, Search } from 'lucide-react';

/** The order a field starts with: names from A, everything else from the most */
export const naturalOrder = (field: MapSortField) => (field === 'name' ? 'asc' : 'desc');

/** A map and the row it stood in */
export interface RowOf { index: number; id: string }

interface MapBrowserPanelProps {
  totalFiltered: number;
  getItemAt: (index: number) => MapCompactEntry | undefined;
  onEnsureRange: (startIndex: number, endIndex: number) => void;
  activeMapId: string | null;
  activeIndex: number;
  onSelectMapAt: (index: number, map: MapCompactEntry) => void;
  packMapIds: Set<string>;
  onToggleMapInPack: (mapId: string) => void;
  /** Stars given on the row of a map */
  onRateMap: (map: MapCompactEntry, rating: number) => void;
  /** The right button on a map, which was opened as with a click */
  onMapMenu: (map: MapCompactEntry, at: { x: number; y: number }) => void;
  /** Ticks or unticks every row between the map clicked last and this one */
  onSelectRange: (last: RowOf, clicked: RowOf, add: boolean) => void;
  onSelectAllResults: () => void;
  /** Opens the pack builder with the maps the list shows */
  onPackResults: () => void;
  /** What can be done with the ticked maps, while some are ticked */
  selectionBar?: React.ReactNode;
  onOpenTrainingLibrary: () => void;
  activeFilters: ActiveFilter[];
  onClearFilters: () => void;
  searchQuery: string;
  onChangeSearchQuery: (q: string) => void;
  sortField: MapSortField;
  sortDir: 'asc' | 'desc';
  onChangeSort: (field: MapSortField, dir: 'asc' | 'desc') => void;
  viewMode: 'list' | 'grid';
  onChangeViewMode: (m: 'list' | 'grid') => void;
  /** Where the list has to scroll to */
  jump: ListJump;
  /** Changes with the library and with the owner's ratings, so that the AI's estimates are asked for again */
  ratingsRevision: string;
  listError?: string | null;
  onRetryList?: () => void;
}

// The example is both shown and inserted, so words that have a Polish spelling go through t() too
// (the parser accepts both languages)
export const searchExamples = (): Array<[string, string]> => [
  ['props>300', t('more than 300 sceneries (also polys, colliders, spawns, w, h, kb)')],
  ['tex:ananas', t('texture contains “ananas” (scen:, title:, name:, src:, mode:, crc:)')],
  ['prefix:ctf_cs_', t('name starts with ctf_cs_')],
  ['is:fav', t('favourites (is:broken, is:dup, is:vanilla, is:custom, is:bad)')],
  [t('tag:tournament'), t('maps with your tag')],
  [t('weather:snow'), t('weather: none, rain, sand, snow')],
  ['-is:dup', t('minus before a filter = exclude')],
  ['is:draft',t('draft map name')],
  ['is:draft-scenery',t('uses scenery with a draft name')],
];

export const MapBrowserPanel: React.FC<MapBrowserPanelProps> = ({
  totalFiltered,
  getItemAt,
  onEnsureRange,
  activeMapId,
  activeIndex,
  onSelectMapAt,
  packMapIds,
  onToggleMapInPack,
  onRateMap,
  onMapMenu,
  onSelectRange,
  onSelectAllResults,
  onPackResults,
  selectionBar,
  onOpenTrainingLibrary,
  activeFilters,
  onClearFilters,
  searchQuery,
  onChangeSearchQuery,
  sortField,
  sortDir,
  onChangeSort,
  viewMode,
  onChangeViewMode,
  jump,
  ratingsRevision,
  listError,
  onRetryList,
}) => {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportH, setViewportH] = useState(700);
  const [showSearchHelp, setShowSearchHelp] = useState(false);
  const lastJump = useRef(jump);
  /** The map ticked last, where a range with Shift begins */
  const lastTicked = useRef<RowOf | null>(null);

  // Measure virtual scroll viewport height
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const h = entries[0]?.contentRect.height;
      if (h && h > 0) setViewportH(h);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // The bar of the selection pushes the list down: the rows stay where they were, under the pointer
  const barRef = useRef<HTMLDivElement>(null);
  const barHeightRef = useRef<number | null>(null);
  useLayoutEffect(() => {
    const height = barRef.current?.offsetHeight ?? 0;
    if (barHeightRef.current !== null && scrollRef.current) scrollRef.current.scrollTop += height - barHeightRef.current;
    barHeightRef.current = height;
  }, [Boolean(selectionBar)]);

  const retry = onRetryList && (
    <button type="button" onClick={onRetryList} className="shrink-0 px-2.5 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-100 cursor-pointer">
      {t('Try again')}
    </button>
  );

  // Calculate visible virtual slice
  const itemsPerRow = viewMode === 'grid' ? 2 : 1;
  const rowHeight = viewMode === 'grid' ? GRID_ROW_HEIGHT : LIST_ROW_HEIGHT;
  const totalRows = Math.ceil(totalFiltered / itemsPerRow);
  const totalHeightPx = totalRows * rowHeight;

  const overscanRows = viewMode === 'grid' ? 5 : 10;
  const startRow = Math.max(0, Math.floor(scrollTop / rowHeight) - overscanRows);
  const endRow = Math.min(
    Math.max(0, totalRows - 1),
    Math.ceil((scrollTop + viewportH) / rowHeight) + overscanRows
  );

  const startItemIdx = startRow * itemsPerRow;
  const endItemIdx = Math.min(Math.max(0, totalFiltered - 1), (endRow + 1) * itemsPerRow - 1);

  // Ensure paged slices covering visible rows are loaded
  useEffect(() => {
    if (totalFiltered > 0 && endItemIdx >= startItemIdx) {
      onEnsureRange(startItemIdx, endItemIdx);
    }
  }, [totalFiltered, startItemIdx, endItemIdx, onEnsureRange]);

  const scrollIndexIntoView = useCallback(
    (itemIdx: number, middle = false) => {
      const el = scrollRef.current;
      if (!el) return;
      const rowTop = Math.floor(itemIdx / itemsPerRow) * rowHeight;
      const rowBottom = rowTop + rowHeight;
      const above = rowTop < el.scrollTop;
      if (!above && rowBottom <= el.scrollTop + el.clientHeight) return;
      el.scrollTop = middle ? rowTop - (el.clientHeight - rowHeight) / 2 : above ? rowTop : rowBottom - el.clientHeight;
      setScrollTop(el.scrollTop);
    },
    [itemsPerRow, rowHeight]
  );

  // Maps that come or go above do not move what he looks at: the first row he sees keeps its place. At the top new ones show up.
  const firstSeen = useRef<{ id: string; index: number } | null>(null);
  useLayoutEffect(() => {
    const el = scrollRef.current, seen = firstSeen.current;
    if (!el) return;
    if (seen && el.scrollTop > 0 && lastJump.current === jump && getItemAt(seen.index) && getItemAt(seen.index)!.id !== seen.id) {
      let by = 1;
      while (by <= PAGE_SIZE && getItemAt(seen.index + by)?.id !== seen.id && getItemAt(seen.index - by)?.id !== seen.id) by++;
      const now = by > PAGE_SIZE ? seen.index : getItemAt(seen.index + by)?.id === seen.id ? seen.index + by : seen.index - by;
      const moved = Math.floor(now / itemsPerRow) - Math.floor(seen.index / itemsPerRow);
      if (moved) {
        el.scrollTop += moved * rowHeight;
        setScrollTop(el.scrollTop);
      }
    }
    const index = Math.floor(el.scrollTop / rowHeight) * itemsPerRow, item = getItemAt(index);
    firstSeen.current = item ? { id: item.id, index } : null;
  });

  // Another filter or order starts at the top. The list goes to the open map when it appears (at the start and after the
  // editor), when the rows get another height, and when a map was opened from another window.
  const freshList = useRef(false);
  useLayoutEffect(() => {
    const top = lastJump.current !== jump && jump.to === 'top';
    lastJump.current = jump;
    freshList.current = top;
    if (!top) {
      if (activeIndex >= 0) scrollIndexIntoView(activeIndex, true);
      return;
    }
    lastTicked.current = null;
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
    setScrollTop(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jump, viewMode]);

  // Stable, so that a tick or a new number draws only its own row again
  const latest = useRef({ packMapIds, getItemAt, onSelectMapAt, onToggleMapInPack, onRateMap, onSelectRange, onMapMenu });
  latest.current = { packMapIds, getItemAt, onSelectMapAt, onToggleMapInPack, onRateMap, onSelectRange, onMapMenu };
  const select = useCallback((index: number, map: MapCompactEntry) => {
    freshList.current = false;
    latest.current.onSelectMapAt(index, map);
  }, []);
  const handleTick = useCallback((index: number, { id }: MapCompactEntry, shiftKey: boolean) => {
    const now = latest.current, last = lastTicked.current;
    // After a deletion or a scan another map can stand in the row that was clicked last
    const there = last && (now.getItemAt(last.index)?.id ?? last.id) === last.id;
    if (shiftKey && there && last.id !== id) now.onSelectRange(last, { index, id }, !now.packMapIds.has(id));
    else now.onToggleMapInPack(id);
    lastTicked.current = { index, id };
  }, []);

  const handleRate = useCallback((map: MapCompactEntry, rating: number) => latest.current.onRateMap(map, rating), []);

  const handleMenu = useCallback((index: number, map: MapCompactEntry, at: { x: number; y: number }) => {
    select(index, map);
    latest.current.onMapMenu(map, at);
  }, [select]);

  // Keyboard navigation: Up / Down / PageUp / PageDown / Space (select)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // ↑/↓ already used to walk through the objects in the map's inspector
      if (e.defaultPrevented) return;
      if (document.querySelector('[role="dialog"]') || !scrollRef.current?.getClientRects().length) return;
      // Keys typed into fields or used to activate a focused control are not list shortcuts
      const target = e.target as HTMLElement | null;
      if (target?.closest?.('input:not([type="checkbox"]), textarea, select, [contenteditable="true"], [role="menu"]')) return;
      if (e.key === ' ' && target?.closest?.('button, a, input, [role="button"]')) return;
      if (totalFiltered === 0) return;

      if (e.key === ' ' && activeMapId) {
        e.preventDefault();
        onToggleMapInPack(activeMapId);
        return;
      }

      if (
        e.key !== 'ArrowDown' &&
        e.key !== 'ArrowUp' &&
        e.key !== 'PageDown' &&
        e.key !== 'PageUp'
      ) {
        return;
      }

      e.preventDefault();
      // A list that has just changed is walked from its top, unless the open map stands there too
      const curIdx = freshList.current && activeIndex / itemsPerRow >= viewportH / rowHeight ? -1 : activeIndex;
      const step =
        e.key === 'PageDown'
          ? 15 * itemsPerRow
          : e.key === 'PageUp'
          ? -15 * itemsPerRow
          : e.key === 'ArrowDown'
          ? 1
          : -1;

      const nextIdx = Math.max(0, Math.min(totalFiltered - 1, curIdx + step));
      scrollIndexIntoView(nextIdx);
      onEnsureRange(Math.max(0, nextIdx - 5), Math.min(totalFiltered - 1, nextIdx + 20));
      const entry = getItemAt(nextIdx);
      if (entry) select(nextIdx, entry);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    totalFiltered,
    activeIndex,
    activeMapId,
    itemsPerRow,
    rowHeight,
    viewportH,
    getItemAt,
    onEnsureRange,
    onToggleMapInPack,
    select,
    scrollIndexIntoView,
  ]);

  const Row = viewMode === 'grid' ? MapGridCard : MapListRow;
  const shown: Array<{ index: number; map?: MapCompactEntry }> = [];
  for (let index = startItemIdx; index <= endItemIdx && index < totalFiltered; index++) shown.push({ index, map: getItemAt(index) });
  const estimates = useEstimates(shown.flatMap(({ map }) => map ? [map.id] : []), ratingsRevision);

  const renderedRows: React.ReactNode[] = [];
  for (let i = 0; i < shown.length; i += itemsPerRow) {
    renderedRows.push(
      <div
        key={shown[i].index}
        style={{ position: 'absolute', top: (shown[i].index / itemsPerRow) * rowHeight, left: 0, right: 0, height: rowHeight }}
        className={viewMode === 'grid' ? 'grid grid-cols-2 gap-2 px-2' : 'px-2'}
      >
        {shown.slice(i, i + itemsPerRow).map(({ index, map }) => map ? (
          <Row key={index} map={map} index={index} isActive={map.id === activeMapId} ticked={packMapIds.has(map.id)}
            estimate={estimates[map.id]} onSelect={select} onTick={handleTick} onRate={handleRate} onMenu={handleMenu} />
        ) : (
          <div key={index} className={'animate-pulse ' + (viewMode === 'grid' ? 'h-[164px] rounded-lg bg-zinc-900/40 border border-zinc-800/50' : 'h-[42px] rounded-md bg-zinc-900/35')} />
        ))}
      </div>
    );
  }

  const turnOrder = sortDir === 'asc' ? t('Ascending. Click to turn the order around.') : t('Descending. Click to turn the order around.');

  return (
    <section className="w-72 2xl:w-84 shrink-0 bg-zinc-900/60 border-r border-zinc-800/90 flex flex-col h-full select-none">
      {/* Search & Controls */}
      <div className="p-3 border-b border-zinc-800/80 space-y-2">
        <div className="relative">
          <Search className="w-4 h-4 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            aria-label={t('Search maps')}
            onChange={(e) => onChangeSearchQuery(e.target.value)}
            placeholder={t('Search (e.g. ctf_cs props>300 tex:ananas)')}
            className="w-full bg-zinc-950 border border-zinc-800 rounded-md pl-8.5 pr-12 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-emerald-500/70"
          />
          <button
            type="button"
            onClick={() => setShowSearchHelp((v) => !v)}
            aria-label={t('How to search')}
            aria-expanded={showSearchHelp}
            title={t('How to search more exactly (e.g. props>300, tex:, is:fav…)')}
            className={`absolute right-7 top-1/2 -translate-y-1/2 cursor-pointer ${
              showSearchHelp ? 'text-emerald-300' : 'text-zinc-500 hover:text-zinc-300'
            }`}
          >
            <HelpCircle className="w-3.5 h-3.5" />
          </button>
          {searchQuery && (
            <button
              onClick={() => onChangeSearchQuery('')}
              aria-label={t('Clear search')}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-300 text-xs cursor-pointer"
            >
              ✕
            </button>
          )}
        </div>

        {showSearchHelp && (
          <div className="bg-zinc-950 border border-zinc-800 rounded-md p-2 space-y-1 text-[10px] text-zinc-400">
            <div className="text-zinc-300 font-semibold">{t('Filters (click to add):')}</div>
            {searchExamples().map(([example, hint]) => (
              <button
                key={example}
                type="button"
                onClick={() => onChangeSearchQuery(`${searchQuery.trim()} ${example}`.trim())}
                className="w-full text-left flex gap-2 hover:bg-zinc-900 rounded px-1 py-0.5 cursor-pointer"
              >
                <code className="text-emerald-300 shrink-0">{example}</code>
                <span className="truncate">{hint}</span>
              </button>
            ))}
            <div>{t('Words without a colon search the name, title, texture and scenery names.')}</div>
          </div>
        )}

        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-1.5 text-xs">
            <span className="shrink-0 text-zinc-500 text-[11px]">{t('Sort:')}</span>
            <select
              aria-label={t('Sort:')}
              value={sortField}
              onChange={(e) => onChangeSort(e.target.value as MapSortField, naturalOrder(e.target.value as MapSortField))}
              title={sortField === 'rating' ? t("Your rating counts. Where you gave none, the AI's estimate does.") : undefined}
              className="min-w-0 flex-1 bg-zinc-950 border border-zinc-800 rounded px-2 py-1 text-xs text-zinc-200 focus:outline-none focus:border-emerald-500/60"
            >
              <option value="name">{t('Name')}</option>
              <option value="polys">{t('Polygons')}</option>
              <option value="props">{t('Sceneries')}</option>
              <option value="width">{t('Width')}</option>
              <option value="height">{t('Height')}</option>
              <option value="size">{t('File size')}</option>
              <option value="mtime">{t('Date of change')}</option>
              <option value="rating">{t('Rating')}</option>
            </select>
            <button
              type="button"
              onClick={() => onChangeSort(sortField, sortDir === 'asc' ? 'desc' : 'asc')}
              title={turnOrder}
              aria-label={turnOrder}
              className="shrink-0 rounded border border-zinc-800 bg-zinc-950 p-1.5 text-zinc-400 hover:text-zinc-200 cursor-pointer"
            >
              {sortDir === 'asc' ? <ArrowUp className="h-3.5 w-3.5" /> : <ArrowDown className="h-3.5 w-3.5" />}
            </button>
          </div>

          <div className="flex shrink-0 items-center bg-zinc-950 border border-zinc-800 rounded p-0.5">
            <button
              onClick={() => onChangeViewMode('list')}
              title={t('Show as a list')}
              aria-label={t('Show as a list')}
              aria-pressed={viewMode === 'list'}
              className={`p-1 rounded cursor-pointer ${
                viewMode === 'list'
                  ? 'bg-zinc-800 text-emerald-400'
                  : 'text-zinc-500 hover:text-zinc-300'
              }`}
            >
              <List className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => onChangeViewMode('grid')}
              title={t('Show as pictures')}
              aria-label={t('Show as pictures')}
              aria-pressed={viewMode === 'grid'}
              className={`p-1 rounded cursor-pointer ${
                viewMode === 'grid'
                  ? 'bg-zinc-800 text-emerald-400'
                  : 'text-zinc-500 hover:text-zinc-300'
              }`}
            >
              <LayoutGrid className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <ActiveFilters filters={activeFilters} onClearAll={onClearFilters} />

        <div className="flex items-center justify-between gap-2 pt-1 border-t border-zinc-800/60 text-[11px]">
          <span className="text-zinc-400">
            {t('Results:')}{' '}
            <strong className="text-zinc-200 font-mono">
              {totalFiltered.toLocaleString(locale)}
            </strong>
          </span>
          <button
            type="button"
            onClick={onSelectAllResults}
            disabled={totalFiltered === 0}
            className="px-1.5 py-0.5 rounded text-violet-200 hover:bg-violet-500/20 disabled:opacity-40 cursor-pointer"
          >
            {t('Select all results')}
          </button>
          <button
            type="button"
            onClick={onPackResults}
            disabled={totalFiltered === 0}
            title={t('Pack these maps')}
            aria-label={t('Pack these maps')}
            className="p-1 rounded text-violet-200 hover:bg-violet-500/20 disabled:opacity-40 cursor-pointer"
          >
            <Package className="w-3.5 h-3.5" />
          </button>
        </div>
        <RateButton onOpen={onOpenTrainingLibrary} />
      </div>
      {selectionBar && <div ref={barRef}>{selectionBar}</div>}

      {listError && totalFiltered > 0 && (
        <div role="alert" className="flex items-center justify-between gap-2 border-b border-red-900 bg-red-950/60 px-3 py-1.5 text-xs text-red-200">
          <span className="min-w-0 break-words">{t('Could not load the map list: {error}', { error: listError })}</span>
          {retry}
        </div>
      )}
      {/* Virtualized Results Container */}
      <div
        ref={scrollRef}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        className="flex-1 overflow-y-auto py-2 relative"
      >
        {listError && totalFiltered === 0 ? (
          <div className="h-48 flex flex-col items-center justify-center gap-2 text-center px-4 text-red-300 text-xs">
            <span>{t('Could not load the map list: {error}', { error: listError })}</span>
            {retry}
          </div>
        ) : totalFiltered === 0 ? (
          <div className="h-48 flex flex-col items-center justify-center gap-2 text-center px-4 text-zinc-500 text-xs">
            <span>{t('No maps match the selected filters.')}</span>
            {(activeFilters.length > 0 || searchQuery.trim() !== '') && <ClearAllFilters onClear={onClearFilters} />}
          </div>
        ) : (
          <div style={{ height: totalHeightPx, position: 'relative', width: '100%' }}>
            {renderedRows}
          </div>
        )}
      </div>
    </section>
  );
};
