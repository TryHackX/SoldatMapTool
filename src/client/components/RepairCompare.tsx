import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ChevronLeft, ChevronRight, Equal, Loader2, Undo2 } from 'lucide-react';
import type { IndexMetaResponse, LibraryMoveResult } from '@shared/apiTypes';
import { compareKeyAction, type CompareAction, type NearCopyMember, type SelectedMaps } from '@shared/nearCopyTypes';
import { locale, t } from '../i18n';
import { renamedText, takenText } from '../utils/carriedRecords';
import { postJob } from '../utils/jobRequest';
import { reasonOf } from '../utils/mapCache';
import { deleteMaps } from '../utils/mapManagement';
import { button, CompareWindow, usePairComparison } from './NearCopyCompare';
import { CompareNotice } from './SelectedMapsCompare';

/** A map and its repaired copy, both in the library. `walls`: ground became solid that stopped nobody. */
export interface RepairedPair { id: string; copy: string; walls: boolean }

interface Loaded { pair: RepairedPair; maps?: [map: NearCopyMember, copy: NearCopyMember]; problem?: string }
const contentOf = ({ key, id }: NearCopyMember) => key ?? id;

/**
 * Repaired copies on the right, one after another, each beside its map on the left. The copy takes the place of the map, is thrown
 * away, or both stay. The ratings follow, and every step can be taken back.
 */
