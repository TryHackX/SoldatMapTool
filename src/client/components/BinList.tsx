import { useEffect, useRef, useState } from 'react';
import { Loader2, Star, Trash2, Undo2 } from 'lucide-react';
import type { DeletedMap } from '@shared/apiTypes';
import { locale, t, tp } from '../i18n';
import { formatBytes } from '../utils/mapCache';
import { deletedAt, deletionTime } from '../utils/mapManagement';
import { useMapThumbnail } from '../utils/useMapThumbnail';
import { MenuButton, MenuGroup, MenuItem } from './Menu';
import { RecordShown } from './StarPicker';

const PAGE = 100;
const DAY = 86_400_000;
const number = (n: number) => n.toLocaleString(locale);
/** Ages for emptying the bin, in days */
const ages = (): Array<[days: number, name: string]> => [[7, t('a_week')], [30, t('a_month')], [90, t('three_months')], [180, t('half_a_year')], [365, t('a_year')]];

function Picture({ map }: { map: DeletedMap }) {
  const { url, failed } = useMapThumbnail(map.file, parseInt(map.key, 16));
  return url ? <img alt="" className="h-full w-full object-contain" src={url}/> : <>{failed ? t('no_preview') : '…'}</>;
}
/** The small picture of a deleted map, drawn from its file in the backups once the row comes into sight */
function PictureInSight({ map }: { map: DeletedMap }) {
  const box = useRef<HTMLSpanElement>(null), [seen, setSeen] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setSeen(entry.isIntersecting), { rootMargin: '150px' });
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, []);
  return <span ref={box} className="flex h-14 w-24 shrink-0 items-center justify-center overflow-hidden rounded border border-zinc-700 bg-zinc-950 text-[10px] text-zinc-500">{seen && <Picture map={map}/>}</span>;
}

const how = ({ junk, together }: DeletedMap) => junk ? t('with_the_junk_key')
  : together > 1 ? tp(together - 1, 'together_with_other_maps', { n: number(together - 1) }) : t('by_itself');

