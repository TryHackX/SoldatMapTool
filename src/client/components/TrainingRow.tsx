import { ExternalLink } from 'lucide-react';
import { MODE_NAMES, type TrainingCategory, type TrainingMap } from '@shared/trainingLabels';
import { t, tText } from '../i18n';
import { BarredCopy, ExcludedCopy, SourceRating, Thumbnail, TrainingChoice, type Save } from './TrainingMapReview';

/** One map of the ratings window. Its picture and its name open the large preview; only the arrow leaves for the library. */
export function TrainingRow({ map, current, named, categories, ticked, tickable, onTick, open, leave, save, keepCopy }: {
  map: TrainingMap;
  /** The map open in the library */
  current: boolean;
  /** The list is a saved one, which scrolls back to its place */
  named: boolean;
  categories: TrainingCategory[];
  ticked: boolean;
  tickable: boolean;
  onTick: (on: boolean) => void;
  open: () => void;
  leave: () => void;
  save: Save;
  keepCopy: (map: TrainingMap) => void;
}) {
  return <div data-list-row={named ? map.id : undefined} className={'flex flex-wrap items-center gap-2 px-3 py-2 ' + (ticked ? 'bg-cyan-950/40' : 'hover:bg-zinc-800/60')}>
    <input type="checkbox" aria-label={t('Select {name}', { name: map.baseName })} className="accent-cyan-400" checked={ticked} disabled={!tickable} onChange={e => onTick(e.target.checked)}/>
    <Thumbnail map={map} open={open}/>
    <div className="min-w-0 flex-1 basis-32 sm:basis-40">
      <div className="flex min-w-0 items-center gap-1">
        <button type="button" className="min-w-0 truncate text-left text-sm font-semibold text-zinc-100 hover:text-cyan-200" title={t('Enlarge {name} without leaving the list', { name: map.baseName })}
          aria-haspopup="dialog" onClick={open}>{map.baseName}</button>
        <button type="button" className="shrink-0 rounded p-1 text-zinc-500 hover:bg-zinc-700 hover:text-white" title={t('Open {name} in the library', { name: map.baseName })}
          aria-label={t('Open {name} in the library', { name: map.baseName })} onClick={leave}><ExternalLink size={13}/></button>
      </div>
      <span className="block truncate text-[11px] text-zinc-400" title={map.id}>
        {tText(map.sourceLabel)} · {map.noPrefix ? t('No prefix') : t('Original group · {group}', { group: tText(map.modeGroupName) })}
      </span>
      <span className="block truncate text-[11px] text-zinc-300">
        {t('Automatic · {mode}', { mode: t(MODE_NAMES[map.suggestion ?? 'other']) })}
        {!map.suggestion && !map.categoryId && <span className="ml-1 text-amber-300"> · {t('Needs review')}</span>}
        {current && <span className="ml-1 text-cyan-200"> · {t('Current map')}</span>}
      </span>
      {map.previous && <span className="block text-amber-200">{t('File changed · check the preview')}</span>}
    </div>
    <TrainingChoice key={map.id + '/' + map.categoryId} map={map} categories={categories} assign={categoryId => save({ kind: 'assign', target: [map], categoryId })}/>
    <SourceRating map={map} save={save}/>
    <BarredCopy map={map} save={save}/>
    <ExcludedCopy map={map} categories={categories} save={save} keep={keepCopy}/>
  </div>;
}