export function RepairCompare({ pairs, canDelete, undone, onMetaUpdated, onMapsRemoved, onUndo, onClose }: {
  pairs: RepairedPair[];
  /** Only while Settings → Map management is on */
  canDelete: boolean;
  /** Counts what was undone in the bar at the bottom edge */
  undone: number;
  onMetaUpdated: (meta: IndexMetaResponse) => void;
  onMapsRemoved?: (attempted: string[], partial: boolean, result: LibraryMoveResult) => void;
  onUndo?: () => void;
  onClose: () => void;
}) {
  /** The pairs of which one map went, the last one at the end: an undo brings that one back */
  const [gone, setGone] = useState<RepairedPair[]>([]);
  const [at, setAt] = useState(0);
  const [loaded, setLoaded] = useState<Loaded>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');
  const [seen, setSeen] = useState('');
  const open = pairs.filter((pair) => !gone.includes(pair)), pair = open[Math.min(at, open.length - 1)] as RepairedPair | undefined;

  const steps = useRef(undone);
  useEffect(() => {
    if (steps.current === undone) return;
    steps.current = undone;
    const back = gone.at(-1);
    if (!back) return;
    setGone(gone.slice(0, -1));
    setAt(pairs.filter((one) => one === back || !gone.includes(one)).indexOf(back));
    setNotice('');
    setLoaded(undefined);
  }, [undone]);
  useEffect(() => {
    if (!pair) return;
    const controller = new AbortController();
    postJob<SelectedMaps>('/api/library/near-copies/selected', { ids: [pair.id, pair.copy] }, controller.signal).then(({ members }) => {
      const maps = [pair.id, pair.copy].map((id) => members.find((member) => member.id === id));
      setLoaded(maps[0] && maps[1] ? { pair, maps: [maps[0], maps[1]] } : { pair, problem: t('This map is no longer in the library. Search again.') });
    }).catch((err) => { if (!controller.signal.aborted) setLoaded({ pair, problem: reasonOf(err) }); });
    return () => controller.abort();
  }, [pair]);

  const maps = loaded?.maps, [map, copy] = maps ?? [], result = usePairComparison(map, copy);
  const loading = !!pair && loaded?.pair !== pair, ready = !busy && !loading && !!maps && result.settled && seen === contentOf(maps[0]) + '|' + contentOf(maps[1]);

  const go = (to: number) => { if (to >= 0 && to < open.length) { setAt(to); setProblem(''); } };
  /** `leaves` goes to the bin, `stays` is called `name` from then on */
  async function decide(leaves: NearCopyMember, stays: NearCopyMember, name: string) {
    setBusy(true);
    setProblem('');
    try {
      const done = await deleteMaps([leaves.id], [[leaves.id, stays.id]], name === stays.name ? [] : [[stays.id, name]], [[leaves.id, leaves.key!], [stays.id, stays.key!]]);
      onMetaUpdated(done.meta);
      if (done.failed.length) throw new Error(done.failed[0].error);
      onMapsRemoved?.([leaves.id], false, done);
      setNotice([t('Moved {name} to {folder}', { name: leaves.name, folder: done.backupDir ?? '' }), takenText(done, stays.name), renamedText(done)].filter(Boolean).join(' · '));
      setGone((before) => [...before, pair!]);
      setAt(Math.min(at, open.length - 2));
    } catch (err) {
      setProblem(reasonOf(err));
    } finally {
      setBusy(false);
    }
  }
  function act(action: CompareAction) {
    if (busy) return;
    if (action === 'undo') onUndo?.();
    else if (action === 'previous' || action === 'next') go(at + (action === 'next' ? 1 : -1));
    else if (!ready) return;
    else if (action === 'both') { if (at + 1 < open.length) go(at + 1); else onClose(); }
    else if (!canDelete) return;
    else if (action === 'right') void decide(map!, copy!, map!.name);
    else if (action === 'left') void decide(copy!, map!, map!.name);
  }
  const onKey = (key: string, repeat: boolean) => {
    const action = compareKeyAction(key, repeat, ready);
    if (action) act(action);
    return !!action || !!compareKeyAction(key, false, true);
  };

  const label = t('Compare a map with its repaired copy');
  const undo = <button type="button" className={button} disabled={busy || !onUndo} aria-keyshortcuts="Backspace" onClick={() => act('undo')} title={t('Takes the last step back.')}>
    {busy ? <Loader2 size={15} className="animate-spin"/> : <Undo2 size={15}/>}{t('Undo')}</button>;
  if (!pair) return <CompareNotice label={label} onClose={onClose} onKey={onKey} problem={[t('That was the last repaired copy.'), notice].filter(Boolean).join(' ')}>{undo}</CompareNotice>;
  const top = open.length > 1 && <>
    <button type="button" className={button} disabled={busy || at <= 0} aria-label={t('Previous map')} title={t('Previous map')} onClick={() => go(at - 1)}><ChevronLeft size={16}/></button>
    <span className="tabular-nums">{t('Map {i} of {n}', { i: (at + 1).toLocaleString(locale), n: open.length.toLocaleString(locale) })}</span>
    <button type="button" className={button} disabled={busy || at + 1 >= open.length} aria-label={t('Next map')} title={t('Next map')} onClick={() => go(at + 1)}><ChevronRight size={16}/></button>
  </>;
  if (!map || !copy) return <CompareNotice label={label} onClose={onClose} onKey={onKey} problem={loading ? undefined : loaded?.problem}>{top}{undo}</CompareNotice>;
  return <CompareWindow label={label} left={map} right={copy} members={[map, copy]} marked onPick={() => {}} result={result} place={top} onKey={onKey} onClose={onClose}
    onSeen={(a, b) => setSeen(contentOf(a) + '|' + contentOf(b))}
    actions={<div className="flex flex-wrap content-start items-center justify-end gap-2 lg:max-w-3xl">
      {pair.walls && <span className="basis-full text-right text-amber-200">{t('The marked walls stop players now. If one of them hid a secret way, that way is closed in the copy.')}</span>}
      <span className="basis-full text-right text-zinc-400">{t('If you play this map on other servers, keep the original as well: a server may only let in players with exactly its file.')}</span>
      {!canDelete && <span className="basis-full text-right text-amber-300">{t('Turn on Map management in Settings to replace the original here.')}</span>}
      {problem && <span role="alert" className="basis-full whitespace-pre-line text-right text-rose-300">{problem}</span>}
      <button type="button" className={button} disabled={!canDelete || !ready} aria-keyshortcuts="ArrowLeft" onClick={() => act('left')}
        title={t('The repaired copy goes to the bin, and your map stays as it is.')}><ArrowLeft size={15}/>{t('Throw the copy away')}</button>
      <button type="button" className={button + ' border-emerald-500/40 text-emerald-200'} disabled={!canDelete || !ready} aria-keyshortcuts="ArrowRight" onClick={() => act('right')}
        title={t('Your map goes to the bin. The copy gets its name, stars, category and tags.')}>{t('Replace the original')}<ArrowRight size={15}/></button>
      <button type="button" className={button} disabled={!ready} aria-keyshortcuts="B" onClick={() => act('both')} title={t('Both maps stay in the library.')}><Equal size={15}/>{t('Keep both')} (B)</button>
      {open.length > 1 && <>
        <button type="button" className={button} disabled={busy || at <= 0} aria-label={t('Previous map')} title={t('Previous map')} aria-keyshortcuts="ArrowUp" onClick={() => act('previous')}><ArrowUp size={15}/></button>
        <button type="button" className={button} disabled={busy || at + 1 >= open.length} aria-keyshortcuts="ArrowDown" onClick={() => act('next')}><ArrowDown size={15}/>{t('Next')}</button>
      </>}
      {undo}
    </div>}
    hint={<>{notice && <span role="status" className="text-emerald-300">{notice} · </span>}
      {t('On the left your map, on the right the repaired copy. The picture is the same, so the repaired ground is marked. → puts the copy in the place of your map, ← throws the copy away, B keeps both. Backspace takes the last step back.')}</>}/>;
}
