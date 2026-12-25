import { useEffect, useState } from 'react';
import { Images, X } from 'lucide-react';
import type { MapCompactEntry } from '@shared/apiTypes';
import { locale, t, tp } from '../i18n';
import { postJob } from '../utils/jobRequest';
import { queryMapsPage, reasonOf } from '../utils/mapCache';
import { useModalDismiss } from '../utils/useModalDismiss';
import { StarsShown } from './StarPicker';

const SHOWN = 300;

/** How many maps have each of these scenery pictures. Empty until the server has answered, and again when `revision` changes. */
export function usePictureUse(files: readonly string[], revision: string | number = ''): Record<string, number> {
  const [use, setUse] = useState<Record<string, number>>({}), key = files.join('\n');
  useEffect(() => {
    if (!key) return;
    const request = new AbortController();
    postJob<{ maps: Record<string, number> }>('/api/library/picture-use', { files: key.split('\n') }, request.signal)
      .then(({ maps }) => setUse(maps)).catch(() => { /* The button works without the number. */ });
    return () => request.abort();
  }, [key, revision]);
  return use;
}

/** Opens the list of the maps with a picture. `count`: how many there are, once it is known */
export function PictureMapsButton({ count, short = false, onOpen }: { count?: number; /** Only the number beside the icon */ short?: boolean; onOpen: () => void }) {
  const label = t('Maps with this picture') + (count === undefined ? '' : ` (${count.toLocaleString(locale)})`);
  return <button type="button" onClick={onOpen} title={label} aria-label={label}
    className={'inline-flex shrink-0 items-center gap-1 rounded text-zinc-200 hover:bg-zinc-700 cursor-pointer ' + (short ? 'px-1 py-0.5 font-mono text-[10px] text-zinc-400' : 'bg-zinc-800 px-2 py-1 text-[11px]')}>
    <Images className={short ? 'h-3 w-3' : 'h-3.5 w-3.5 text-violet-300'} />{short ? count?.toLocaleString(locale) : label}
  </button>;
}

/** The maps of the library that have this scenery picture, the best ones first. `onShow` gets the search that finds them. */
export function PictureMaps({ file, onShow, onClose }: { file: string; onShow: (search: string) => void; onClose: () => void }) {
  const search = `uses:"${file}"`;
  const [found, setFound] = useState<{ total: number; maps: MapCompactEntry[] }>();
  const [problem, setProblem] = useState('');
  const { ref, ...backdrop } = useModalDismiss(true, onClose);
  useEffect(() => {
    const request = new AbortController();
    queryMapsPage({ searchQuery: search, sortField: 'rating', sortDir: 'desc', limit: SHOWN }, request.signal)
      .then(({ totalFiltered, items }) => setFound({ total: totalFiltered, maps: items }))
      .catch((err) => { if (!request.signal.aborted) setProblem(reasonOf(err)); });
    return () => request.abort();
  }, [search]);
  return (
    <div {...backdrop} ref={ref} aria-label={t('Maps with this picture')} className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
      <div className="flex max-h-[80vh] w-full max-w-md flex-col rounded-xl border border-zinc-700 bg-zinc-900 text-xs text-zinc-200 shadow-2xl">
        <div className="flex items-center justify-between gap-2 border-b border-zinc-800 px-4 py-3">
          <h2 className="min-w-0 text-sm font-bold text-zinc-100">{t('Maps with this picture')}<span className="block truncate font-mono text-[11px] font-normal text-zinc-400">{file}</span></h2>
          <button type="button" onClick={onClose} aria-label={t('Close')} className="text-zinc-400 hover:text-zinc-100 cursor-pointer"><X className="h-4 w-4" /></button>
        </div>
        <div className="min-h-24 flex-1 overflow-y-auto px-4 py-2">
          {problem ? <p role="alert" className="text-red-300">{problem}</p>
            : !found ? <p role="status" className="text-zinc-400">{t('Searching…')}</p>
            : !found.total ? <p className="text-zinc-400">{t('No map in the library has this picture.')}</p>
            : <ul className="divide-y divide-zinc-800/70">{found.maps.map((map) => (
              <li key={map.id} className="flex items-center justify-between gap-2 py-1">
                <span className="truncate font-mono" title={map.id}>{map.baseName}</span><StarsShown value={map.rating} size={10} />
              </li>
            ))}</ul>}
          {found && found.total > found.maps.length && <p className="py-1 text-zinc-400">{tp(found.total - found.maps.length, 'and {n} more', 'and {n} more', { n: (found.total - found.maps.length).toLocaleString(locale) })}</p>}
        </div>
        {!!found?.total && <div className="flex items-center justify-between gap-2 border-t border-zinc-800 px-4 py-2.5">
          <span className="text-zinc-400">{tp(found.total, '{n} map', '{n} maps', { n: found.total.toLocaleString(locale) })}</span>
          <button type="button" onClick={() => onShow(search)} className="rounded bg-emerald-600 px-3 py-1.5 font-semibold text-white hover:bg-emerald-500 cursor-pointer">{t('Show them in the map list')}</button>
        </div>}
      </div>
    </div>
  );
}
