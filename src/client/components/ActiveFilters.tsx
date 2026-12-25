import { X } from 'lucide-react';
import { t } from '../i18n';
import type { ActiveFilter } from '../utils/useLibraryFilters';

export function ClearAllFilters({ onClear }: { onClear: () => void }) {
  return (
    <button type="button" onClick={onClear} title={t('shows_all_maps_again_and_empties')}
      className="rounded px-1.5 py-0.5 text-[11px] font-medium text-emerald-300 hover:bg-zinc-800 cursor-pointer">
      {t('clear_all_filters')}
    </button>
  );
}

/** Every filter that is on, each with its own cross. They stand above the list, because the sidebar can be hidden. */
export function ActiveFilters({ filters, onClearAll }: { filters: ActiveFilter[]; onClearAll: () => void }) {
  if (!filters.length) return null;
  return (
    <div role="group" aria-label={t('active_filters')} className="flex flex-wrap items-center gap-1">
      {filters.map(({ id, label, remove }) => (
        <span key={id} className="flex max-w-full items-center rounded border border-emerald-500/30 bg-emerald-500/10 text-[11px] text-emerald-200">
          <span title={label} className="truncate py-0.5 pl-1.5">{label}</span>
          <button type="button" onClick={remove} aria-label={t('remove_the_filter_name', { name: label })} title={t('remove_this_filter')}
            className="shrink-0 rounded p-1 text-emerald-300/70 hover:bg-emerald-500/20 hover:text-emerald-100 cursor-pointer">
            <X className="h-3 w-3" />
          </button>
        </span>
      ))}
      <ClearAllFilters onClear={onClearAll} />
    </div>
  );
}
