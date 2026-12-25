import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { Columns2, Loader2, Search, Square, Star, Trash2 } from 'lucide-react';
import type { IndexMetaResponse, LibraryMoveResult, OwnedMap, OwnerRecord } from '@shared/apiTypes';
import {
  bulkRemovals, CERTAIN_COPY, normalNames, reachesScore, withDecision, withNames, withoutMembers, withoutPair, withRecords, type NearCopyGroup, type NearCopyMember,
  type NearCopyReport, type RatingLeft,
} from '@shared/nearCopyTypes';
import { LONGEST_SERVER_NAME } from '@shared/mapNames';
import { locale, t, tp } from '../i18n';
import { recordText, renamedText, takenText } from '../utils/carriedRecords';
import { jobRequest, postJob } from '../utils/jobRequest';
import { decideCopies, deleteMaps, fetchMapManagement, handOverRatings } from '../utils/mapManagement';
import { NearCopyCompare, type Decided } from './NearCopyCompare';
import { RecordShown } from './StarPicker';
import type { LibraryNote } from './UndoBar';

const PAGE = 60;
const NAMES_KEY = 'soldat-map-studio.near-copies.names.v1';
const percent = (n: number) => n.toLocaleString(locale, { style: 'percent', maximumFractionDigits: 1 });
const size = (bytes: number) => (bytes / 1024).toLocaleString(locale, { maximumFractionDigits: 0 }) + ' KB';
const filesOf = (members: NearCopyMember[]) => members.flatMap((m): Array<[string, string]> => m.key ? [[m.id, m.key]] : []);
const withGroups = (report: NearCopyReport, groups: NearCopyGroup[]): NearCopyReport =>
  ({ ...report, groups, extraCopies: groups.reduce((n, g) => n + g.members.length - 1, 0) });
/** Whether many maps that stay get the normal names in one go: on unless he has switched it off */
export function useNormalNames(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(() => { try { return window.localStorage.getItem(NAMES_KEY) !== '0'; } catch { return true; } });
  return [on, (next) => {
    setOn(next);
    try { window.localStorage.setItem(NAMES_KEY, next ? '1' : '0'); } catch { /* The choice then lasts until the tab closes. */ }
  }];
}
/** `names`: those the maps that stay would get */
export function NormalNames({ names, on, onChange }: { names: string[]; on: boolean; onChange: (on: boolean) => void }) {
  const long = on ? names.filter((name) => name.length > LONGEST_SERVER_NAME).length : 0;
  return <label className="flex basis-full items-center gap-2">
    <input type="checkbox" className="accent-amber-500" checked={on} onChange={(e) => onChange(e.target.checked)}/>
    {t('The map that stays gets the normal name')} <span className="text-amber-200/80">({on ? tp(names.length, '{n} map gets another name', '{n} maps get another name') : t('no map gets another name')}){long > 0 && ' ' + tp(long,
      '{n} name is longer than {most} characters, which servers do not take.', '{n} names are longer than {most} characters, which servers do not take.', { n: long, most: LONGEST_SERVER_NAME })}</span>
  </label>;
}

/** The last search for near copies. It outlives the tab, so its result and the place in it are there when he comes back. */
export interface NearCopies {
  threshold: number;
  report: NearCopyReport | null;
  /** So many groups are listed */
  shown: number;
  /** The group on which the comparison was closed */
  at: number;
  searching: boolean;
  problem: string;
}

/** Keeps the search where the window stays. `undone` counts what was undone in the bar at the bottom edge. */
export function useNearCopies(undone = 0) {
  const [near, setNear] = useState<NearCopies>({ threshold: 97, report: null, shown: PAGE, at: 0, searching: false, problem: '' });
  const running = useRef<AbortController>(undefined);
  /** The report as it was before the last step, which is the one that can be undone */
  const before = useRef<NearCopyReport | null>(null);
  useEffect(() => () => running.current?.abort(), []);
  useEffect(() => {
    const { current } = before;
    if (current) setNear((now) => ({ ...now, report: current }));
    before.current = null;
  }, [undone]);

  /** `all`: also the pairs he keeps both of */
  async function search(all = false) {
    running.current?.abort();
    const controller = running.current = new AbortController();
    before.current = null;
    setNear((now) => ({ ...now, searching: true, problem: '' }));
    try {
      const report = await jobRequest<NearCopyReport>(`/api/library/near-copies?threshold=${near.threshold}${all ? '&all=1' : ''}`, { signal: controller.signal });
      setNear((now) => ({ ...now, report, shown: PAGE, at: 0, searching: false }));
    } catch (e) {
      if (running.current !== controller) return;
      setNear((now) => ({ ...now, searching: false, problem: controller.signal.aborted ? '' : e instanceof Error ? e.message : String(e) }));
    }
  }
  return { near, setNear, before, search, stop: () => running.current?.abort() };
}

