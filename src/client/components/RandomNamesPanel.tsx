import { useEffect, useState } from 'react';
import { Columns2, Loader2, PencilLine } from 'lucide-react';
import type { FirstNamesResult, IndexMetaResponse, LibraryMoveResult, RandomName } from '@shared/apiTypes';
import { LONGEST_SERVER_NAME } from '@shared/mapNames';
import { keepOrder, type NearCopyGroup, type NearCopyMember, type PairComparison, type SelectedMaps } from '@shared/nearCopyTypes';
import type { QualityHint } from '@shared/trainingLabels';
import { locale, t, tp } from '../i18n';
import { renamedText, takenText } from '../utils/carriedRecords';
import { jobRequest, postJob } from '../utils/jobRequest';
import { decideCopies, deleteMaps, fetchMapManagement, fetchRandomNames, giveFirstNames } from '../utils/mapManagement';
import { useMapThumbnail } from '../utils/useMapThumbnail';
import { NearCopyCompare } from './NearCopyCompare';
import { QualityBadge, useEstimates } from './QualityBadge';
import { SelectedPairs } from './SelectedMapsCompare';
import { StarsShown } from './StarPicker';
import type { LibraryNote } from './UndoBar';

const PAGE = 60;
const number = (n: number) => n.toLocaleString(locale);
/** Names that differ only in letter case are one name on Windows */
const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

function Row({ map, ticked, rival, estimate, busy, onTick, onCompare }: {
  map: RandomName; ticked: boolean;
  /** The ticked map that gets the name instead of this one */
  rival?: string;
  estimate?: QualityHint; busy: boolean;
  onTick: (map: RandomName, on: boolean) => void;
  onCompare: (map: RandomName) => void;
}) {
  const { url } = useMapThumbnail(map.id, map.crc32, map.hasThumbnail), { name, firstName, holder } = map;
  return <li className={'flex min-w-0 items-center gap-3 px-3 py-1.5 ' + (holder ? 'text-zinc-500' : 'hover:bg-zinc-800/40')}>
    <label className="flex min-w-0 flex-1 items-center gap-3">
      <input type="checkbox" className="accent-emerald-500" checked={ticked} disabled={busy || !!holder} aria-label={name} onChange={(e) => onTick(map, e.target.checked)}/>
      <span className="h-10 w-16 shrink-0 overflow-hidden rounded bg-zinc-950">{url && <img src={url} alt="" loading="lazy" decoding="async" className={'h-full w-full object-cover ' + (holder ? 'opacity-50' : '')}/>}</span>
      <span className="min-w-0">
        <span className="block truncate">{name} → <strong className={holder ? 'font-semibold' : 'text-zinc-100'}>{firstName}</strong></span>
        {firstName.length > LONGEST_SERVER_NAME && !holder && <span className="block text-amber-200">{t('{n} characters: servers take at most {most}.', { n: firstName.length, most: LONGEST_SERVER_NAME })}</span>}
        {rival && <span className="block truncate text-amber-200">{t('{name} gets this name.', { name: rival })}</span>}
      </span>
    </label>
    {holder && <span className="flex min-w-0 items-center gap-2">
      <span className="truncate">{t('{name} has this name', { name: holder.name })}</span>
      <button type="button" disabled={busy} onClick={() => onCompare(map)} className="inline-flex shrink-0 items-center gap-1 rounded border border-zinc-700 px-2 py-0.5 text-zinc-300 hover:bg-zinc-800 disabled:opacity-40">
        <Columns2 className="h-3.5 w-3.5"/>{t('Compare')}</button>
    </span>}
    <span className="flex w-20 shrink-0 flex-col items-end">
      <span className="min-h-3.5 leading-3.5"><QualityBadge hint={estimate} rated={!!map.record?.rating} narrow/></span>
      <StarsShown value={map.record?.rating} size={10}/>
    </span>
  </li>;
}

/** "Names with a random ending" tab of the clean-up window: maps a clean archive had given a cut name with a piece of a checksum
 * get their first names back. Where another map has that name by now, the two can be compared. */
