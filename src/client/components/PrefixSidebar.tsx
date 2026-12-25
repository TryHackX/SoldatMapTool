import type { ReactNode } from 'react';
import { memoIgnoringCallbacks } from '../editor/memoIgnoringCallbacks';
import type {
  MapQueryRequest,
  ModeGroupCountItem,
  OwnWordFilter,
  SourceCountItem,
  StatusFilterMode,
  UnavailableSource,
  UserTagCount,
} from '@shared/apiTypes';
import { AlertTriangle, Ban, Bot, ChevronDown, ChevronRight, CircleDot, CloudRain, Copy, HardDrive, Search, Star, Tag, Tags, UserCheck } from 'lucide-react';
import { OWN_WORDS } from '@shared/savedViews';
import { locale, t, tName, tr } from '../i18n';
import { ownWordName, prefixName, statusName, WEATHERS, type ExtraFilterState, type SidebarView } from '../utils/useLibraryFilters';
import { AiCategoryList } from './AiCategoryList';
import { MenuItem } from './Menu';
import { SavedViews, type SavedViewsProps } from './SavedViews';
import { SidebarRow } from './SidebarRow';

const RATINGS = [0, 1, 2, 3, 3.5, 4, 4.5];
const HEADING = 'text-[10px] font-semibold uppercase tracking-wider text-zinc-500';
/** Longer built-in names are cut off beside their number: the row shows the short one and the tooltip the whole one */
const LONGEST_NAME = 22;

interface PrefixSidebarProps extends SavedViewsProps {
  totalMaps: number;
  customMapsCount: number;
  vanillaMapsCount: number;
  brokenMapsCount: number;
  duplicateMapsCount: number;
  incompatibleMapsCount: number;
  caseMismatchMapsCount: number;
  favoriteMapsCount: number;
  selectedCount: number;
  userTags: UserTagCount[];
  onSearchTag: (tag: string) => void;

  modeGroups: ModeGroupCountItem[];
  sources: SourceCountItem[];
  /** Folders the last scan could not read */
  unavailableSources: UnavailableSource[];

  selectedModeGroupIds: string[];
  selectedPrefixes: string[];
  selectedSourceIds: string[];

  onToggleModeGroup: (groupId: string, multi: boolean) => void;
  onTogglePrefix: (prefix: string, multi: boolean) => void;
  onToggleSource: (sourceId: string) => void;
  onClearCategories: () => void;
  /** Ticks every map the query finds */
  onSelectMaps: (query: MapQueryRequest) => void;
  onOpenPrefixStudio: () => void;

  statusFilter: StatusFilterMode;
  onChangeStatusFilter: (mode: StatusFilterMode) => void;
  extraFilters: ExtraFilterState;
  onChangeExtraFilters: (next: ExtraFilterState) => void;
  onOpenCaseTools: () => void;

  /** "AI" tab: categories by the recognition model instead of prefixes */
  aiCategories: string[];
  onToggleAiCategory: (id: string, multi: boolean) => void;
  aiMinStars: number;
  onChangeAiMinStars: (value: number) => void;
  /** Maps he has rated, has excluded, or neither */
  ownWord?: OwnWordFilter;
  onChangeOwnWord: (word?: OwnWordFilter) => void;
  aiRefreshKey: unknown;

  view: SidebarView;
  onChangeView: (patch: Partial<SidebarView>) => void;
}

function FoldHead({ open, onToggle, children }: { open: boolean; onToggle: () => void; children: ReactNode }) {
  const Arrow = open ? ChevronDown : ChevronRight;
  return (
    <button type="button" onClick={onToggle} aria-expanded={open}
      className="flex w-full items-center gap-1.5 rounded px-1 py-1 text-xs text-zinc-300 hover:bg-zinc-800/70 cursor-pointer">
      <Arrow className="h-3.5 w-3.5 text-zinc-500" />
      {children}
    </button>
  );
}

function FilterCheck({ checked, onChange, icon, children }: { checked: boolean; onChange: (on: boolean) => void; icon?: ReactNode; children: ReactNode }) {
  return (
    <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer hover:text-zinc-100">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="rounded border-zinc-700 bg-zinc-900 text-emerald-500 focus:ring-0" />
      {icon}
      {children}
    </label>
  );
}