/** Deleted maps whose stars or category their copy in the library does not have: one button hands them over */
function RatingsLeft({ items, onDone }: { items: RatingLeft[]; onDone: (taken: OwnedMap[], pairs: RatingLeft[]) => void }) {
  // Without a tick a map is not offered by the next search either
  const [without, setWithout] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const chosen = items.filter((item) => !without.has(item.from));
  async function handOver() {
    setBusy(true);
    setProblem('');
    try {
      onDone(await handOverRatings(chosen.map(({ from, to }) => ({ from, to }))), chosen);
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  async function leave(keys: RatingLeft['keys'], from: string) {
    const made = !without.has(from);
    setProblem('');
    try {
      await decideCopies('stars', keys, made);
      setWithout((old) => { const next = new Set(old); if (made) next.add(from); else next.delete(from); return next; });
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    }
  }
  return <section className="space-y-1.5 rounded-lg border border-amber-500/30 bg-amber-500/5 p-2">
    <div className="flex flex-wrap items-center gap-2">
      <p className="min-w-0 flex-1 text-amber-100">
        {tp(items.length, '{n} deleted map has your stars or category, and its copy in the library does not.',
          '{n} deleted maps have your stars or category, and their copies in the library do not.')}
      </p>
      <button type="button" disabled={busy || !chosen.length} onClick={() => void handOver()}
        className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 font-semibold text-zinc-950 hover:bg-amber-400 disabled:opacity-40">
        {busy ? <Loader2 className="h-4 w-4 animate-spin"/> : <Star className="h-4 w-4"/>}{t('Move the ratings ({count})', { count: chosen.length })}
      </button>
    </div>
    <ul className="max-h-48 space-y-0.5 overflow-y-auto text-xs">
      {items.map(({ from, name, toName, record, score, keys }) => <li key={from}><label className="flex min-w-0 items-center gap-2">
        <input type="checkbox" className="accent-amber-500" checked={!without.has(from)} disabled={busy}
          onChange={() => void leave(keys, from)}/>
        <span className="min-w-0 truncate text-zinc-400">{name} → <strong className="text-zinc-100">{toName}</strong></span>
        <span className="ml-auto shrink-0 text-amber-200">{recordText(record)}</span>
        <span className="w-12 shrink-0 text-right tabular-nums text-zinc-500">{percent(score)}</span>
      </label></li>)}
    </ul>
    <p className="text-xs text-zinc-500">{t('Left: the deleted map. Right: its copy that stayed. “Undo” under “Rate and sort” takes it back. A map without a tick is not offered again.')}</p>
    {problem && <p className="text-rose-300">{problem}</p>}
  </section>;
}

/**
 * "Near copies" tab of the clean-up window: maps that differ only in their name, a few bytes or the
 * archive variant of a scenery file, found by content. The owner compares them side by side and keeps one.
 */
export function NearCopiesPanel({ search: { near, setNear, before, search, stop }, onMetaUpdated, onMapsRemoved, undone = 0, onStep, onUndo }: {
  search: ReturnType<typeof useNearCopies>;
  onMetaUpdated: (meta: IndexMetaResponse) => void;
  /** Maps moved to the backup folder here (`partial`: some failed), so the pack selection drops them as well */
  onMapsRemoved?: (attempted: string[], partial: boolean, result: LibraryMoveResult) => void;
  /** Counts what was undone in the bar at the bottom edge */
  undone?: number;
  /** A step that moved no file, for the bar */
  onStep?: (note: LibraryNote) => void;
  /** Undoes what the bar offers; not given while it offers nothing */
  onUndo?: () => void;
}) {
  const { threshold, report, shown, at, searching } = near;
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');
  /** What the map kept last took over from the deleted one: the comparison window covers the notice */
  const [taken, setTaken] = useState('');
  const [canDelete, setCanDelete] = useState(false);
  const [compareAt, setCompareAt] = useState<number | null>(null);
  const [bulk, setBulk] = useState<'idle' | 'confirm' | 'running'>('idle');
  const [naming, setNaming] = useNormalNames();
  const change: Dispatch<SetStateAction<NearCopyReport | null>> = (next) => setNear((now) => ({ ...now, report: typeof next === 'function' ? next(now.report) : next }));

  useEffect(() => {
    fetchMapManagement().then(setCanDelete).catch(() => setCanDelete(false));
  }, []);
  useEffect(() => { setNotice(''); setTaken(''); }, [undone]);
  // While the tab was closed maps may have been deleted, changed or rated elsewhere
  useEffect(() => {
    if (!report?.groups.length) return;
    let live = true;
    const maps = report.groups.flatMap((g) => g.members.map((m) => [m.id, m.key]));
    postJob<{ gone: string[]; records: Record<string, OwnerRecord> }>('/api/library/near-copies/now', { maps }).then(({ gone, records }) => {
      if (live) change((r) => r && withGroups(r, withoutMembers(r.groups, new Set(gone)).map((g) => ({ ...g, members: g.members.map((m) => ({ ...m, record: records[m.id] })) }))));
    }).catch(() => { /* The list then shows what the search found; a map that is gone says so when it is opened. */ });
    return () => { live = false; };
  }, []);
  // Without this the next search would open the comparison by itself
  const empty = !report?.groups.length;
  useEffect(() => { if (empty) setCompareAt(null); }, [empty]);

  function find(all = false) {
    setCompareAt(null);
    setBulk('idle');
    setProblem('');
    void search(all);
  }

  async function deleteOne(member: NearCopyMember, kept: NearCopyMember, name: string): Promise<Decided | undefined> {
    const result = await deleteMaps([member.id], [[member.id, kept.id]], name === kept.name ? [] : [[kept.id, name]], filesOf([member, kept]));
    if (result.meta) onMetaUpdated(result.meta);
    if (result.failed.length) throw new Error(result.failed[0].error);
    if (result.moved > 0) {
      before.current = report;
      onMapsRemoved?.([member.id], false, result);
    }
    // Groups, best scores and suggestions are worked out again, so the bulk action never relies on a member that is gone
    const groups = withNames(withoutMembers(withRecords(report!.groups, result.taken), new Set([member.id]), kept.id), result.renamed);
    change((r) => r && withGroups(r, groups));
    setTaken([takenText(result, kept.name), renamedText(result)].filter(Boolean).join(' · '));
    setNotice(t('Moved {name} to {folder}', { name: member.name, folder: result.backupDir ?? '' }));
    return result.moved > 0 ? { groups, stays: result.renamed?.[0]?.id ?? kept.id } : undefined;
  }

  async function keepBoth(left: NearCopyMember, right: NearCopyMember, both: boolean): Promise<Decided> {
    const keys: [string, string] = [left.key!, right.key!];
    await decideCopies('both', keys, both);
    const groups = report!.all ? withDecision(report!.groups, left.id, right.id, both) : withoutPair(report!.groups, left.id, right.id);
    // Two maps that only a third one joins are no pair of the search
    const pair = report!.groups.some((g) => g.pairs.some(({ a, b }) => (a === left.id && b === right.id) || (a === right.id && b === left.id)));
    change((r) => r && { ...withGroups(r, groups), hidden: r.hidden + (!pair ? 0 : both ? 1 : -1) });
    setTaken('');
    if (both) {
      before.current = report;
      onStep?.({ text: t('You keep both: {left} and {right}', { left: left.name, right: right.name }), undo: { decided: { kind: 'both', pairs: [keys] } } });
    }
    return { groups, stays: left.id };
  }

  // Bulk removal only of copies with their own certain pair with the suggested map that play the same: polygon types,
  // fuel, kits, spawn points, bot waypoints and colliders. A copy that adds bot waypoints (often named …_wpts) or moves a flag looks the
  // same and must be chosen by hand.
  const certainCopies = report ? bulkRemovals(report.groups) : [];
  const certain = report?.groups.filter((g) => g.members.some((m) => certainCopies.includes(m))) ?? [];
  const going = new Set(certainCopies.map((m) => m.id)), names = canDelete && bulk !== 'idle' ? normalNames(certain, going) : [];

  async function deleteCertain() {
    setBulk('running');
    setProblem('');
    try {
      const ids = [...going];
      const result = await deleteMaps(ids, certain.flatMap((g) => {
        const stays = g.members.find((m) => m.suggested)!.id;
        return g.members.filter((m) => certainCopies.includes(m)).map((m): [string, string] => [m.id, stays]);
      }), naming ? names : [], filesOf(certain.flatMap((g) => g.members.filter((m) => m.suggested || going.has(m.id)))));
      if (result.meta) onMetaUpdated(result.meta);
      const groups = report;
      if (result.moved > 0) onMapsRemoved?.(ids, result.failed.length > 0, result);
      setTaken([takenText(result), renamedText(result)].filter(Boolean).join(' · '));
      setNotice(t('Moved {n} files to {folder}', { n: result.moved, folder: result.backupDir ?? '' }) +
        (result.failed.length ? ' · ' + t('{n} failed', { n: result.failed.length }) : ''));
      // Which of them could not be moved is known to a new search only
      if (result.failed.length) await search(report?.all);
      else change((r) => r && withGroups(r, withNames(withoutMembers(withRecords(r.groups, result.taken), going), result.renamed)));
      if (result.moved > 0) before.current = groups;
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    } finally {
      setBulk('idle');
    }
  }
  const quiet = 'inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 px-3 py-1.5 text-zinc-300 hover:bg-zinc-800';

  return <div className="space-y-3 text-sm text-zinc-300">
    <p className="text-zinc-400">{t('Finds maps by their content: the same layout and scenery under another name, often with a hexadecimal suffix such as _9437b49f. From 97 % they are copies; lower scores also show variants of one map, such as night or winter versions.')}</p>
    <div className="flex flex-wrap items-center gap-3">
      <label className="flex items-center gap-2">
        {t('Similarity from')}
        <input type="range" min={80} max={100} step={1} value={threshold} disabled={searching}
          onChange={(e) => { const threshold = Number(e.target.value); setNear((now) => ({ ...now, threshold })); }} className="w-40 accent-emerald-500"/>
        <span className="w-12 font-mono text-zinc-100">{threshold} %</span>
      </label>
      <button type="button" disabled={searching || bulk === 'running'} onClick={() => find()}
        className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 font-medium text-white hover:bg-emerald-500 disabled:opacity-40">
        {searching ? <Loader2 className="h-4 w-4 animate-spin"/> : <Search className="h-4 w-4"/>}{t('Search')}
      </button>
      {searching && <button type="button" onClick={stop} className={quiet}><Square className="h-3.5 w-3.5"/>{t('Stop')}</button>}
      {searching && <span className="text-zinc-500">{t('The first search reads every map (about half a minute); later searches take seconds.')}</span>}
    </div>
    {!canDelete && <p className="text-amber-300">{t('Turn on Map management in Settings to delete maps here.')}</p>}
    {(problem || near.problem) && <p role="alert" className="text-rose-300">{problem || near.problem}</p>}
    {notice && <p className="break-all text-emerald-300">{[notice, taken].filter(Boolean).join(' · ')}</p>}
    {report && !!report.ratingsLeft?.length && <RatingsLeft items={report.ratingsLeft} onDone={(got, pairs) => {
      const done = new Set(pairs.map(({ from }) => from));
      change((r) => r && { ...r, groups: withRecords(r.groups, got), ratingsLeft: r.ratingsLeft?.filter(({ from }) => !done.has(from)) });
      setTaken('');
      setNotice(tp(got.length, 'The stars or category went to {n} map.', 'The stars and categories went to {n} maps.'));
    }}/>}
    {report && <>
      <p className="text-zinc-400">
        {t('From {n} % up:', { n: Math.round(report.threshold * 100) })} {tp(report.groups.length, '{n} group', '{n} groups', { n: report.groups.length.toLocaleString(locale) })} · {tp(report.extraCopies, '{n} extra copy', '{n} extra copies', { n: report.extraCopies.toLocaleString(locale) })} · {t('{maps} maps searched in {s} s', { maps: report.maps.toLocaleString(locale), s: (report.ms / 1000).toLocaleString(locale, { maximumFractionDigits: 1 }) })}
      </p>
      {report.hidden > 0 && <p className="text-zinc-400">
        {report.all ? tp(report.hidden, 'Among them is {n} pair you keep both of.', 'Among them are {n} pairs you keep both of.')
          : tp(report.hidden, '{n} pair you keep both of is left out.', '{n} pairs you keep both of are left out.')}{' '}
        <button type="button" disabled={searching} onClick={() => find(!report.all)} className="underline hover:text-zinc-100 disabled:opacity-40">{report.all ? t('Leave them out') : t('Show them too')}</button>
      </p>}
      {report.groups.length > 0 && <div className="flex flex-wrap items-center gap-2">
        {at > 0 && at < report.groups.length && <button type="button" onClick={() => setCompareAt(at)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-700 px-3 py-1.5 text-white hover:bg-cyan-600">
          <Columns2 className="h-4 w-4"/>{t('Go on from group {n}', { n: (at + 1).toLocaleString(locale) })}
        </button>}
        <button type="button" onClick={() => setCompareAt(0)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 px-3 py-1.5 text-cyan-200 hover:bg-cyan-500/10">
          <Columns2 className="h-4 w-4"/>{t('Compare from the first group')}
        </button>
        {canDelete && certainCopies.length > 0 && (bulk === 'confirm' ? <span className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-amber-100">
          {tp(certainCopies.length, 'Keep the suggested map of each group and move {n} copy to the backup folder?',
            'Keep the suggested map of each group and move {n} copies to the backup folder?', { n: certainCopies.length.toLocaleString(locale) })}
          {names.length > 0 && <NormalNames names={names.map(([, name]) => name)} on={naming} onChange={setNaming}/>}
          <button type="button" className="rounded bg-amber-500 px-2 py-0.5 font-semibold text-zinc-950" onClick={() => void deleteCertain()}>{t('Move {n} files', { n: certainCopies.length.toLocaleString(locale) })}</button>
          <button type="button" className="px-2 py-0.5 text-zinc-300 underline" onClick={() => setBulk('idle')}>{t('Cancel')}</button>
        </span> : <button type="button" disabled={bulk === 'running'} onClick={() => setBulk('confirm')}
          className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 px-3 py-1.5 text-amber-200 hover:bg-amber-500/10 disabled:opacity-40">
          {bulk === 'running' ? <Loader2 className="h-4 w-4 animate-spin"/> : <Trash2 className="h-4 w-4"/>}
          {t('Delete copies in {n} certain groups', { n: certain.length.toLocaleString(locale) })}
        </button>)}
        {canDelete && certainCopies.length > 0 && <span className="basis-full text-xs text-zinc-500">
          {t('Certain: 99.5 % or more against the suggested map, and they play the same: polygon types, fuel, grenades and medikits, and all spawn points, bot waypoints and colliders in the same places.')}
        </span>}
      </div>}
      <ul className="space-y-2">
        {report.groups.slice(0, shown).map((g, i) => <li key={g.members.map((m) => m.id).join('|')} className="rounded-lg border border-zinc-800 bg-zinc-950/40 p-2">
          <div className="mb-1 flex items-center gap-2">
            <span className={'rounded px-1.5 py-0.5 font-mono text-xs ' + (reachesScore(g.best, CERTAIN_COPY) ? 'bg-emerald-500/15 text-emerald-300' : 'bg-cyan-500/10 text-cyan-200')}>{percent(g.best)}</span>
            <span className="text-xs text-zinc-500">{tp(g.members.length, '{n} map', '{n} maps', { n: g.members.length })}</span>
            <button type="button" onClick={() => setCompareAt(i)} className="ml-auto inline-flex items-center gap-1 rounded border border-zinc-700 px-2 py-0.5 text-xs hover:bg-zinc-800">
              <Columns2 className="h-3.5 w-3.5"/>{t('Compare')}
            </button>
          </div>
          <ul className="grid gap-0.5 text-xs">
            {g.members.map((m) => <li key={m.id} className="flex min-w-0 items-center gap-2" title={m.file}>
              <span className={'min-w-0 truncate ' + (m.suggested ? 'font-semibold text-zinc-100' : 'text-zinc-300')}>{m.name}</span>
              {m.suggested && <span className="shrink-0 rounded bg-emerald-500/15 px-1 text-[10px] text-emerald-300">{t('suggested')}</span>}
              {m.record && <span className="flex shrink-0 items-center gap-1.5"><RecordShown record={m.record} size={11}/></span>}
              {m.waypoints > 0 && <span className="shrink-0 rounded bg-cyan-500/10 px-1 text-[10px] text-cyan-200">{t('{n} bot waypoints', { n: m.waypoints })}</span>}
              <span className="ml-auto shrink-0 tabular-nums text-zinc-500">{size(m.size)} · {new Date(m.mtimeMs).toLocaleDateString(locale)} · {m.polygons.toLocaleString(locale)} / {m.props.toLocaleString(locale)}</span>
            </li>)}
          </ul>
        </li>)}
      </ul>
      {shown < report.groups.length && <button type="button" onClick={() => setNear((now) => ({ ...now, shown: now.shown + PAGE }))}
        className="rounded-lg border border-zinc-700 px-3 py-1.5 text-zinc-300 hover:bg-zinc-800">
        {t('Show more ({n} left)', { n: (report.groups.length - shown).toLocaleString(locale) })}
      </button>}
    </>}
    {report && compareAt !== null && report.groups.length > 0 && <NearCopyCompare groups={report.groups} all={report.all} start={compareAt}
      canDelete={canDelete} notice={taken} undone={undone} onDelete={deleteOne} onBoth={keepBoth} onUndo={onUndo}
      onClose={(at) => { setCompareAt(null); setNear((now) => ({ ...now, at })); }}/>}
  </div>;
}