/** Everything in the bin, the newest first. Ticked maps go back to their folders or, after a question, for good. */
export function BinList({ maps, all, search, onSearch, canChange, busy, onOpen, onRestore, onPurge }: {
  /** Those the search has found */
  maps: DeletedMap[];
  /** Everything in the bin, whatever is in the search field */
  all: DeletedMap[];
  search: string;
  onSearch: (text: string) => void;
  canChange: boolean;
  busy: boolean;
  onOpen: (file: string) => void;
  onRestore: (maps: DeletedMap[]) => Promise<void>;
  onPurge: (maps: DeletedMap[]) => Promise<void>;
}) {
  const [shown, setShown] = useState(PAGE);
  const [ticks, setTicks] = useState<ReadonlySet<string>>(new Set());
  /** The maps the question is about, and from which age on they were chosen */
  const [purge, setPurge] = useState<{ maps: DeletedMap[]; age?: string }>();
  const ticked = maps.filter(({ file }) => ticks.has(file)), at = Math.min(shown, maps.length), size = (some: DeletedMap[]) => formatBytes(some.reduce((sum, map) => sum + map.size, 0));
  const older = (days: number) => all.filter(({ deleted }) => deletionTime(deleted).getTime() < Date.now() - days * DAY);
  const tick = (files: string[], on: boolean) => {
    setPurge(undefined);
    setTicks((now) => { const next = new Set(now); for (const file of files) if (on) next.add(file); else next.delete(file); return next; });
  };
  const judged = purge?.maps.filter(({ record }) => record).length ?? 0;
  const plain = 'inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 disabled:opacity-40 ';

  return <>
    <div className="flex flex-wrap items-center gap-2">
      <input type="search" value={search} onChange={(e) => { onSearch(e.target.value); setShown(PAGE); setPurge(undefined); }} placeholder={t('search_by_name')} aria-label={t('search_by_name')}
        className="w-56 rounded-md border border-zinc-700 bg-zinc-950 px-2 py-1.5 text-zinc-100 focus:border-cyan-500/70 focus:outline-none"/>
      <label className="flex items-center gap-1.5 text-zinc-300">
        <input type="checkbox" className="accent-cyan-400" disabled={!maps.length || !canChange} checked={maps.length > 0 && ticked.length === maps.length} onChange={(e) => tick(maps.map(({ file }) => file), e.target.checked)}/>
        {tp(maps.length, 'maps_4', { n: number(maps.length) })} · {size(maps)}
      </label>
      {ticked.length > 0 && <>
        <button type="button" disabled={busy || !canChange} onClick={() => void onRestore(ticked)} className={plain + 'border-emerald-500/40 text-emerald-200 hover:bg-emerald-500/10'}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin"/> : <Undo2 className="h-4 w-4"/>}{t('put_back_2', { n: number(ticked.length) })}</button>
        <button type="button" disabled={busy || !canChange} onClick={() => setPurge({ maps: ticked })} className={plain + 'border-red-500/40 text-red-200 hover:bg-red-500/10'}>
          <Trash2 className="h-4 w-4"/>{t('delete_for_good_2', { n: number(ticked.length) })}</button>
      </>}
      <span className="ml-auto"><MenuButton className="rounded-md border border-zinc-700 px-2.5 py-1.5 text-zinc-300 hover:bg-zinc-800" button={t('more')}>
        <MenuGroup title={t('delete_for_good_everything_older_than')}>
          {ages().map(([days, age]) => { const old = older(days); return <MenuItem key={days} disabled={!old.length || !canChange || busy} onSelect={() => setPurge({ maps: old, age })}>{age} ({number(old.length)})</MenuItem>; })}
        </MenuGroup>
      </MenuButton></span>
    </div>
    {purge && <div role="alertdialog" aria-label={t('delete_for_good_3')} className="space-y-2 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-red-100">
      <p>{purge.age && t('everything_deleted_more_than_age_ago', { age: purge.age }) + ' '}
        {tp(purge.maps.length, 'maps_size_go_for_good_this_cannot', { n: number(purge.maps.length), size: size(purge.maps) })}
        {judged > 0 && ' ' + tp(judged, 'of_them_have_your_stars_category', { n: number(judged) })}</p>
      <div className="flex gap-2">
        <button type="button" disabled={busy} className="inline-flex items-center gap-1.5 rounded bg-red-700 px-2.5 py-1 font-semibold text-white hover:bg-red-600 disabled:opacity-40"
          onClick={() => void onPurge(purge.maps).then(() => setPurge(undefined))}>{busy && <Loader2 className="h-3.5 w-3.5 animate-spin"/>}{t('delete_for_good_2', { n: number(purge.maps.length) })}</button>
        <button type="button" disabled={busy} className="px-2 py-1 text-zinc-200 underline" onClick={() => setPurge(undefined)}>{t('cancel')}</button>
      </div>
    </div>}
    {!maps.length && <p className="text-zinc-500">{search ? t('no_deleted_map_has_such_a_name') : t('the_bin_is_empty')}</p>}
    <ul className={'divide-y divide-zinc-800/70 rounded-lg border-zinc-800 text-xs ' + (maps.length ? 'border' : '')}>
      {maps.slice(0, at).map((map) => {
        const { file, name, record, favorite, tags, same, deleted, freeName } = map;
        return <li key={file} className={'flex min-w-0 items-center gap-3 px-3 py-1.5 ' + (ticks.has(file) ? 'bg-cyan-950/40' : 'hover:bg-zinc-800/40')}>
          <input type="checkbox" className="accent-cyan-400" aria-label={t('select_name', { name })} disabled={!canChange} checked={ticks.has(file)} onChange={(e) => tick([file], e.target.checked)}/>
          <button type="button" onClick={() => onOpen(file)} title={t('shows_it_beside_the_map_of_the_library')} className="flex min-w-0 flex-1 items-center gap-3 text-left">
            <PictureInSight map={map}/>
            <span className="min-w-0 flex-1 space-y-0.5">
              <span className="flex min-w-0 items-center gap-2"><span className="truncate text-sm font-semibold text-zinc-100">{name}</span>
                {record && <RecordShown record={record} size={12}/>}
                {favorite && <Star size={12} className="shrink-0 text-cyan-300" aria-label={t('favourite')}/>}
                {tags?.map((tag) => <span key={tag} className="truncate rounded bg-zinc-700 px-1.5 text-[11px] text-zinc-200">{tag}</span>)}</span>
              <span className="block truncate text-zinc-400">{deletedAt(deleted)} · {how(map)} · {formatBytes(map.size)}</span>
              {freeName && <span className="block truncate text-amber-200">{t('another_map_is_called_name_now_this_one', { name, free: freeName })}</span>}
              {same && <span className="block truncate text-zinc-500">{t('the_same_file_is_in_the_library_as_name', { name: same })}</span>}
            </span>
          </button>
          <button type="button" disabled={!canChange || busy} onClick={() => void onRestore([map])}
            className="inline-flex shrink-0 items-center gap-1 rounded border border-emerald-500/40 px-2 py-1 text-emerald-200 hover:bg-emerald-500/10 disabled:opacity-40">
            <Undo2 className="h-3.5 w-3.5"/>{freeName ? t('put_back_as_name', { name: freeName }) : t('put_back')}</button>
        </li>;
      })}
    </ul>
    {at < maps.length && <button type="button" onClick={() => setShown((n) => n + PAGE)} className="rounded-lg border border-zinc-700 px-3 py-1.5 text-zinc-300 hover:bg-zinc-800">
      {t('show_more_left', { n: number(maps.length - at) })}</button>}
  </>;
}
