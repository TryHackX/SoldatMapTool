import { Camera, ChevronDown, Columns2, LayoutGrid, Package, Server, SquareSplitHorizontal, Trash2, Wrench, X } from 'lucide-react';
import { MOST_SELECTED } from '@shared/nearCopyTypes';
import { locale, t } from '../i18n';
import { MenuButton, MenuItem } from './Menu';

const BUTTON = 'flex items-center gap-1 rounded border px-2 py-1 transition-colors cursor-pointer disabled:cursor-default disabled:opacity-40';
const PLAIN = BUTTON + ' border-zinc-700 bg-zinc-800 text-zinc-100 hover:bg-zinc-700';

/** What can be done with the ticked maps. It stands above the list only while something is ticked. */
export function SelectionBar({ count, onCompare, onDelete, onFindSimilar, onScreenshots, onSheet, onWorkshop, onBuildPack, onServer, onClear }: {
  count: number;
  onCompare: () => void;
  /** Only while managing map files is switched on in the settings */
  onDelete?: () => void;
  onFindSimilar: () => void;
  onScreenshots: () => void;
  onSheet: () => void;
  onWorkshop: () => void;
  onBuildPack: () => void;
  onServer: () => void;
  onClear: () => void;
}) {
  return (
    <div role="group" aria-label={t('selected_maps')} className="space-y-1.5 border-b border-violet-500/30 bg-violet-500/10 px-3 py-2 text-[11px]">
      <div className="flex items-center justify-between gap-2">
        <strong className="text-violet-100">{t('selected_3', { n: count.toLocaleString(locale) })}</strong>
        <button type="button" onClick={onClear} className="flex items-center gap-1 rounded px-1 py-0.5 text-violet-200 hover:bg-violet-500/20 cursor-pointer">
          <X className="h-3 w-3" />{t('clear_selection')}
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-1">
        <button type="button" onClick={onCompare} disabled={count < 2 || count > MOST_SELECTED} className={PLAIN}
          title={t('shows_two_at_a_time_how_the_selected', { most: MOST_SELECTED })}>
          <SquareSplitHorizontal className="h-3 w-3" />{t('compare')}
        </button>
        {onDelete && (
          <button type="button" onClick={onDelete} title={t('delete_the_files_of_the_selected_maps')}
            className={BUTTON + ' border-red-500/30 bg-red-500/15 text-red-200 hover:bg-red-500/30'}>
            <Trash2 className="h-3 w-3" />{t('delete')}
          </button>
        )}
        <MenuButton title={t('more_for_the_selected_maps')} className={PLAIN} button={<>{t('more')}<ChevronDown className="h-3 w-3" /></>}>
          <MenuItem icon={<Columns2 className="h-3.5 w-3.5 text-emerald-400" />} onSelect={onFindSimilar}>{t('find_similar_maps')}</MenuItem>
          <MenuItem icon={<Camera className="h-3.5 w-3.5 text-emerald-400" />} onSelect={onScreenshots}>{t('make_screenshots')}</MenuItem>
          <MenuItem icon={<LayoutGrid className="h-3.5 w-3.5 text-emerald-400" />} onSelect={onSheet}>{t('one_picture_with_all_of_them')}</MenuItem>
          <MenuItem icon={<Wrench className="h-3.5 w-3.5 text-amber-400" />} onSelect={onWorkshop}>{t('repair_and_optimize')}</MenuItem>
          <MenuItem icon={<Package className="h-3.5 w-3.5 text-violet-400" />} onSelect={onBuildPack}>{t('build_a_map_pack')}</MenuItem>
          <MenuItem icon={<Server className="h-3.5 w-3.5 text-violet-400" />} title={t('repairs_copies_of_the_maps_where_needed')} onSelect={onServer}>{t('make_ready_for_a_server')}</MenuItem>
        </MenuButton>
      </div>
    </div>
  );
}
