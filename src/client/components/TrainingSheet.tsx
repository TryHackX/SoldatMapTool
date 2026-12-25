import type { ReactNode } from 'react';
import { Ban, Shuffle, Trash2 } from 'lucide-react';
import type { TrainingCategory, TrainingMap } from '@shared/trainingLabels';
import { t } from '../i18n';
import { useMapThumbnail } from '../utils/useMapThumbnail';
import { PictureSheet } from './PictureSheet';
import { QualityBadge } from './QualityBadge';
import { StarPicker, StarsShown } from './StarPicker';
import { button, name, rateMap, suggestedCategory, type Save } from './TrainingMapReview';
import type { PreviewOrder } from './TrainingPreview';

function Picture({ map, dimmed }: { map: TrainingMap; dimmed?: boolean }) {
  const { url, failed } = useMapThumbnail(map.id, map.crc32, map.hasThumbnail);
  return url ? <img alt="" src={url} draggable={false} className={'h-full w-full object-cover ' + (dimmed ? 'opacity-30' : '')}/>
    : <span className="text-zinc-500">{failed ? t('No preview') : '…'}</span>;
}

/** The maps of the ratings window as pictures. Their order was fixed when the sheet was opened, so nothing moves while he rates. */
export function TrainingSheet({ maps, following, first, total, chosen, columns, size, choose, open, resized, close, categories, save, junk, onUndo, order, undo, question, notice, frozen, reload, discard }: {
  /** The maps of this sheet in their places: undefined while one is on its way, null when it is in the bin */
  maps: (TrainingMap | null | undefined)[];
  /** The maps of the next sheet, whose pictures are fetched ahead */
  following: TrainingMap[];
  first: number;
  /** Undefined until the order is there */
  total?: number;
  /** The place of the chosen picture in the whole order */
  chosen: number;
  columns: number;
  size: number;
  choose: (place: number) => void;
  /** Shows the map large */
  open: (place: number) => void;
  resized: (layout: { columns: number; size: number }) => void;
  close: () => void;
  categories: TrainingCategory[];
  save: Save;
  junk: (map: TrainingMap) => void;
  onUndo: () => void;
  /** Not given for the queue, which has an order of its own */
  order?: PreviewOrder;
  undo?: ReactNode; notice: string;
  /** What he is asked after an exclusion */
  question?: ReactNode;
  /** An error or a change elsewhere: nothing is saved until he has reloaded */
  frozen: boolean; reload?: () => void; discard?: () => void;
}) {
  const exclude = categories.find((c) => c.builtIn && c.mode === 'exclude');
  const isExcluded = (map: TrainingMap) => categories.find((c) => c.id === map.categoryId)?.mode === 'exclude';
  const excludeMap = (map: TrainingMap) => { if (exclude && !isExcluded(map)) save({ kind: 'assign', target: [map], categoryId: exclude.id }); };

  return <PictureSheet items={maps} following={following.map((map) => <Picture key={map.id} map={map}/>)} {...{ first, total, chosen, columns, size, choose, open, resized, close, onUndo, question, notice, frozen }}
    hint={t('Point at a picture or use the arrows · 1–5 stars · X exclude · Del junk · Space large preview')} nothing={t('No matching maps. Change the scope or filters.')}
    say={(map, word) => {
      if (word === 'delete') junk(map);
      else if (word === 'exclude') excludeMap(map);
      else rateMap(map, word.rating, save);
    }}
    head={order && <>
      <button type="button" className={button + (order.seed ? ' border-cyan-400/50 text-cyan-200' : '')} onClick={order.shuffle}><Shuffle size={15}/>{t('Shuffle list')}</button>
      {order.seed && <button type="button" className="text-zinc-300 underline hover:text-white" onClick={order.plain}>{t('Normal order')}</button>}
      <label className="flex items-center gap-1.5"><input type="checkbox" className="accent-cyan-400" checked={order.hideRated} onChange={(e) => order.hide(e.target.checked)}/>{t('Hide already rated')}</label>
    </>}
    actions={<>{undo}
      {discard && <button type="button" className={button + ' py-0.5'} onClick={discard}>{t('Discard unsent changes')}</button>}
      {reload && <button type="button" className={button + ' py-0.5'} onClick={reload}>{t('Reload')}</button>}</>}
    tile={(map) => {
      const excluded = isExcluded(map), own = categories.find((c) => c.id === map.categoryId), ai = suggestedCategory(map, categories);
      return { name: map.baseName, picture: <Picture map={map} dimmed={excluded || !!map.rating}/>,
        over: <>
          {(own || ai) && !excluded && <span className={'pointer-events-none absolute bottom-0 left-0 max-w-full truncate rounded-tr bg-black/75 px-1.5 py-0.5 text-[11px] ' + (own ? 'text-emerald-300' : 'text-cyan-200')}>
            {own ? name(own) : `AI · ${name(ai!)} ${Math.floor(map.ai!.confidence * 100)}%`}</span>}
          {(excluded || map.rating > 0) && <span className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1 font-semibold text-rose-200">
            {map.rating > 0 && <StarsShown value={map.rating} size={28}/>}{excluded && t('Excluded from training')}</span>}
        </>,
        foot: <>
          <StarPicker value={map.rating} size={17} tight label={t('Rating of {name}', { name: map.baseName })} onPick={(n) => rateMap(map, n, save)}/>
          <span className="min-w-0 flex-1 truncate text-center"><QualityBadge hint={map.quality} rated={!!map.rating} narrow/></span>
          <button type="button" disabled={excluded} onClick={() => excludeMap(map)} aria-label={t('Exclude from training')} title={t('Exclude from training') + ' (X)'}
            className="rounded p-1 text-zinc-400 hover:bg-rose-400/15 hover:text-rose-200 disabled:opacity-30"><Ban size={15}/></button>
          <button type="button" onClick={() => junk(map)} aria-label={t('Junk')} title={t('Excludes the map from training and moves it to the bin, both in one step. Undo brings both back.') + ' (Del)'}
            className="rounded p-1 text-zinc-400 hover:bg-rose-400/15 hover:text-rose-200"><Trash2 size={15}/></button>
        </> };
    }}/>;
}