// The window around it draws again with every key of the search and every step of a loading map
export const PrefixSidebar = memoIgnoringCallbacks(function PrefixSidebar({
  totalMaps,
  customMapsCount,
  vanillaMapsCount,
  brokenMapsCount,
  duplicateMapsCount,
  incompatibleMapsCount,
  caseMismatchMapsCount,
  favoriteMapsCount,
  selectedCount,
  userTags,
  onSearchTag,
  modeGroups,
  sources,
  unavailableSources,
  selectedModeGroupIds,
  selectedPrefixes,
  selectedSourceIds,
  onToggleModeGroup,
  onTogglePrefix,
  onToggleSource,
  onClearCategories,
  onSelectMaps,
  onOpenPrefixStudio,
  statusFilter,
  onChangeStatusFilter,
  extraFilters,
  onChangeExtraFilters,
  onOpenCaseTools,
  aiCategories,
  onToggleAiCategory,
  aiMinStars,
  onChangeAiMinStars,
  ownWord,
  onChangeOwnWord,
  aiRefreshKey,
  view: { tab: navTab, groups: expandedGroups, search: prefixQuery, problems: problemsOpen, moreFilters: filtersOpen },
  onChangeView,
  ...savedViews
}: PrefixSidebarProps) {

  // Names are matched as displayed (in the active language)
  const q = prefixQuery.trim().toLowerCase();
  const shownGroups = !q ? modeGroups : modeGroups.flatMap((g) => {
    if (tName(g.name).toLowerCase().includes(q) || tName(g.shortName).toLowerCase().includes(q)) return [g];
    const prefixes = g.prefixes.filter((p) => prefixName(p.prefix).toLowerCase().includes(q));
    return prefixes.length > 0 ? [{ ...g, prefixes }] : [];
  });
  const categoryCount = selectedModeGroupIds.length + selectedPrefixes.length + aiCategories.length;
  const managePrefixes = <MenuItem icon={<Tags className="h-3.5 w-3.5" />} onSelect={onOpenPrefixStudio}>{t('Manage prefixes')}</MenuItem>;

  // A filter that is on stays visible, whatever its number: otherwise the list would be empty for no reason
  const shown = ({ mode, count }: { mode: StatusFilterMode; count: number }) => count > 0 || statusFilter === mode;
  const scopes = ([
    { mode: 'all', count: totalMaps },
    { mode: 'custom', count: customMapsCount },
    { mode: 'vanilla', count: vanillaMapsCount },
    { mode: 'in_pack', count: selectedCount },
  ] as const).filter((scope) => scope.mode === 'all' || shown(scope));
  const problems = ([
    { mode: 'broken', count: brokenMapsCount, icon: <AlertTriangle className="w-3.5 h-3.5 text-amber-400" /> },
    { mode: 'incompatible', count: incompatibleMapsCount, icon: <Ban className="w-3.5 h-3.5 text-red-400" /> },
    { mode: 'duplicates', count: duplicateMapsCount, icon: <Copy className="w-3.5 h-3.5 text-orange-400" /> },
  ] as const).filter(shown);
  const favorites = statusFilter === 'favorites';
  const moreCount = [favorites, extraFilters.weather !== 'any', extraFilters.requireColliders, extraFilters.requireWaypoints,
    extraFilters.requireCaseMismatch].filter(Boolean).length;
  const changeExtra = (patch: Partial<ExtraFilterState>) => onChangeExtraFilters({ ...extraFilters, ...patch });

  return (
    <aside className="w-64 2xl:w-72 shrink-0 bg-zinc-900/90 border-r border-zinc-800/90 flex flex-col h-full select-none">
      <div className="p-2.5 border-b border-zinc-800/80 space-y-2">
        <div role="group" aria-label={t('Show')} className="flex flex-wrap gap-1">
          {scopes.map(({ mode, count }) => (
            <button key={mode} type="button" aria-pressed={statusFilter === mode} onClick={() => onChangeStatusFilter(mode)}
              className={`flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] transition-colors cursor-pointer ${
                statusFilter === mode
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-100'
                  : `border-zinc-800 bg-zinc-950/60 hover:bg-zinc-800 ${mode === 'in_pack' ? 'text-violet-200' : 'text-zinc-300'}`
              }`}>
              {statusName(mode)}
              <span className="font-mono text-[10px] text-zinc-400">{count.toLocaleString(locale)}</span>
            </button>
          ))}
        </div>

        <label className="flex items-center gap-2 text-xs text-zinc-300" title={t("Your rating counts. Where you gave none, the AI's estimate does.")}>
          <Star className="h-3.5 w-3.5 shrink-0 text-amber-300" />
          <span className="shrink-0">{t('Stars')}</span>
          <select value={aiMinStars} onChange={(e) => onChangeAiMinStars(Number(e.target.value))}
            className={`min-w-0 flex-1 rounded border bg-zinc-950 px-1.5 py-0.5 text-zinc-200 focus:outline-none focus:border-emerald-500/60 ${aiMinStars > 0 ? 'border-emerald-500/40' : 'border-zinc-800'}`}>
            {(RATINGS.includes(aiMinStars) ? RATINGS : [...RATINGS, aiMinStars].sort()).map((n) => (
              <option key={n} value={n}>{n === 0 ? t('Any') : t('At least {n} ★', { n: n.toLocaleString(locale) })}</option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2 text-xs text-zinc-300" title={t('Unrated are the maps without your stars that you have not excluded either.')}>
          <UserCheck className="h-3.5 w-3.5 shrink-0 text-emerald-300" />
          <span className="shrink-0">{t('Your rating')}</span>
          <select aria-label={t('Your rating')} value={ownWord ?? ''} onChange={(e) => onChangeOwnWord(OWN_WORDS.find((word) => word === e.target.value))}
            className={`min-w-0 flex-1 rounded border bg-zinc-950 px-1.5 py-0.5 text-zinc-200 focus:outline-none focus:border-emerald-500/60 ${ownWord ? 'border-emerald-500/40' : 'border-zinc-800'}`}>
            <option value="">{t('All maps')}</option>
            {OWN_WORDS.map((word) => <option key={word} value={word}>{ownWordName(word)}</option>)}
          </select>
        </label>

        {/* A click adds `tag:<name>` to the map search */}
        {userTags.length > 0 && (
          <div>
            <div className={HEADING + ' mb-1 px-1 flex items-center gap-1'}>
              <Tag className="w-3 h-3" /> {t('Your tags ({n})', { n: userTags.length })}
            </div>
            <div className="flex flex-wrap gap-1 max-h-24 overflow-y-auto">
              {userTags.map((userTag) => (
                <button
                  key={userTag.tag}
                  type="button"
                  onClick={() => onSearchTag(userTag.tag)}
                  title={t('Show maps tagged “{tag}” (adds tag:{tag} to the search)', { tag: userTag.tag })}
                  className="px-1.5 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 border border-zinc-700/60 text-[10px] text-zinc-200 cursor-pointer"
                >
                  #{userTag.tag} <span className="font-mono text-zinc-500">{userTag.count}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {sources.length > 1 && (
          <div>
            <div className={HEADING + ' mb-1 px-1 flex items-center gap-1'}>
              <HardDrive className="w-3 h-3" /> {t('Map sources ({n})', { n: sources.length })}
            </div>
            <div className="flex flex-wrap gap-1">
              {sources.map((src) => {
                const active = selectedSourceIds.includes(src.id);
                return (
                  <button
                    key={src.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onToggleSource(src.id)}
                    title={src.path}
                    className={`px-2 py-0.5 rounded text-[10px] font-medium border truncate max-w-full cursor-pointer ${
                      active
                        ? 'bg-sky-500/20 border-sky-500/50 text-sky-200'
                        : 'bg-zinc-950/60 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {tName(src.label)} ({src.count.toLocaleString(locale)})
                  </button>
                );
              })}
            </div>
          </div>
        )}
        {unavailableSources.map((source) => (
          <p key={source.id} title={source.path} className="px-1 text-[11px] leading-snug text-amber-200 break-words">
            {t('Map folder {name} cannot be read, so its maps are not in the list.', { name: tName(source.label) })}
          </p>
        ))}
        <SavedViews {...savedViews} />
      </div>

      <div className="flex-1 min-h-0 flex flex-col p-2.5 border-b border-zinc-800/80">
        <div className="flex items-center justify-between gap-1 mb-2 px-0.5">
          <span className="flex items-center gap-1.5">
            <span className={HEADING}>{t('Categories')}</span>
            {categoryCount > 0 && (
              <button type="button" onClick={onClearCategories} className="text-[10px] text-emerald-400 hover:text-emerald-300 font-medium cursor-pointer">
                {t('Clear ({n})', { n: categoryCount })}
              </button>
            )}
          </span>
          <button type="button" onClick={onOpenPrefixStudio} title={t('Which beginnings of map names belong to which mode')}
            className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200 cursor-pointer">
            <Tags className="w-3 h-3" />
            {t('Manage prefixes')}
          </button>
        </div>

        <div className="grid grid-cols-2 gap-0.5 bg-zinc-950 border border-zinc-800 rounded-md p-0.5 mb-2 text-[11px]">
          <button type="button" aria-pressed={navTab === 'modes'} onClick={() => onChangeView({ tab: 'modes' })} title={t('Categories by the beginning of the file name')}
            className={`py-1 rounded font-medium transition-colors cursor-pointer ${navTab === 'modes' ? 'bg-zinc-800 text-emerald-300' : 'text-zinc-400 hover:text-zinc-200'}`}>
            {t('Modes ({n})', { n: modeGroups.length })}
          </button>
          <button type="button" aria-pressed={navTab === 'ai'} onClick={() => onChangeView({ tab: 'ai' })}
            title={t('Your own category comes first. Maps without one stand where the AI puts them.')}
            className={`py-1 rounded font-medium transition-colors cursor-pointer flex items-center justify-center gap-1 ${
              navTab === 'ai'
                ? 'bg-zinc-800 text-cyan-300'
                : aiCategories.length > 0 ? 'text-cyan-300 hover:text-cyan-200' : 'text-zinc-400 hover:text-zinc-200'
            }`}>
            <Bot className="w-3 h-3" />
            {t('AI')}
          </button>
        </div>

        {navTab === 'modes' && (
          <div className="relative mb-1.5">
            <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={prefixQuery}
              onChange={(e) => onChangeView({ search: e.target.value })}
              placeholder={t('Search (RSCS, tw_, ctf_cs_, kz_...)')}
              className="w-full bg-zinc-950/80 border border-zinc-800 rounded-md pl-8 pr-6 py-1 text-xs text-zinc-200 placeholder:text-zinc-600 focus:outline-none focus:border-emerald-500/60"
            />
            {prefixQuery && (
              <button
                type="button"
                onClick={() => onChangeView({ search: '' })}
                aria-label={t('Clear prefix search')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-300 text-xs"
              >
                ✕
              </button>
            )}
          </div>
        )}

        <div className="text-[10px] text-zinc-500 mb-1.5 px-1">
          {tr('Click to filter • {ctrl}+click for several', { ctrl: <kbd className="text-zinc-400">Ctrl</kbd> })}
        </div>

        <div className="flex-1 overflow-y-auto space-y-0.5 pr-0.5">
          {navTab === 'ai' && (
            <AiCategoryList selected={aiCategories} alone={categoryCount === 1} onToggle={onToggleAiCategory} onSelectAll={(id) => onSelectMaps({ aiCategories: [id] })}
              minStars={aiMinStars} refreshKey={aiRefreshKey} />
          )}
          {navTab === 'modes' && shownGroups.length === 0 && (
            <p className="p-3 text-center text-[11px] text-zinc-500">{t('No category or prefix has this in its name.')}</p>
          )}
          {navTab === 'modes' &&
            shownGroups.map((grp) => {
              const isExpanded = Boolean(expandedGroups.includes(grp.id) || q);
              const hasSubList = grp.prefixes.length > 1 || (grp.prefixes.length === 1 && (grp.isCustom || !!q));
              const name = tName(grp.name);
              return (
                <div key={grp.id} className="space-y-0.5">
                  <SidebarRow active={selectedModeGroupIds.includes(grp.id)} alone={categoryCount === 1} more={managePrefixes} name={name} count={grp.count}
                    title={`${name}\n${grp.prefixes.slice(0, 12).map((p) => prefixName(p.prefix)).join(', ')}${grp.prefixes.length > 12 ? ' …' : ''}`}
                    onToggle={(multi) => onToggleModeGroup(grp.id, multi)} onSelectAll={() => onSelectMaps({ modeGroupIds: [grp.id] })}>
                    {hasSubList && !q ? (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onChangeView({ groups: expandedGroups.includes(grp.id) ? expandedGroups.filter((id) => id !== grp.id) : [...expandedGroups, grp.id] });
                        }}
                        aria-label={isExpanded ? t('Collapse {name}', { name }) : t('Expand {name}', { name })}
                        aria-expanded={isExpanded}
                        className="p-0.5 rounded hover:bg-zinc-700/70 text-zinc-400 shrink-0"
                      >
                        {isExpanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                      </button>
                    ) : (
                      <span className="w-4.5 shrink-0" />
                    )}
                    <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: grp.badgeColor }} />
                    <span className="font-medium truncate">{!grp.isCustom && name.length > LONGEST_NAME ? tName(grp.shortName) : name}</span>
                  </SidebarRow>

                  {isExpanded && hasSubList && (
                    <div className="pl-5 space-y-0.5 border-l border-zinc-800/80 ml-3">
                      {grp.prefixes.map(({ prefix, count }) => (
                        <SidebarRow key={prefix} small active={selectedPrefixes.includes(prefix)} alone={categoryCount === 1} more={managePrefixes} name={prefixName(prefix)} count={count}
                          onToggle={(multi) => onTogglePrefix(prefix, multi)} onSelectAll={() => onSelectMaps({ prefixes: [prefix] })}>
                          <span className="font-mono truncate">{prefixName(prefix)}</span>
                        </SidebarRow>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
        </div>
      </div>

      <div className="p-1.5 bg-zinc-950/40">
        {problems.length > 0 && (
          <div>
            <FoldHead open={problemsOpen} onToggle={() => onChangeView({ problems: !problemsOpen })}>{t('Problems')}</FoldHead>
            {problems.filter(({ mode }) => problemsOpen || statusFilter === mode).map(({ mode, count, icon }) => (
              <button key={mode} type="button" aria-pressed={statusFilter === mode} onClick={() => onChangeStatusFilter(statusFilter === mode ? 'all' : mode)}
                className={`flex w-full items-center gap-2 rounded-md border py-1 pl-6 pr-1.5 text-xs cursor-pointer ${
                  statusFilter === mode ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-100' : 'border-transparent text-zinc-300 hover:bg-zinc-800/70'
                }`}>
                {icon}
                <span className="flex-1 truncate text-left">{statusName(mode)}</span>
                <span className="font-mono text-[10px] text-zinc-400">{count.toLocaleString(locale)}</span>
              </button>
            ))}
          </div>
        )}
        <FoldHead open={filtersOpen} onToggle={() => onChangeView({ moreFilters: !filtersOpen })}>
          {t('More filters')}
          {moreCount > 0 && (
            <span title={t('Filters that are on')} className="rounded bg-emerald-500/20 px-1.5 font-mono text-[10px] text-emerald-200">{moreCount}</span>
          )}
        </FoldHead>
        {filtersOpen && (
          <div className="space-y-1.5 pb-1 pl-6 pr-1.5 pt-1">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="flex items-center gap-1.5 text-zinc-300">
                <CloudRain className="w-3.5 h-3.5 text-sky-400" />
                {t('Weather:')}
              </span>
              <select
                value={String(extraFilters.weather)}
                aria-label={t('Weather')}
                onChange={(e) => changeExtra({ weather: e.target.value === 'any' ? 'any' : Number(e.target.value) })}
                className="min-w-0 bg-zinc-900 border border-zinc-800 rounded px-2 py-0.5 text-xs text-zinc-200 focus:outline-none focus:border-emerald-500/60"
              >
                <option value="any">{t('Any weather')}</option>
                {WEATHERS.map(([value, name]) => <option key={value} value={value}>{t(name)}</option>)}
              </select>
            </div>
            <FilterCheck checked={extraFilters.requireColliders} onChange={(on) => changeExtra({ requireColliders: on })}
              icon={<CircleDot className="w-3.5 h-3.5 text-cyan-400" />}>{t('Has colliders')}</FilterCheck>
            <FilterCheck checked={extraFilters.requireWaypoints} onChange={(on) => changeExtra({ requireWaypoints: on })}
              icon={<Bot className="w-3.5 h-3.5 text-amber-400" />}>{t('Has bot waypoints')}</FilterCheck>
            <FilterCheck checked={favorites} onChange={(on) => onChangeStatusFilter(on ? 'favorites' : 'all')}
              icon={<Star className="w-3.5 h-3.5 text-yellow-400" />}>
              {statusName('favorites')} <span className="font-mono text-[10px] text-zinc-500">{favoriteMapsCount.toLocaleString(locale)}</span>
            </FilterCheck>
            {(caseMismatchMapsCount > 0 || extraFilters.requireCaseMismatch) && (
              <div className="flex items-center justify-between gap-2">
                <FilterCheck checked={extraFilters.requireCaseMismatch} onChange={(on) => changeExtra({ requireCaseMismatch: on })}>
                  <span className="text-[11px] text-orange-300">{t('Letter case mismatch (Linux)')}</span>{' '}
                  <span className="font-mono text-[10px] text-zinc-500">{caseMismatchMapsCount.toLocaleString(locale)}</span>
                </FilterCheck>
                <button
                  type="button"
                  onClick={onOpenCaseTools}
                  title={t('Show files whose letter case differs from the maps and fix their names')}
                  className="text-[10px] px-1.5 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-orange-200 cursor-pointer"
                >
                  {t('Fix…')}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  );
});