export function RandomNamesPanel({ undone, onRenamed, onMetaUpdated, onMapsRemoved, onStep, onUndo }: {
  /** Counts what was undone in the bar at the bottom edge */
  undone: number;
  onRenamed?: (result: FirstNamesResult) => void;
  onMetaUpdated: (meta: IndexMetaResponse) => void;
  onMapsRemoved?: (attempted: string[], partial: boolean, result: LibraryMoveResult) => void;
  /** A step that moved no file, for the bar */
  onStep?: (note: LibraryNote) => void;
  /** Undoes what the bar offers; not given while it offers nothing */
  onUndo?: () => void;
}) {
  const [maps, setMaps] = useState<RandomName[] | null>(null);
  /** Where he has changed the ticks set in advance, by the id of the map: two files can have the same content */
  const [ticks, setTicks] = useState<Record<string, boolean>>({});
  const [shown, setShown] = useState(PAGE);
  const [canRename, setCanRename] = useState(false);
  const [busy, setBusy] = useState<'rename' | 'compare' | ''>('');
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');
  /** The two maps beside each other: copies of one map as a group, two different ones only to look at */
  const [pair, setPair] = useState<{ group?: NearCopyGroup; maps: SelectedMaps } | null>(null);
  /** The steps made here, after each of which the list is read again */
  const [steps, setSteps] = useState(0);

  useEffect(() => { fetchMapManagement().then(({ enabled }) => setCanRename(enabled)).catch(() => setCanRename(false)); }, []);
  useEffect(() => { setNotice(''); }, [undone]);
  useEffect(() => {
    let live = true;
    fetchRandomNames().then((found) => { if (live) setMaps(found); }).catch((e) => { if (live) setProblem(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; };
  }, [undone, steps]);

  const all = maps ?? [], isTicked = (map: RandomName) => !map.holder && (ticks[map.id] ?? !!map.suggested);
  const chosen = all.filter(isTicked), free = all.filter(({ holder }) => !holder).length, page = all.slice(0, shown);
  const gets = new Map(chosen.map((map) => [map.firstName.toLowerCase(), map]));
  const estimates = useEstimates(page.map(({ id }) => id), `${undone}|${steps}`);

  /** Only one map can have a name: a tick takes away that of another map that wants the same one */
  const tick = (map: RandomName, on: boolean) => setTicks((old) => ({ ...old,
    ...(on && Object.fromEntries(all.filter(({ firstName }) => sameName(firstName, map.firstName)).map(({ id }) => [id, false]))), [map.id]: on }));

  async function rename() {
    setBusy('rename');
    setProblem('');
    setNotice('');
    try {
      const result = await giveFirstNames(chosen);
      onRenamed?.(result);
      setNotice(renamedText(result));
      setSteps((n) => n + 1);
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy('');
    }
  }

  async function compare({ id, holder }: RandomName) {
    setBusy('compare');
    setProblem('');
    try {
      const [selected, { alike, score }] = await Promise.all([postJob<SelectedMaps>('/api/library/near-copies/selected', { ids: [id, holder!.id] }),
        jobRequest<PairComparison>(`/api/library/near-copies/compare?a=${encodeURIComponent(id)}&b=${encodeURIComponent(holder!.id)}`)]);
      const members = [...selected.members].sort(keepOrder(selected.members)).map((member, i) => ({ ...member, suggested: !i }));
      setPair({ maps: selected, ...(alike && { group: { members, best: score, pairs: [{ a: members[0].id, b: members[1].id, score }] } }) });
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy('');
    }
  }
  /** After a decision the window closes, because the list goes on with other maps */
  function decided(says: string) {
    setPair(null);
    setNotice(says);
    setSteps((n) => n + 1);
  }
  async function keepOne(member: NearCopyMember, kept: NearCopyMember, name: string): Promise<undefined> {
    const result = await deleteMaps([member.id], [[member.id, kept.id]], name === kept.name ? [] : [[kept.id, name]], [[member.id, member.key!], [kept.id, kept.key!]]);
    onMetaUpdated(result.meta);
    if (result.failed.length) throw new Error(result.failed[0].error);
    onMapsRemoved?.([member.id], false, result);
    decided([t('Moved {name} to {folder}', { name: member.name, folder: result.backupDir ?? '' }), takenText(result, kept.name), renamedText(result)].filter(Boolean).join(' · '));
  }
  async function keepBoth(left: NearCopyMember, right: NearCopyMember): Promise<undefined> {
    const keys: [string, string] = [left.key!, right.key!];
    await decideCopies('both', [keys], true);
    onStep?.({ text: t('You keep both: {left} and {right}', { left: left.name, right: right.name }), undo: { decided: { kind: 'both', pairs: [keys] } } });
    decided('');
  }

  return <div className="space-y-3 text-sm text-zinc-300">
    <p className="text-zinc-400">{t('A clean archive had cut the names of these maps and put random characters behind them. Here they get back the names they had before. Your stars, categories, tags and saved lists stay with them.')}</p>
    {!canRename && <p className="text-amber-300">{t('Turn on Map management in Settings to rename maps here.')}</p>}
    {problem && <p role="alert" className="text-rose-300">{problem}</p>}
    {notice && <p role="status" className="break-words text-emerald-300">{notice}</p>}
    {!maps ? !problem && <p className="text-zinc-500">{t('Loading the list…')}</p> : !all.length ? <p className="text-zinc-500">{t('There is no map with a random ending whose name from before is known.')}</p> : <>
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" disabled={!canRename || !!busy || !chosen.length} onClick={() => void rename()}
          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 font-medium text-white hover:bg-emerald-500 disabled:opacity-40">
          {busy === 'rename' ? <Loader2 className="h-4 w-4 animate-spin"/> : <PencilLine className="h-4 w-4"/>}
          {busy === 'rename' ? t('Renaming...') : tp(chosen.length, 'Rename {n} map', 'Rename {n} maps', { n: number(chosen.length) })}
        </button>
        <span className="text-zinc-400">{tp(free, 'The name of {n} map is free.', 'The names of {n} maps are free.', { n: number(free) })}{' '}
          {free < all.length && tp(all.length - free, 'That of {n} map belongs to another map now.', 'Those of {n} maps belong to other maps now.', { n: number(all.length - free) })}</span>
      </div>
      <ul className="divide-y divide-zinc-800/70 rounded-lg border border-zinc-800 text-xs">
        {page.map((map) => {
          const winner = gets.get(map.firstName.toLowerCase());
          return <Row key={map.id} map={map} ticked={isTicked(map)} rival={winner && winner !== map ? winner.name : undefined} estimate={estimates[map.id]} busy={!!busy} onTick={tick} onCompare={compare}/>;
        })}
      </ul>
      {shown < all.length && <button type="button" onClick={() => setShown((n) => n + PAGE)} className="rounded-lg border border-zinc-700 px-3 py-1.5 text-zinc-300 hover:bg-zinc-800">
        {t('Show more ({n} left)', { n: number(all.length - shown) })}</button>}
    </>}
    {pair && (pair.group ? <NearCopyCompare groups={[pair.group]} start={0} canDelete={canRename} undone={undone} onDelete={keepOne} onBoth={keepBoth} onUndo={onUndo} onClose={() => setPair(null)}/>
      : <SelectedPairs maps={pair.maps} onClose={() => setPair(null)}/>)}
  </div>;
}
