import type { IndexMetaResponse, MapCompactEntry, MapIndexEntry, MapSortField, StatusFilterMode } from '@shared/apiTypes';
import { MOST_SELECTED } from '@shared/nearCopyTypes';
import { OWN_WORDS, type SavedView } from '@shared/savedViews';
import { TRAINING_MODES } from '@shared/trainingLabels';
import type { LibraryToolsTab } from '../components/LibraryToolsModal';
import type { WorkshopTab } from '../components/MapWorkshopModal';
import type { ScreenshotMode } from '../components/ScreenshotModal';
import type { SettingsPart } from '../components/SettingsModal';
import { locale, t, tName } from '../i18n';
import type { PaletteCommand } from './commandSearch';
import { plain } from './commandSearch';
import { jobRequest } from './jobRequest';
import { aiCategoryName } from './modeNames';
import { ownWordName, statusName, WEATHERS, type useLibraryFilters } from './useLibraryFilters';

/** What the program does whether a map is edited or not */
export function programCommands({ onSettings, onRestart, onNewMap, onGallery, onOpenProject, onAddMaps }: {
  onSettings: (part?: SettingsPart) => void;
  /** Only when the program can start itself again */
  onRestart?: () => void;
  onNewMap: () => void;
  onGallery: () => void;
  onOpenProject: () => void;
  onAddMaps: () => void;
}): PaletteCommand[] {
  const program = t('Program'), settings = t('Settings');
  return [
    { id: 'new', label: t('New map and Map AI'), category: program, words: t('draw, generate, create, empty map, artificial intelligence'), run: onNewMap },
    { id: 'gallery', label: t('Gallery of drawings'), category: program, words: t('draw many, overnight, queue, stars, Map AI'), run: onGallery },
    { id: 'project', label: t('Open project file'), category: program, words: t('load, saved work'), run: onOpenProject },
    { id: 'add-maps', label: t('Add maps from a ZIP, RAR or 7z'), category: program, words: t('download, pack, archive, import, new maps, unpack'), run: onAddMaps },
    { id: 'settings', label: settings, category: program, words: t('options, preferences'), run: () => onSettings() },
    { id: 'settings-problems', label: t('Problems'), category: settings, words: t('errors, messages, log, what works, Python, graphics card, help'), run: () => onSettings('problems') },
    { id: 'settings-sources', label: t('Extra map archives and collections (.pms)'), category: settings, words: t('folder, add maps, source, download, zip'), run: () => onSettings('sources') },
    { id: 'settings-language', label: 'Language / Język', category: settings, words: t('translation, words, English, Polish'), run: () => onSettings('language') },
    { id: 'settings-management', label: t('Allow renaming and deleting map files'), category: settings, words: t('delete, rename, permission'), run: () => onSettings('management') },
    { id: 'settings-copies', label: t('Copies of your work'), category: settings, words: t('backup, second disk, restore ratings'), run: () => onSettings('copies') },
    { id: 'training', label: t('AI training'), category: settings, words: t('learn, teach, icons, password, administration'), run: () => { window.open('/admin', '_blank', 'noopener'); } },
    { id: 'restart', label: t('Restart the program'), category: program, words: t('update, start again, close'),
      missing: onRestart ? null : t('Start it with its start file for this'), run: () => onRestart?.() },
  ];
}

interface LibraryCommands {
  meta: IndexMetaResponse | null;
  /** The map lists are being read */
  busy: boolean;
  /** The open map, once it is loaded */
  map: MapIndexEntry | null;
  versions: Array<{ id: string; baseName: string }>;
  ticked: number;
  managing: boolean;
  filters: ReturnType<typeof useLibraryFilters>;
  viewMode: 'list' | 'grid';
  onRefresh: () => void;
  onRate: () => void;
  onPrefixes: () => void;
  onCleanUp: (tab: LibraryToolsTab) => void;
  onWorkshop: (what: { tab?: WorkshopTab; forList?: boolean }) => void;
  onScreenshot: (mode: ScreenshotMode) => void;
  onFindSimilar: () => void;
  onEdit: () => void;
  onRename: () => void;
  onDelete: () => void;
  /** Not given while there is nothing to undo */
  onUndo?: () => void;
  onFavorite: () => void;
  onShowFile: () => void;
  onDrawOnPlan: () => void;
  onCompareWith: (id: string) => void;
  onCompareTicked: () => void;
  onDeleteTicked: () => void;
  onPack: () => void;
  /** So many maps the list shows, and a pack of them */
  shown: number;
  onPackShown: () => void;
  onServer: () => void;
  onServerTicked: () => void;
  onTickAll: () => void;
  onClearTicked: () => void;
  onTogglePanel: (panel: 'sidebar' | 'inspector') => void;
  onViewMode: (mode: 'list' | 'grid') => void;
  onSort: (field: MapSortField) => void;
  views: SavedView[];
  onShowView: (view: SavedView) => void;
}

