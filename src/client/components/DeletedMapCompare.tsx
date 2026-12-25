import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ChevronLeft, ChevronRight, Equal, Loader2, Undo2 } from 'lucide-react';
import type { OwnerRecord } from '@shared/apiTypes';
import { compareKeyAction, isCopy, type CompareAction, type NearCopyMember } from '@shared/nearCopyTypes';
import { locale, t } from '../i18n';
import { jobRequest } from '../utils/jobRequest';
import { deletedAt } from '../utils/mapManagement';
import type { DeletedRow } from './DeletedMapsPanel';
import { button, CompareWindow, KeptName, useKeptName, usePairComparison, type ComparedMap } from './NearCopyCompare';
import { CompareNotice } from './SelectedMapsCompare';

/** A deleted map with the maps of the library most like it, the best first; none when the library has no such map */
interface Found { file: string; map?: NearCopyMember; copies: NearCopyMember[]; problem?: string }
const NONE: NearCopyMember = { id: '', name: '', file: '', size: 0, mtimeMs: 0, polygons: 0, props: 0, waypoints: 0, gameplay: '', suggested: false };
const contentOf = ({ key, id }: ComparedMap) => key ?? id;

/**
 * Deleted maps, one after another, on the left; on the right the map of the library most like it, or another one chosen from
 * the similar ones. The deleted map takes the place of that one, stays deleted, or comes back beside it. A map that is no copy
 * of it, another version for example or its mirror image, never goes for it.
 */
