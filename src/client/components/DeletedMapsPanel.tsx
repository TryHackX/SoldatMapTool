import { useEffect, useRef, useState } from 'react';
import { ArrowLeftRight, Columns2, Loader2, Undo2 } from 'lucide-react';
import type { DeletedMap, DeletedMapReview, DeletedReason, LibraryRestoreResult, LibrarySwapResult } from '@shared/apiTypes';
import { namesInAdvance } from '@shared/mapNames';
import type { NearCopyMember } from '@shared/nearCopyTypes';
import { locale, t, tp } from '../i18n';
import { renamedText, takenText } from '../utils/carriedRecords';
import { decideCopies, deletedAt, fetchDeletedMaps, fetchDeletedReview, fetchMapManagement, purgeMaps, restoreMaps, swapMaps } from '../utils/mapManagement';
import { BinList } from './BinList';
import { DeletedMapCompare } from './DeletedMapCompare';
import { NormalNames, useNormalNames } from './NearCopiesPanel';
import { RecordShown } from './StarPicker';
import type { LibraryNote } from './UndoBar';

const PAGE = 100;
const number = (n: number) => n.toLocaleString(locale);

/** A deleted map with what is worth knowing of it */
export type DeletedRow = DeletedMap & { review?: DeletedMapReview };
/** Which of those worth a look are listed: for one reason, or those the owner had deleted by himself */
type Choice = DeletedReason | 'hand';
const REASONS: Array<[Choice, name: string, says: string]> = [
  ['scenery', 'New scenery', 'You deleted the map with the new, larger pictures of the sceneries. The copy that stayed has the small old ones.'],
  ['types', 'Other polygon types', 'In the copy that stayed some polygons do something else, for example they are normal ground instead of deadly.'],
  ['play', 'Plays differently', 'The copy that stayed has other spawn points, colliders, bot waypoints, jet fuel or kits.'],
  ['gone', 'No copy left', 'No map of the library is a copy of these.'],
  ['hand', 'Deleted by hand', 'You deleted these one by one or had excluded them before. Their copies in the library have the small old pictures of the sceneries.'],
];
const listed = (rows: DeletedRow[], choice: Choice) => rows.filter(({ review, bulk }) => review && (choice === 'hand' ? !bulk : bulk && review.reasons.includes(choice))).sort((a, b) => b.review!.newer - a.review!.newer);

/** The rows after deleted maps have taken the places of their copies. Others of the same copy that only had its new pictures miss nothing any more. */
function afterSwaps(rows: DeletedRow[], { restored }: LibrarySwapResult): DeletedRow[] {
  const back = new Map(restored.map((map) => [map.file, map])), instead = new Map(restored.map((map) => [map.copy, map])), keys = new Map(rows.map(({ file, key }) => [file, key]));
  const given = new Set(restored.map(({ name }) => name.toLowerCase()));
  return rows.filter(({ file }) => !back.has(file)).map((row) => row.firstName && given.has(row.firstName.toLowerCase()) ? { ...row, firstName: undefined } : row).map((row) => {
    const { review } = row, now = review?.copy && instead.get(review.copy.id);
    return !now ? row : { ...row, review: review.reasons.join() === 'scenery' ? undefined : { ...review, copy: { ...review.copy!, id: now.id, name: now.name, key: keys.get(now.file)! } } };
  });
}

/** What differs between a deleted map and its copy, in a few words */
function Differs({ review: { newer, play } }: { review: DeletedMapReview }) {
  return <span className="flex shrink-0 gap-1 text-[11px]">
    {newer > 0 && <span className="rounded bg-cyan-500/15 px-1.5 text-cyan-200">{t('New scenery: {count}', { count: number(newer) })}</span>}
    {play.length > 0 && <span className="rounded bg-amber-500/15 px-1.5 text-amber-200">{play.map((label) => t(label)).join(', ')}</span>}
  </span>;
}