/** Everything the library can do, under the names its buttons and lists have */
export function libraryCommands(app: LibraryCommands): PaletteCommand[] {
  const { meta, map, filters } = app;
  const show = t('Show'), one = t('This map'), many = t('Selected maps'), clean = t('Clean-up'), order = t('Sort'), look = t('Program');
  const noMap = map ? null : t('Open a map first'), noTicks = app.ticked ? null : t('Tick maps on the list first');
  const files = app.managing ? null : t('Switch it on in Settings first');
  const notRead = meta && !app.busy ? null : t('The maps are still being read');
  const status = (mode: StatusFilterMode, words?: string): PaletteCommand =>
    ({ id: 'show-' + mode, label: statusName(mode), category: show, words, run: () => filters.setStatusFilter(mode) });
  const tidy = (tab: LibraryToolsTab, label: string, words: string): PaletteCommand =>
    ({ id: 'clean-' + tab, label, category: clean, words, missing: tab === 'archive' ? null : notRead, run: () => app.onCleanUp(tab) });
  const repair = (tab: WorkshopTab, label: string, words: string): PaletteCommand =>
    ({ id: 'repair-' + tab, label, category: one, words, missing: noMap, run: () => app.onWorkshop({ tab }) });
  const sort = (field: MapSortField, label: string): PaletteCommand => ({ id: 'sort-' + field, label, category: order, run: () => app.onSort(field) });

  return [
    { id: 'rate', label: t('Rate and sort'), category: look, words: t('stars, ratings, categories, exclude, uncertain, training results'), run: app.onRate },
    { id: 'refresh', label: t('Refresh'), category: look, words: t('scan, read again, new files'), missing: notRead, run: app.onRefresh },
    { id: 'prefixes', label: t('Manage prefixes'), category: look, words: t('beginnings of names, modes, rules, series'), run: app.onPrefixes },
    { id: 'view-list', label: t('Show as a list'), category: look, words: t('rows, view'), run: () => app.onViewMode('list') },
    { id: 'view-grid', label: t('Show as pictures'), category: look, words: t('thumbnails, tiles, view'), run: () => app.onViewMode('grid') },
    { id: 'panel-sidebar', label: t('Show or hide the categories panel'), category: look, words: t('left, hide, show, sidebar'), run: () => app.onTogglePanel('sidebar') },
    { id: 'panel-inspector', label: t('Show or hide the details panel'), category: look, words: t('right, hide, show, information'), run: () => app.onTogglePanel('inspector') },

    { id: 'map-edit', label: t('Edit map'), category: one, words: t('editor, change, polygons'), missing: noMap, run: app.onEdit },
    { id: 'map-rename', label: t('Rename'), category: one, shortcut: 'F2', words: t('name, call'), missing: files ?? noMap, run: app.onRename },
    { id: 'map-delete', label: t('Delete'), category: one, shortcut: 'Del', words: t('trash, bin, remove, throw away'), missing: files ?? noMap, run: app.onDelete },
    { id: 'undo-files', label: t('Undo the last deletion'), category: look, shortcut: 'Backspace', words: t('bring back, restore, deleted by mistake'),
      missing: app.onUndo ? null : t('Nothing was deleted since the program was opened'), run: () => app.onUndo?.() },
    { id: 'map-favorite', label: map?.favorite ? t('Remove from favourites') : t('Add to favourites'), category: one, words: t('star, mark, like'), missing: noMap, run: app.onFavorite },
    { id: 'map-folder', label: t('Show the map file in its folder'), category: one, words: t('open, file, disk, explorer'), missing: noMap, run: app.onShowFile },
    { id: 'map-plan', label: t('Draw on the plan of this map'), category: one, words: t('Map AI, similar, generate'), missing: noMap, run: app.onDrawOnPlan },
    { id: 'map-screenshot', label: t('Screenshot'), category: one, words: t('picture, photo, save, png'), missing: noMap, run: () => app.onScreenshot('single') },
    { id: 'map-film', label: t('Make a short film'), category: one, words: t('video, record, animation'), missing: noMap, run: () => app.onScreenshot('film') },
    { id: 'map-similar', label: t('Find similar maps'), category: one, words: t('copies, alike, search'), missing: app.ticked ? null : noMap, run: app.onFindSimilar },
    ...app.versions.map(({ id, baseName }): PaletteCommand => ({ id: 'compare-' + id, label: t('Compare with {name}', { name: baseName }), category: one, words: t('version, difference'), run: () => app.onCompareWith(id) })),
    { id: 'repair', label: t('Repair and optimize'), category: one, words: t('workshop, fix, broken'), missing: noMap, run: () => app.onWorkshop({}) },
    repair('optimize', t('Merge layers or archive'), t('limit, too many sceneries, join, faster')),
    repair('missing', t('Missing scenery'), t('files, download, not found')),
    repair('walls', t('Wall protection'), t('fly through, colliders, holes')),
    repair('fix', t('Scenery sizes 1.7.1'), t('big, small, wrong size, new version of the game')),

    { id: 'map-server', label: t('Make ready for a server'), category: one, words: t('smap, zip, share, server'), missing: noMap, run: app.onServer },

    { id: 'ticked-all', label: t('Select all results'), category: many, words: t('tick, everything'), run: app.onTickAll },
    { id: 'ticked-clear', label: t('Clear selection'), category: many, words: t('untick, none'), missing: noTicks, run: app.onClearTicked },
    { id: 'ticked-compare', label: t('Compare'), category: many, words: t('differences, side by side'),
      missing: app.ticked >= 2 && app.ticked <= MOST_SELECTED ? null : t('Tick 2 to {most} maps first', { most: MOST_SELECTED }), run: app.onCompareTicked },
    { id: 'ticked-delete', label: t('Delete'), category: many, words: t('trash, bin, remove, throw away'), missing: files ?? noTicks, run: app.onDeleteTicked },
    { id: 'ticked-screenshots', label: t('Make screenshots'), category: many, words: t('pictures, many, batch'), missing: noTicks, run: () => app.onScreenshot('batch') },
    { id: 'ticked-sheet', label: t('One picture with all of them'), category: many, words: t('overview, sheet, collage'), missing: noTicks, run: () => app.onScreenshot('sheet') },
    { id: 'ticked-repair', label: t('Repair and optimize'), category: many, words: t('workshop, fix, broken'), missing: noTicks, run: () => app.onWorkshop({ forList: true }) },
    { id: 'shown-pack', label: t('Pack these maps'), category: show, words: t('pack of the filter, zip, share, all shown maps'), missing: app.shown ? null : t('The list shows no map'), run: app.onPackShown },
    { id: 'ticked-pack', label: t('Build a map pack'), category: many, words: t('smap, zip, share, server'), run: app.onPack },
    { id: 'ticked-server', label: t('Make ready for a server'), category: many, words: t('smap, zip, share, server'), missing: noTicks, run: app.onServerTicked },

    tidy('near', t('Near copies'), t('duplicates, twins, the same map')),
    tidy('duplicates', t('Verified duplicates'), t('exact copies, twice')),
    tidy('unused', t('Unused sceneries'), t('pictures nobody uses, space on the disk')),
    tidy('deleted', t('Bin'), t('trash, deleted maps, bring back, restore, undo')),
    tidy('faults', t('Faults in maps'), t('check, broken, repair, fall through, collision, holes in walls, bots')),
    tidy('names', t('Names with a random ending'), t('rename, letters, numbers')),
    tidy('pictures', t('Similar pictures'), t('scenery, copies of pictures')),
    tidy('case', t('Letter case (Linux)'), t('capital letters, server')),
    tidy('archive', t('Clean archive'), t('sort an old collection, folder of maps')),

    status('all', t('everything, no filter')),
    ...(['custom', 'vanilla', 'in_pack', 'broken', 'incompatible', 'duplicates', 'favorites'] as const).map((mode) => status(mode)),
    ...(meta?.modeGroups ?? []).map((group): PaletteCommand => ({ id: 'group-' + group.id, label: tName(group.name), category: show, words: group.prefixes.map((p) => p.prefix).join(' '),
      run: () => { filters.clearCategories(); filters.toggleCategory('group', group.id, true); } })),
    ...[...TRAINING_MODES, 'uncertain', 'unknown'].map((id): PaletteCommand => ({ id: 'ai-' + id, label: t('AI: {category}', { category: aiCategoryName(id) }), category: show,
      run: () => { filters.clearCategories(); filters.toggleCategory('ai', id, true); } })),
    ...[3, 4, 5].map((n): PaletteCommand => ({ id: 'stars-' + n, label: t('At least {n} ★', { n: n.toLocaleString(locale) }), category: show, words: t('stars, rating, best'), run: () => filters.setAiMinStars(n) })),
    ...OWN_WORDS.map((word): PaletteCommand => ({ id: 'word-' + word, label: ownWordName(word), category: show, words: t('stars, rating, my ratings'), run: () => filters.setOwnWord(word) })),
    ...app.views.map((view): PaletteCommand => ({ id: 'view-' + view.id, label: view.name, category: t('Saved views'), words: t('stars, rating, my ratings'), run: () => app.onShowView(view) })),
    ...(meta && meta.sources.length > 1 ? meta.sources : []).map((source): PaletteCommand => ({ id: 'source-' + source.id, label: tName(source.label), category: show, words: t('source, folder'),
      run: () => { if (!filters.selectedSourceIds.includes(source.id)) filters.toggleSource(source.id); } })),
    ...(meta?.userTags ?? []).map(({ tag }): PaletteCommand => ({ id: 'tag-' + tag, label: '#' + tag, category: show, words: t('your tag'), run: () => filters.searchTag(tag) })),
    ...WEATHERS.map(([weather, name]): PaletteCommand => ({ id: 'weather-' + weather, label: t(name), category: show, words: t('weather'), run: () => filters.setExtraFilters((now) => ({ ...now, weather })) })),
    { id: 'show-colliders', label: t('Has colliders'), category: show, run: () => filters.setExtraFilters((now) => ({ ...now, requireColliders: true })) },
    { id: 'show-waypoints', label: t('Has bot waypoints'), category: show, run: () => filters.setExtraFilters((now) => ({ ...now, requireWaypoints: true })) },
    { id: 'show-case', label: t('Letter case mismatch (Linux)'), category: show, run: () => filters.setExtraFilters((now) => ({ ...now, requireCaseMismatch: true })) },
    { id: 'show-clear', label: t('Clear all filters'), category: show, words: t('everything, no filter'), missing: filters.active.length ? null : t('No filter is on'), run: filters.clearAll },

    sort('name', t('Name')), sort('polys', t('Polygons')), sort('props', t('Sceneries')), sort('width', t('Width')), sort('height', t('Height')),
    sort('size', t('File size')), sort('mtime', t('Date of change')), sort('rating', t('Rating')),
  ];
}

const MOST_MAPS = 12;
/** Maps with this in their name, those that begin with it first */
export async function mapsNamed(name: string, open: (id: string) => void): Promise<PaletteCommand[]> {
  const { items } = await jobRequest<{ items: MapCompactEntry[] }>('/api/maps/query', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ searchQuery: `name:"${name.replaceAll('"', '')}"`, sortField: 'name', sortDir: 'asc', offset: 0, limit: 300 }) });
  const text = plain(name), begins = (map: MapCompactEntry) => Number(!plain(map.baseName).startsWith(text));
  return [...items].sort((a, b) => begins(a) - begins(b)).slice(0, MOST_MAPS)
    .map((map) => ({ id: 'open:' + map.id, label: map.baseName, category: t('Map'), run: () => open(map.id) }));
}