export function DeletedMapCompare({ maps, open, onOpen, canRestore, notice, onSwap, onLeave, onRestore, onUndo, onClose }: {
  /** The maps to go through, and the file of the one on screen */
  maps: DeletedRow[]; open: string; onOpen: (file: string) => void; canRestore: boolean;
  /** What the last step did besides moving files */
  notice?: string;
  onSwap: (map: DeletedRow, copy: NearCopyMember, name: string) => Promise<void>;
  /** The three steps fail with the reason. A map they are done with may be among `maps` no longer. */
  onLeave: (map: DeletedRow, copy?: NearCopyMember) => Promise<void>;
  onRestore: (map: DeletedRow, copy?: NearCopyMember) => Promise<void>;
  /** Takes the last step back; not given while there is none */
  onUndo?: () => void;
  /** `file`: the map that was on screen */
  onClose: (file: string) => void;
}) {
  // Where a map was that is gone the next one follows
  const place = useRef(0), known = maps.findIndex(({ file }) => file === open), at = known >= 0 ? known : Math.min(place.current, maps.length - 1), deleted = maps[at];
  useEffect(() => {
    place.current = at;
    if (known < 0) onOpen(deleted.file);
  });
  // What was found last stays on screen until the next map has come, so that the window does not blink
  const [found, setFound] = useState<Found>();
  const [rightId, setRightId] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [atEnd, setAtEnd] = useState(false);
  const [seen, setSeen] = useState('');
  useEffect(() => {
    const controller = new AbortController(), { file, record } = deleted as { file: string; record?: OwnerRecord };
    setProblem('');
    jobRequest<{ members: NearCopyMember[] }>('/api/library/removed/similar?file=' + encodeURIComponent(file), { signal: controller.signal })
      .then(({ members: [map, ...copies] }) => { setFound({ file, map: map && { ...map, record }, copies }); setRightId((copies.find(({ id }) => id === deleted.review?.copy?.id) ?? copies[0])?.id ?? ''); })
      .catch((e) => { if (!controller.signal.aborted) setFound({ file, copies: [], problem: e instanceof Error ? e.message : String(e) }); });
    return () => controller.abort();
  }, [deleted.file]);
  const loading = found?.file !== deleted.file;
  const map = found?.map, right = found?.copies.find(({ id }) => id === rightId), pair = map && right;
  const result = usePairComparison(map, right), copy = pair && (!result.comparison || isCopy(result.comparison)), names = useKeptName(map ?? NONE, right ?? NONE, 'left');
  const ready = !busy && !loading && (!pair || (result.settled && seen === contentOf(map) + '|' + contentOf(right)));

  function go(to: number) {
    setAtEnd(to >= maps.length);
    if (to >= 0 && to < maps.length) onOpen(maps[to].file);
  }
  async function decide(work: () => Promise<void>) {
    setBusy(true);
    setProblem('');
    try {
      await work();
      // In the list of all maps the one that stays deleted keeps its place
      const next = maps[at + 1];
      setAtEnd(!next);
      if (next) onOpen(next.file);
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  function act(action: CompareAction) {
    if (busy) return;
    if (action === 'undo') onUndo?.();
    else if (action === 'previous' || action === 'next') go(at + (action === 'next' ? 1 : -1));
    else if (!ready) return;
    else if (action === 'right') void decide(() => onLeave(deleted, right));
    else if (!canRestore) return;
    else if (action === 'left') void decide(() => copy ? onSwap(deleted, right, names.of('left')) : onRestore(deleted));
    else if (copy && action === 'both') void decide(() => onRestore(deleted, right));
    else if (copy && action === 'name') names.next();
  }
  const onKey = (key: string, repeat: boolean) => {
    const action = compareKeyAction(key, repeat, ready);
    if (action) act(action);
    return !!action || !!compareKeyAction(key, false, true);
  };
  const top = <>
    <button type="button" className={button} disabled={busy || at <= 0} aria-label={t('previous_map')} title={t('previous_map')} onClick={() => go(at - 1)}><ChevronLeft size={16}/></button>
    <span className="tabular-nums">{t('map_i_of', { i: (at + 1).toLocaleString(locale), n: maps.length.toLocaleString(locale) })}</span>
    <button type="button" className={button} disabled={busy || at + 1 >= maps.length} aria-label={t('next_map')} title={t('next_map')} onClick={() => go(at + 1)}><ChevronRight size={16}/></button>
    <span className="text-zinc-400" role="status">{loading ? t('loading') : t('deleted_when', { when: deletedAt(deleted.deleted) })}</span>
  </>;
  const keep = button + ' border-emerald-500/40 text-emerald-200', name = names.of('left');
  const actions = <div className="flex flex-wrap content-start items-center justify-end gap-2 lg:max-w-3xl">
    {!canRestore && <span className="basis-full text-right text-amber-300">{t('turn_on_map_management_in_settings_2')}</span>}
    {problem ? <span role="alert" className="basis-full whitespace-pre-line text-right text-rose-300">{problem}</span>
      : atEnd && <span role="status" className="basis-full text-right text-cyan-200">{t('that_was_the_last_map_of_the_list')}</span>}
    {canRestore && copy && names.names.length > 1 && <KeptName names={names} longest={name.length}/>}
    <button type="button" className={keep} disabled={!canRestore || !ready} aria-keyshortcuts="ArrowLeft" onClick={() => act('left')}><ArrowLeft size={15}/>
      {!copy ? t('put_back') : name === map.name ? t('bring_back_the_left_one_delete_the_right') : t('bring_back_the_left_one_as_name_delete', { name })}</button>
    <button type="button" className={keep} disabled={!ready} aria-keyshortcuts="ArrowRight" onClick={() => act('right')}
      title={t('nothing_changes_and_this_map_does_not')}>{t('leave_it_deleted')}<ArrowRight size={15}/></button>
    {copy && <button type="button" className={button} disabled={!canRestore || !ready} aria-keyshortcuts="B" onClick={() => act('both')}
      title={t('the_deleted_map_comes_back_and_the_map')}><Equal size={15}/>{t('keep_both')} (B)</button>}
    <button type="button" className={button} disabled={busy || at <= 0} aria-label={t('previous_map')} title={t('previous_map')} aria-keyshortcuts="ArrowUp" onClick={() => act('previous')}><ArrowUp size={15}/></button>
    <button type="button" className={button} disabled={busy} aria-keyshortcuts="ArrowDown" onClick={() => act('next')}><ArrowDown size={15}/>{t('next')}</button>
    <button type="button" className={button} disabled={busy || !onUndo} aria-keyshortcuts="Backspace" onClick={() => act('undo')} title={t('takes_the_last_step_back')}>
      {busy ? <Loader2 size={15} className="animate-spin"/> : <Undo2 size={15}/>}{t('undo')}</button>
  </div>;
  const label = t('compare_a_deleted_map'), close = () => onClose(deleted.file);
  if (!found) return <CompareNotice label={label} onClose={close}/>;
  if (!pair) return <CompareNotice label={label} onClose={close} onKey={onKey}
    problem={loading ? undefined : found.problem ?? t('the_library_has_no_map_like_name', { name: deleted.name })}>{top}{actions}</CompareNotice>;
  return <CompareWindow label={label} left={map} right={right} members={found.copies} fixed="left" onSeen={(a, b) => setSeen(contentOf(a) + '|' + contentOf(b))}
    onPick={(_side, id) => setRightId(id)} result={result} place={top} actions={actions} onKey={onKey} onClose={close}
    hint={<>{notice && <span role="status" className="text-emerald-300">{notice} · </span>}
      {!copy ? t('on_the_left_the_deleted_map_on_the_right') : t('on_the_left_the_deleted_map_on_the_right_2')}</>}/>;
}
