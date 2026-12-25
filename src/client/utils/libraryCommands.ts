import type { IndexMetaResponse, MapCompactEntry, MapIndexEntry, MapSortField, StatusFilterMode } from '@shared/apiTypes';
import { MAP_WORKS } from '@shared/mapWork';
import { MOST_SELECTED } from '@shared/nearCopyTypes';
import { askOwnWord, GIVEN, type OwnWordFilter } from '@shared/ownWord';
import type { SavedView } from '@shared/savedViews';
import { TRAINING_MODES } from '@shared/trainingLabels';
import type { LibraryToolsTab } from '../components/LibraryToolsModal';
import type { WorkshopTab } from '../components/MapWorkshopModal';
import type { ScreenshotMode } from '../components/ScreenshotModal';
import type { SettingsPart } from '../components/SettingsModal';
import { locale, t, tName } from '../i18n';
import type { PaletteCommand } from './commandSearch';
import { plain } from './commandSearch';
import { jobRequest } from './jobRequest';
import { aiCategoryName, WORK_NAMES } from './modeNames';
import { ownWordParts, statusName, WEATHERS, type useLibraryFilters } from './useLibraryFilters';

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
  const program = t('program'), settings = t('settings');
  return [
    { id: 'new', label: t('new_map_and_map_ai'), category: program, words: t('draw_generate_create_empty_map'), run: onNewMap },
    { id: 'gallery', label: t('gallery_of_drawings'), category: program, words: t('draw_many_overnight_queue_stars_map_ai'), run: onGallery },
    { id: 'project', label: t('open_project_file'), category: program, words: t('load_saved_work'), run: onOpenProject },
    { id: 'add-maps', label: t('add_maps_from_a_zip_rar_or_7z'), category: program, words: t('download_pack_archive_import_new_maps'), run: onAddMaps },
    { id: 'settings', label: settings, category: program, words: t('options_preferences'), run: () => onSettings() },
    { id: 'settings-problems', label: t('problems'), category: settings, words: t('errors_messages_log_what_works_python'), run: () => onSettings('problems') },
    { id: 'settings-sources', label: t('extra_map_archives_and_collections_pms'), category: settings, words: t('folder_add_maps_source_download_zip'), run: () => onSettings('sources') },
    { id: 'settings-language', label: 'Language / Język', category: settings, words: t('translation_words_english_polish'), run: () => onSettings('language') },
    { id: 'settings-management', label: t('allow_renaming_and_deleting_map_files'), category: settings, words: t('delete_rename_permission'), run: () => onSettings('management') },
    { id: 'settings-copies', label: t('copies_of_your_work'), category: settings, words: t('backup_second_disk_restore_ratings'), run: () => onSettings('copies') },
    { id: 'training', label: t('ai_training'), category: settings, words: t('learn_teach_icons_password'), run: () => { window.open('/admin', '_blank', 'noopener'); } },
    { id: 'restart', label: t('restart_the_program'), category: program, words: t('update_start_again_close'),
      missing: onRestart ? null : t('start_it_with_its_start_file_for_this'), run: () => onRestart?.() },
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
  const show = t('show'), one = t('this_map'), many = t('selected_maps'), clean = t('clean_up'), order = t('sort'), look = t('program');
  const noMap = map ? null : t('open_a_map_first'), noTicks = app.ticked ? null : t('tick_maps_on_the_list_first');
  const files = app.managing ? null : t('switch_it_on_in_settings_first');
  const notRead = meta && !app.busy ? null : t('the_maps_are_still_being_read');
  const status = (mode: StatusFilterMode, words?: string): PaletteCommand =>
    ({ id: 'show-' + mode, label: statusName(mode), category: show, words, run: () => filters.setStatusFilter(mode) });
  const tidy = (tab: LibraryToolsTab, label: string, words: string): PaletteCommand =>
    ({ id: 'clean-' + tab, label, category: clean, words, missing: tab === 'archive' ? null : notRead, run: () => app.onCleanUp(tab) });
  const repair = (tab: WorkshopTab, label: string, words: string): PaletteCommand =>
    ({ id: 'repair-' + tab, label, category: one, words, missing: noMap, run: () => app.onWorkshop({ tab }) });
  const sort = (field: MapSortField, label: string): PaletteCommand => ({ id: 'sort-' + field, label, category: order, run: () => app.onSort(field) });

  const ownWord = (id: string, word: OwnWordFilter): PaletteCommand => ({ id: 'word-' + id, label: ownWordParts(word)[0].label, category: show, words: t('stars_rating_my_ratings'),
    run: () => filters.setOwnWord((now) => (word === 'excluded' ? word : askOwnWord(now, word))) });

  return [
    { id: 'rate', label: t('rate_and_sort'), category: look, words: t('stars_ratings_categories_exclude'), run: app.onRate },
    { id: 'refresh', label: t('refresh'), category: look, words: t('scan_read_again_new_files'), missing: notRead, run: app.onRefresh },
    { id: 'prefixes', label: t('manage_prefixes'), category: look, words: t('beginnings_of_names_modes_rules_series'), run: app.onPrefixes },
    { id: 'view-list', label: t('show_as_a_list'), category: look, words: t('rows_view'), run: () => app.onViewMode('list') },
    { id: 'view-grid', label: t('show_as_pictures'), category: look, words: t('thumbnails_tiles_view'), run: () => app.onViewMode('grid') },
    { id: 'panel-sidebar', label: t('show_or_hide_the_categories_panel'), category: look, words: t('left_hide_show_sidebar'), run: () => app.onTogglePanel('sidebar') },
    { id: 'panel-inspector', label: t('show_or_hide_the_details_panel'), category: look, words: t('right_hide_show_information'), run: () => app.onTogglePanel('inspector') },

    { id: 'map-edit', label: t('edit_map'), category: one, words: t('editor_change_polygons'), missing: noMap, run: app.onEdit },
    { id: 'map-rename', label: t('rename'), category: one, shortcut: 'F2', words: t('name_call'), missing: files ?? noMap, run: app.onRename },
    { id: 'map-delete', label: t('delete'), category: one, shortcut: 'Del', words: t('trash_bin_remove_throw_away'), missing: files ?? noMap, run: app.onDelete },
    { id: 'undo-files', label: t('undo_the_last_deletion'), category: look, shortcut: 'Backspace', words: t('bring_back_restore_deleted_by_mistake'),
      missing: app.onUndo ? null : t('nothing_was_deleted_since_the_program'), run: () => app.onUndo?.() },
    { id: 'map-favorite', label: map?.favorite ? t('remove_from_favourites') : t('add_to_favourites'), category: one, words: t('star_mark_like'), missing: noMap, run: app.onFavorite },
    { id: 'map-folder', label: t('show_the_map_file_in_its_folder'), category: one, words: t('open_file_disk_explorer'), missing: noMap, run: app.onShowFile },
    { id: 'map-plan', label: t('draw_on_the_plan_of_this_map'), category: one, words: t('map_ai_similar_generate'), missing: noMap, run: app.onDrawOnPlan },
    { id: 'map-screenshot', label: t('screenshot'), category: one, words: t('picture_photo_save_png'), missing: noMap, run: () => app.onScreenshot('single') },
    { id: 'map-film', label: t('make_a_short_film'), category: one, words: t('video_record_animation'), missing: noMap, run: () => app.onScreenshot('film') },
    { id: 'map-similar', label: t('find_similar_maps'), category: one, words: t('copies_alike_search'), missing: app.ticked ? null : noMap, run: app.onFindSimilar },
    ...app.versions.map(({ id, baseName }): PaletteCommand => ({ id: 'compare-' + id, label: t('compare_with_name', { name: baseName }), category: one, words: t('version_difference'), run: () => app.onCompareWith(id) })),
    { id: 'repair', label: t('repair_and_optimize'), category: one, words: t('workshop_fix_broken'), missing: noMap, run: () => app.onWorkshop({}) },
    repair('optimize', t('merge_layers_or_archive'), t('limit_too_many_sceneries_join_faster')),
    repair('missing', t('missing_scenery'), t('files_download_not_found')),
    repair('walls', t('wall_protection'), t('fly_through_colliders_holes')),
    repair('fix', t('scenery_sizes_1_7_1'), t('big_small_wrong_size_new_version')),

    { id: 'map-server', label: t('make_ready_for_a_server'), category: one, words: t('smap_zip_share_server'), missing: noMap, run: app.onServer },

    { id: 'ticked-all', label: t('select_all_results'), category: many, words: t('tick_everything'), run: app.onTickAll },
    { id: 'ticked-clear', label: t('clear_selection'), category: many, words: t('untick_none'), missing: noTicks, run: app.onClearTicked },
    { id: 'ticked-compare', label: t('compare'), category: many, words: t('differences_side_by_side'),
      missing: app.ticked >= 2 && app.ticked <= MOST_SELECTED ? null : t('tick_2_to_most_maps_first', { most: MOST_SELECTED }), run: app.onCompareTicked },
    { id: 'ticked-delete', label: t('delete'), category: many, words: t('trash_bin_remove_throw_away'), missing: files ?? noTicks, run: app.onDeleteTicked },
    { id: 'ticked-screenshots', label: t('make_screenshots'), category: many, words: t('pictures_many_batch'), missing: noTicks, run: () => app.onScreenshot('batch') },
    { id: 'ticked-sheet', label: t('one_picture_with_all_of_them'), category: many, words: t('overview_sheet_collage'), missing: noTicks, run: () => app.onScreenshot('sheet') },
    { id: 'ticked-repair', label: t('repair_and_optimize'), category: many, words: t('workshop_fix_broken'), missing: noTicks, run: () => app.onWorkshop({ forList: true }) },
    { id: 'shown-pack', label: t('pack_these_maps'), category: show, words: t('pack_of_the_filter_zip_share_all_shown'), missing: app.shown ? null : t('the_list_shows_no_map'), run: app.onPackShown },
    { id: 'ticked-pack', label: t('build_a_map_pack'), category: many, words: t('smap_zip_share_server'), run: app.onPack },
    { id: 'ticked-server', label: t('make_ready_for_a_server'), category: many, words: t('smap_zip_share_server'), missing: noTicks, run: app.onServerTicked },

    tidy('near', t('near_copies'), t('duplicates_twins_the_same_map')),
    tidy('duplicates', t('verified_duplicates'), t('exact_copies_twice')),
    tidy('unused', t('unused_sceneries'), t('pictures_nobody_uses_space_on_the_disk')),
    tidy('deleted', t('bin'), t('trash_deleted_maps_bring_back_restore')),
    tidy('faults', t('faults_in_maps'), t('check_broken_repair_fall_through')),
    tidy('names', t('names_with_a_random_ending'), t('rename_letters_numbers')),
    tidy('pictures', t('similar_pictures'), t('scenery_copies_of_pictures')),
    tidy('case', t('letter_case_linux'), t('capital_letters_server')),
    tidy('archive', t('clean_archive'), t('sort_an_old_collection_folder_of_maps')),

    status('all', t('everything_no_filter')),
    ...(['custom', 'vanilla', 'in_pack', 'broken', 'incompatible', 'duplicates', 'favorites'] as const).map((mode) => status(mode)),
    ...(meta?.modeGroups ?? []).map((group): PaletteCommand => ({ id: 'group-' + group.id, label: tName(group.name), category: show, words: group.prefixes.map((p) => p.prefix).join(' '),
      run: () => { filters.clearCategories(); filters.toggleCategory('group', group.id, true); } })),
    ...[...TRAINING_MODES, 'uncertain', 'unknown'].map((id): PaletteCommand => ({ id: 'ai-' + id, label: t('ai_category', { category: aiCategoryName(id) }), category: show,
      run: () => { filters.clearCategories(); filters.toggleCategory('ai', id, true); } })),
    ...[3, 4, 5].map((n): PaletteCommand => ({ id: 'stars-' + n, label: t('at_least', { n: n.toLocaleString(locale) }), category: show, words: t('stars_rating_best'), run: () => filters.setAiMinStars(n) })),
    ...GIVEN.flatMap((given) => [ownWord('stars-' + given, { stars: given }), ownWord('category-' + given, { category: given })]), ownWord('excluded', 'excluded'),
    ...app.views.map((view): PaletteCommand => ({ id: 'view-' + view.id, label: view.name, category: t('saved_views'), words: t('stars_rating_my_ratings'), run: () => app.onShowView(view) })),
    ...(meta && meta.sources.length > 1 ? meta.sources : []).map((source): PaletteCommand => ({ id: 'source-' + source.id, label: tName(source.label), category: show, words: t('source_folder'),
      run: () => { if (!filters.selectedSourceIds.includes(source.id)) filters.toggleSource(source.id); } })),
    ...(meta?.userTags ?? []).map(({ tag }): PaletteCommand => ({ id: 'tag-' + tag, label: '#' + tag, category: show, words: t('your_tag'), run: () => filters.searchTag(tag) })),
    ...WEATHERS.map(([weather, name]): PaletteCommand => ({ id: 'weather-' + weather, label: t(name), category: show, words: t('weather'), run: () => filters.setExtraFilters((now) => ({ ...now, weather })) })),
    ...MAP_WORKS.map((work): PaletteCommand => ({ id: 'work-' + work, label: t(WORK_NAMES[work][0]), category: show, words: t('changed_by_the_program'), run: () => filters.setWorks([work]) })),
    { id: 'show-colliders', label: t('has_colliders'), category: show, run: () => filters.setExtraFilters((now) => ({ ...now, requireColliders: true })) },
    { id: 'show-waypoints', label: t('has_bot_waypoints'), category: show, run: () => filters.setExtraFilters((now) => ({ ...now, requireWaypoints: true })) },
    { id: 'show-case', label: t('letter_case_mismatch_linux'), category: show, run: () => filters.setExtraFilters((now) => ({ ...now, requireCaseMismatch: true })) },
    { id: 'show-clear', label: t('clear_all_filters'), category: show, words: t('everything_no_filter'), missing: filters.active.length ? null : t('no_filter_is_on'), run: filters.clearAll },

    sort('name', t('name_2')), sort('polys', t('polygons_2')), sort('props', t('sceneries_2')), sort('width', t('width_2')), sort('height', t('height_2')),
    sort('size', t('file_size')), sort('mtime', t('date_of_change')), sort('rating', t('rating')),
  ];
}

const MOST_MAPS = 12;
/** Maps with this in their name, those that begin with it first */
export async function mapsNamed(name: string, open: (id: string) => void): Promise<PaletteCommand[]> {
  const { items } = await jobRequest<{ items: MapCompactEntry[] }>('/api/maps/query', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ searchQuery: `name:"${name.replaceAll('"', '')}"`, sortField: 'name', sortDir: 'asc', offset: 0, limit: 300 }) });
  const text = plain(name), begins = (map: MapCompactEntry) => Number(!plain(map.baseName).startsWith(text));
  return [...items].sort((a, b) => begins(a) - begins(b)).slice(0, MOST_MAPS)
    .map((map) => ({ id: 'open:' + map.id, label: map.baseName, category: t('map_2'), run: () => open(map.id) }));
}