/** The list and the place in it. They outlive the tab, so both are there when he comes back; the list is then read again. */
export function useDeletedMaps() {
  const [rows, setRows] = useState<DeletedRow[] | null>(null);
  /** Only the maps worth another look, which are searched for not before he wants to see them */
  const [worth, setWorth] = useState(false);
  const [choice, setChoice] = useState<Choice>();
  /** The map on which the comparison was closed */
  const [last, setLast] = useState('');
  return { rows, setRows, worth, setWorth, choice, setChoice, last, setLast };
}

/** The bin in the clean-up window: every map deleted in the program, and among them those that had something their copies do not
 * have. They can be put back alone or in the place of the copy. */
export function DeletedMapsPanel({ list: { rows, setRows, worth, setWorth, choice: chosen, setChoice, last, setLast }, undone, onRestored, onSwapped, onStep, onUndo }: {
  list: ReturnType<typeof useDeletedMaps>;
  /** Counts what was undone in the bar at the bottom edge */
  undone: number;
  onRestored?: (result: LibraryRestoreResult) => void;
  onSwapped?: (result: LibrarySwapResult) => void;
  /** A step that moved no file, for the bar */
  onStep?: (note: LibraryNote) => void;
  /** Undoes what the bar offers; not given while it offers nothing */
  onUndo?: () => void;
}) {
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [search, setSearch] = useState('');
  const [shown, setShown] = useState(PAGE);
  const [canRestore, setCanRestore] = useState(false);
  const [busy, setBusy] = useState('');
  const [compare, setCompare] = useState('');
  const [bulk, setBulk] = useState<'idle' | 'confirm' | 'running'>('idle');
  const [naming, setNaming] = useNormalNames();
  /** The rows before the last step and the map it was about: the step can be undone */
  const before = useRef<{ rows: DeletedRow[]; file: string }>(undefined);
  /** The rows as they are when an answer comes; they are `ready` once all is known of them */
  const now = useRef({ rows: rows ?? [], ready: false, undone });
  now.current.rows = rows ?? [];

  useEffect(() => {
    fetchMapManagement().then(({ enabled }) => setCanRestore(enabled)).catch(() => setCanRestore(false));
  }, []);
  useEffect(() => {
    const step = now.current.undone === undone ? undefined : before.current, controller = new AbortController(), { signal } = controller;
    now.current.undone = undone;
    before.current = undefined;
    if (step && now.current.ready) {
      setNotice('');
      setRows(step.rows);
      setCompare((open) => open && step.file);
      return;
    }
    const failed = (e: unknown) => { if (!signal.aborted) setProblem(e instanceof Error ? e.message : String(e)); };
    now.current.ready = false;
    setProgress(worth ? { done: 0, total: 0 } : null);
    fetchDeletedMaps().then(async (maps) => {
      if (signal.aborted) return;
      setProblem('');
      setRows((old) => { const known = new Map(old?.map(({ file, review }) => [file, review])); return maps.map((map) => ({ ...map, review: known.get(map.file) })); });
      if (worth) {
        const found = new Map((await fetchDeletedReview((done, total) => { if (!signal.aborted) setProgress({ done, total }); }, signal)).map((review) => [review.file, review]));
        if (signal.aborted) return;
        setRows((all) => all && all.map((row) => ({ ...row, review: found.get(row.file) })));
      }
      setProgress(null);
      now.current.ready = true;
      before.current = undefined;
    }).catch(failed);
    return () => controller.abort();
  }, [undone, worth]);

  const all = rows ?? [], count = (which: Choice) => listed(all, which).length;
  const choice = chosen ?? (progress ? 'scenery' : REASONS.find(([reason]) => count(reason))?.[0] ?? 'scenery');
  const found = worth ? listed(all, choice) : all.filter(({ name }) => name.toLowerCase().includes(search.trim().toLowerCase())), at = Math.min(shown, found.length);
  const swaps = worth && choice === 'scenery' ? found.filter(({ review }) => review!.swap) : [], names = namesInAdvance(swaps.map((row) => ({ ...row, go: [row.review!.copy!.name] })));
  const renamed = names.filter((name, i) => name !== swaps[i].name), lastRow = found.findIndex(({ file }) => file === last);
  const lost = all.filter(({ review, bulk }) => review && bulk).length;
  // Without this the next choice or an undo would open the comparison by itself
  useEffect(() => { if (!found.length) setCompare(''); }, [!found.length]);

  function choose(next?: Choice) {
    setChoice(next);
    setShown(PAGE);
    setBulk('idle');
  }
  /** The rows after a step, which can be undone; `file` is the map it was about */
  function step(file: string, change: (rows: DeletedRow[]) => DeletedRow[]) {
    before.current = { rows: now.current.rows, file };
    setRows(change(now.current.rows));
  }
  const failure = (failed: Array<{ name: string; error: string }>) => failed.slice(0, 3).map(({ name, error }) => (name ? name + ': ' : '') + error).join('\n') +
    (failed.length > 3 ? '\n' + t('{n} failed', { n: number(failed.length) }) : '');

  /** Puts a map back. With `copy` both stay for good: the search for near copies does not ask about them either. */
  async function restore(row: DeletedRow, copy?: NearCopyMember) {
    const result = await restoreMaps([row.file], copy?.key ? [row.key, copy.key] : undefined);
    if (result.failed.length) throw new Error(failure(result.failed));
    step(row.file, (all) => all.filter(({ file }) => file !== row.file));
    setNotice('');
    onRestored?.(result);
  }
  async function putBack(row: DeletedRow) {
    setBusy(row.file);
    setProblem('');
    try { await restore(row); }
    catch (e) { setProblem(`${row.name}: ${e instanceof Error ? e.message : String(e)}`); }
    finally { setBusy(''); }
  }
  /** Several maps go back at once. Those that cannot stay in the bin, and it says why. */
  async function putAllBack(maps: DeletedMap[]) {
    setBusy(maps[0].file);
    setProblem('');
    try {
      const result = await restoreMaps(maps.map(({ file }) => file)), { failed } = result;
      if (result.restored.length) {
        // Which of them failed only the bin itself knows
        const left = failed.length ? new Set((await fetchDeletedMaps()).map(({ file }) => file)) : undefined, back = new Set(maps.map(({ file }) => file));
        step(maps[0].file, (all) => all.filter(({ file }) => left ? left.has(file) : !back.has(file)));
        setNotice('');
        onRestored?.(result);
      }
      if (failed.length) setProblem(failure(failed));
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy('');
    }
  }
  async function purge(maps: DeletedMap[]) {
    setBusy(maps[0].file);
    setProblem('');
    try {
      const { purged, failed } = await purgeMaps(maps.map(({ file }) => file)), gone = new Set(purged);
      // An undo must not list them again
      before.current = undefined;
      setRows((all) => all && all.filter(({ file }) => !gone.has(file)));
      setNotice(purged.length ? tp(purged.length, '{n} map is gone for good.', '{n} maps are gone for good.', { n: number(purged.length) }) : '');
      if (failed.length) setProblem(failure(failed));
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy('');
    }
  }
  async function swap(row: DeletedRow, copy: NearCopyMember, name: string) {
    const result = await swapMaps([{ file: row.file, id: copy.id, key: copy.key!, name }]);
    if (!result.restored.length) throw new Error(failure(result.failed));
    step(row.file, (all) => afterSwaps(all, result));
    setNotice([takenText(result, result.restored[0].name), renamedText(result)].filter(Boolean).join(' · '));
    onSwapped?.(result);
  }
  /** The map stays deleted and is not shown as a loss again */
  async function leave(row: DeletedRow, copy?: NearCopyMember) {
    // The map beside it need not be the copy the search has found, or a copy at all
    const keys: [string, string] = [row.key, (row.review ? row.review.copy?.key : copy?.key) ?? row.key];
    await decideCopies('deleted', [keys], true);
    step(row.file, (all) => all.map((one) => one.file === row.file ? { ...one, review: undefined } : one));
    setNotice('');
    onStep?.({ text: t('{name} stays deleted', { name: row.name }), undo: { decided: { kind: 'deleted', pairs: [keys] } } });
  }
  async function swapAll() {
    setBulk('running');
    setProblem('');
    setNotice('');
    try {
      const result = await swapMaps(swaps.map((row, i) => ({ file: row.file, id: row.review!.copy!.id, key: row.review!.copy!.key, name: naming ? names[i] : row.name })));
      if (result.restored.length) {
        step(last, (all) => afterSwaps(all, result));
        setNotice([tp(result.restored.length, '{n} map is back with the new scenery.', '{n} maps are back with the new scenery.', { n: number(result.restored.length) }), takenText(result), renamedText(result)].filter(Boolean).join(' · '));
        onSwapped?.(result);
      }
      if (result.failed.length) setProblem(failure(result.failed));
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    } finally {
      setBulk('idle');
    }
  }

  const chip = (on: boolean) => 'rounded-md border px-2.5 py-1 disabled:opacity-40 ' + (on ? 'border-cyan-500/50 bg-cyan-500/15 text-cyan-100' : 'border-zinc-700 text-zinc-300 hover:bg-zinc-800');
  return <div className="space-y-3 text-sm text-zinc-300">
    <div role="radiogroup" aria-label={t('What the bin shows')} className="flex flex-wrap items-center gap-2">
      <button type="button" role="radio" aria-checked={!worth} onClick={() => { setWorth(false); choose(); }} className={chip(!worth)}>{t('Everything')}{rows && ` (${number(all.length)})`}</button>
      <button type="button" role="radio" aria-checked={worth} onClick={() => { setWorth(true); choose(); }} className={chip(worth)}
        title={t('Of the maps you deleted together with many others, those that had something their copies in the library do not have.')}>{t('Worth a look')}{lost > 0 && ` (${number(lost)})`}</button>
    </div>
    {worth && !progress && rows && <p className="text-zinc-200">{lost ? tp(lost, '{n} of the maps you deleted together with many others had something its copy in the library does not have.',
      '{n} of the maps you deleted together with many others had something their copies in the library do not have.', { n: number(lost) }) : t('No map deleted together with many others is a loss: the copies in the library have all of it.')}</p>}
    {progress && !problem && <p role="status" className="flex items-center gap-2 text-zinc-400"><Loader2 className="h-4 w-4 animate-spin"/>
      {progress.total ? t('Comparing the deleted maps with the library: {done} of {total}…', { done: number(progress.done), total: number(progress.total) }) : t('Looking for the copies of the deleted maps. The first time takes about a minute.')}</p>}
    {!canRestore && <p className="text-amber-300">{t('Turn on Map management in Settings to put maps back here.')}</p>}
    {problem && <p role="alert" className="whitespace-pre-line text-rose-300">{problem}</p>}
    {notice && <p className="text-emerald-300">{notice}</p>}
    {worth && <div role="radiogroup" aria-label={t('Which deleted maps')} className="flex flex-wrap gap-2">
      {REASONS.map(([reason, name]) => <button key={reason} type="button" role="radio" aria-checked={choice === reason} disabled={!!progress && !count(reason)} onClick={() => choose(reason)}
        className={chip(choice === reason)}>{t(name)} ({number(count(reason))})</button>)}
    </div>}
    <p className="text-zinc-400">{worth ? t(REASONS.find(([reason]) => reason === choice)![2]) : t('Maps you deleted here. A map you put back goes to its old folder and has your stars, category and tags again.')}</p>
    {!rows ? !problem && <p className="text-zinc-500">{t('Loading the list…')}</p> : !worth ?
      <BinList maps={found} all={rows} search={search} onSearch={setSearch} canChange={canRestore} busy={!!busy} onOpen={setCompare} onRestore={putAllBack} onPurge={purge}/> : <>
      <div className="flex flex-wrap items-center gap-2">
        {lastRow > 0 && <button type="button" onClick={() => setCompare(last)} className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-700 px-3 py-1.5 text-white hover:bg-cyan-600">
          <Columns2 className="h-4 w-4"/>{t('Go on from map {n}', { n: number(lastRow + 1) })}</button>}
        {found.length > 0 && <button type="button" onClick={() => setCompare(found[0].file)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 px-3 py-1.5 text-cyan-200 hover:bg-cyan-500/10"><Columns2 className="h-4 w-4"/>{t('Compare from the first map')}</button>}
        {canRestore && swaps.length > 0 && (bulk === 'confirm' ? <span className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-amber-100">
          {tp(swaps.length, '{n} map comes back with the new scenery and its older copy goes to the backups. Stars and categories stay.',
            '{n} maps come back with the new scenery and their older copies go to the backups. Stars and categories stay.', { n: number(swaps.length) })}
          {renamed.length > 0 && <NormalNames names={renamed} on={naming} onChange={setNaming}/>}
          <button type="button" className="rounded bg-amber-500 px-2 py-0.5 font-semibold text-zinc-950" onClick={() => void swapAll()}>{tp(swaps.length, 'Swap {n} map', 'Swap {n} maps', { n: number(swaps.length) })}</button>
          <button type="button" className="px-2 py-0.5 text-zinc-300 underline" onClick={() => setBulk('idle')}>{t('Cancel')}</button>
        </span> : <button type="button" disabled={bulk === 'running'} onClick={() => setBulk('confirm')}
          title={t('Only maps that differ from their copy in nothing but the pictures. The others stay in the list, to be looked at.')}
          className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 px-3 py-1.5 text-amber-200 hover:bg-amber-500/10 disabled:opacity-40">
          {bulk === 'running' ? <Loader2 className="h-4 w-4 animate-spin"/> : <ArrowLeftRight className="h-4 w-4"/>}
          {bulk === 'running' ? t('Swapping… This can take half a minute.') : t('Swap all ({n})', { n: number(swaps.length) })}</button>)}
      </div>
      {!found.length && !progress && <p className="text-zinc-500">{t('No map is left here.')}</p>}
      <ul className={'divide-y divide-zinc-800/70 rounded-lg border-zinc-800 text-xs ' + (found.length ? 'border' : '')}>
        {found.slice(0, at).map((row) => {
          const { file, name, record, deleted, review } = row, copy = review?.copy;
          return <li key={file} className="flex min-w-0 items-center gap-3 px-3 hover:bg-zinc-800/40">
            <button type="button" onClick={() => setCompare(file)} title={t('Shows it beside the map of the library that is most like it.')} className="flex min-w-0 flex-1 items-center gap-3 py-1.5 text-left">
              <span className="min-w-0 truncate"><span className="font-semibold text-zinc-100">{name}</span>{copy && <span className="text-zinc-400"> → {copy.name}</span>}</span>
              {review && <Differs review={review}/>}
              {(copy?.record ?? record) && <span className="flex shrink-0 items-center gap-1.5"><RecordShown record={copy ? copy.record : record} size={11}/></span>}
              <span className="ml-auto shrink-0 tabular-nums text-zinc-500">{deletedAt(deleted)}</span>
            </button>
            {!copy && <button type="button" disabled={!canRestore || !!busy} onClick={() => void putBack(row)}
              className="inline-flex shrink-0 items-center gap-1 rounded border border-emerald-500/40 px-2 py-0.5 text-emerald-200 hover:bg-emerald-500/10 disabled:opacity-40">
              {busy === file ? <Loader2 className="h-3.5 w-3.5 animate-spin"/> : <Undo2 className="h-3.5 w-3.5"/>}{t('Put back')}</button>}
          </li>;
        })}
      </ul>
      {at < found.length && <button type="button" onClick={() => setShown((n) => n + PAGE)}
        className="rounded-lg border border-zinc-700 px-3 py-1.5 text-zinc-300 hover:bg-zinc-800">
        {t('Show more ({n} left)', { n: number(found.length - at) })}
      </button>}
    </>}
    {compare && found.length > 0 && <DeletedMapCompare maps={found} open={compare} onOpen={setCompare} canRestore={canRestore} notice={notice}
      onSwap={swap} onLeave={leave} onRestore={restore} onUndo={onUndo} onClose={(file) => { setLast(file); setCompare(''); }}/>}
  </div>;
}
