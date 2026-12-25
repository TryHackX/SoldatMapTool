import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Columns2, Loader2, Search, Wrench } from 'lucide-react';
import type { FaultyMap, IndexMetaResponse, LibraryFaults, LibraryMoveResult, RepairedMaps } from '@shared/apiTypes';
import { FAULT_KINDS, repairedWith, type FaultKind, type MapFaults } from '@shared/mapFaults';
import type { QualityHint } from '@shared/trainingLabels';
import { locale, t, tp } from '../i18n';
import { inPortions, jobRequest, postJob } from '../utils/jobRequest';
import { reasonOf } from '../utils/mapCache';
import { deleteMaps, fetchMapManagement } from '../utils/mapManagement';
import { useMapThumbnail } from '../utils/useMapThumbnail';
import { QualityBadge, useEstimates } from './QualityBadge';
import { RepairCompare, type RepairedPair } from './RepairCompare';
import { ResultBox } from './ResultBox';
import { StarsShown } from './StarPicker';

const PAGE = 60, PORTION = 25;
const URL_FAULTS = '/api/library/faults';
const BUTTON = 'inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 px-3 py-1.5 text-zinc-200 hover:bg-zinc-800 disabled:opacity-40';
const number = (n: number) => n.toLocaleString(locale);

const kindName = (kind: FaultKind): string => ({
  walls: t('walls_players_walk_through'), gaps: t('gaps_inside_walls'), bots: t('broken_bot_paths'), scenery: t('scenery_nobody_can_see'),
})[kind];
const kindText = (kind: FaultKind): string => ({
  walls: t('these_walls_and_floors_look_solid'),
  gaps: t('inside_thick_walls_the_game_has_holes'),
  bots: t('some_points_of_the_bot_paths_lead'),
  scenery: t('some_objects_stand_so_far_away'),
})[kind];

function faultText(kind: FaultKind, { [kind]: n = 0, bottomless }: MapFaults): string {
  if (kind === 'walls') return bottomless ? t('nothing_is_solid_players_fall_through') : tp(n, 'polygons_stop_nobody', { n: number(n) });
  return kind === 'gaps' ? tp(n, 'gaps', { n: number(n) }) : kind === 'bots' ? tp(n, 'points_with_dead_links', { n: number(n) })
    : tp(n, 'objects_out_of_reach', { n: number(n) });
}
/** What a repair of this kind does to a map with these faults */
const repairText = (faults: MapFaults): string => FAULT_KINDS.filter((kind) => faults[kind]).map((kind) => faultText(kind, faults)).join(' · ');

/** The copy on which this kind was repaired, when it is in the library */
const copyOf = (map: FaultyMap, kind: FaultKind) => map.copies?.find(({ kinds }) => kinds.includes(kind));

function Row({ map, kind, ticked, estimate, busy, onTick, onRepair, onCompare }: {
  map: FaultyMap; kind: FaultKind; ticked: boolean; estimate?: QualityHint; busy: boolean;
  onTick: () => void; onRepair: () => void; onCompare: () => void;
}) {
  const { url } = useMapThumbnail(map.id, map.crc32, map.hasThumbnail), copy = copyOf(map, kind);
  const small = 'inline-flex shrink-0 items-center gap-1 rounded border border-zinc-700 px-2 py-0.5 text-zinc-200 hover:bg-zinc-800 disabled:opacity-40';
  return <li className="flex min-w-0 items-center gap-3 px-3 py-1.5 hover:bg-zinc-800/40">
    <label className="flex min-w-0 flex-1 items-center gap-3">
      <input type="checkbox" className="accent-emerald-500" checked={ticked} disabled={busy || !!copy} aria-label={map.name} onChange={onTick}/>
      <span className="h-10 w-16 shrink-0 overflow-hidden rounded bg-zinc-950">{url && <img src={url} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover"/>}</span>
      <span className="min-w-0">
        <span className="block truncate font-semibold text-zinc-100" title={map.id}>{map.name}</span>
        <span className="block truncate text-zinc-400">{faultText(kind, map.faults)}</span>
      </span>
    </label>
    {copy ? <span className="flex min-w-0 items-center gap-2">
      <span className="truncate text-emerald-300">{t('repaired_copy_name', { name: copy.name })}</span>
      <button type="button" disabled={busy} onClick={onCompare} className={small}><Columns2 className="h-3.5 w-3.5"/>{t('compare')}</button>
    </span> : <button type="button" disabled={busy} onClick={onRepair} title={t('writes_a_repaired_copy_and_shows_both')} className={small}>
      <Wrench className="h-3.5 w-3.5"/>{t('repair')}</button>}
    <span className="flex w-20 shrink-0 flex-col items-end">
      <span className="min-h-3.5 leading-3.5"><QualityBadge hint={estimate} rated={!!map.record?.rating} narrow/></span>
      <StarsShown value={map.record?.rating} size={10}/>
    </span>
  </li>;
}

interface Written { copies: RepairedMaps['copies']; failed: RepairedMaps['failed']; stopped: boolean; kind: FaultKind; removed?: number }

/** "Faults in maps" tab of the clean-up window: maps with faults their pictures do not show, the best ones first. A repair writes a
 * copy beside the map; only in the comparison can the copy take its place. */
export function FaultsPanel({ undone, onMetaUpdated, onMapsRemoved, onUndo }: {
  /** Counts what was undone in the bar at the bottom edge */
  undone: number;
  onMetaUpdated: (meta: IndexMetaResponse) => void;
  onMapsRemoved?: (attempted: string[], partial: boolean, result: LibraryMoveResult) => void;
  /** Undoes what the bar offers; not given while it offers nothing */
  onUndo?: () => void;
}) {
  const [found, setFound] = useState<LibraryFaults>();
  /** Changes with every step after which the list is read again */
  const [step, setStep] = useState(0);
  const [kind, setKind] = useState<FaultKind>('walls');
  const [ticks, setTicks] = useState<ReadonlySet<string>>(new Set());
  const [shown, setShown] = useState(PAGE);
  const [canDelete, setCanDelete] = useState(false);
  const [run, setRun] = useState<{ done: number; total: number }>();
  const [written, setWritten] = useState<Written>();
  const [pairs, setPairs] = useState<RepairedPair[]>();
  const [problem, setProblem] = useState('');
  const stop = useRef<AbortController>(undefined);
  useEffect(() => () => stop.current?.abort(), []);

  useEffect(() => { fetchMapManagement().then(({ enabled }) => setCanDelete(enabled)).catch(() => setCanDelete(false)); }, []);
  // While the search runs every answer says how far it is, and the next question follows
  useEffect(() => {
    const controller = new AbortController(), { signal } = controller;
    const follow = async () => {
      for (;;) {
        const answer = await jobRequest<LibraryFaults>(URL_FAULTS, { signal });
        setFound(answer);
        if (answer.maps) return;
      }
    };
    // A search that ended early is told once; the next answer has what was read until then
    follow().catch((err) => {
      if (signal.aborted) return;
      setProblem(reasonOf(err));
      return follow();
    }).catch(() => { /* The reason stands there already. */ });
    return () => controller.abort();
  }, [undone, step]);

  async function search(stopIt = false) {
    setProblem('');
    try { await postJob(URL_FAULTS, stopIt ? { stop: true } : {}); }
    catch (err) { setProblem(reasonOf(err)); }
    setStep((n) => n + 1);
  }

  const maps = found?.maps ?? [], counts = Object.fromEntries(FAULT_KINDS.map((one) => [one, maps.filter(({ faults }) => faults[one]).length])) as Record<FaultKind, number>;
  const list = maps.filter(({ faults }) => faults[kind]), page = list.slice(0, shown);
  const chosen = list.filter((map) => ticks.has(map.id) && !copyOf(map, kind)), open = page.filter((map) => !copyOf(map, kind));
  const estimates = useEstimates(page.map(({ id }) => id), `${undone}|${step}`);
  const pairOf = (map: FaultyMap): RepairedPair => { const { id, kinds } = copyOf(map, kind)!; return { id: map.id, copy: id, walls: kinds.includes('walls') }; };

  async function repair(wanted: FaultyMap[], show: boolean) {
    const { signal } = stop.current = new AbortController();
    setProblem('');
    setWritten(undefined);
    let answers: RepairedMaps[] = [];
    try {
      await inPortions(wanted.map(({ id, key }) => [id, key]), PORTION, async (portion) => {
        // Never aborted on the way: the copies of a portion that was sent are written, and he has to hear of them
        const answer = await postJob<RepairedMaps>(URL_FAULTS + '/repair', { kind, maps: portion });
        answers = [...answers, answer];
      }, (done, total) => setRun({ done, total }), signal);
    } catch (err) {
      setProblem(reasonOf(err));
    }
    const copies = answers.flatMap((answer) => answer.copies), failed = answers.flatMap((answer) => answer.failed);
    setRun(undefined);
    setTicks(new Set());
    if (answers.length) onMetaUpdated(answers.at(-1)!.meta);
    if (copies.length || failed.length) setWritten({ copies, failed, stopped: signal.aborted, kind });
    if (show && copies.length) setPairs(copies.map(toPair));
    setStep((n) => n + 1);
  }
  const toPair = ({ id, copy, repaired }: RepairedMaps['copies'][number]): RepairedPair => ({ id, copy: copy.id, walls: !!repaired.walls });

  /** What the last run wrote goes to the bin again */
  async function removeCopies(copies: Written['copies']) {
    setProblem('');
    setRun({ done: 0, total: copies.length });
    try {
      const ids = copies.map(({ copy }) => copy.id), result = await deleteMaps(ids);
      onMetaUpdated(result.meta);
      if (result.moved) onMapsRemoved?.(ids, result.failed.length > 0, result);
      if (result.failed.length) throw new Error(result.failed.map(({ name, error }) => `${name}: ${error}`).join('\n'));
      setWritten(undefined);
    } catch (err) {
      setProblem(reasonOf(err));
    } finally {
      setRun(undefined);
      setStep((n) => n + 1);
    }
  }

  const reading = found && !found.maps ? found : undefined, unread = found?.maps ? found.unread : 0;
  const fresh = written?.copies.filter(({ already }) => !already) ?? [];
  return <div className="space-y-3 text-sm text-zinc-300">
    <p className="text-zinc-400">{t('some_faults_of_a_map_cannot_be_seen')}</p>
    {problem && <p role="alert" className="whitespace-pre-line text-rose-300">{problem}</p>}
    {!found && !problem && <p className="text-zinc-500">{t('loading_the_list')}</p>}
    {unread > 0 && <div className="flex flex-wrap items-center gap-3 rounded-lg border border-zinc-800 bg-zinc-950/60 p-3">
      <button type="button" onClick={() => void search()} className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 font-medium text-white hover:bg-emerald-500">
        <Search className="h-4 w-4"/>{tp(unread, 'look_for_faults_in_maps', { n: number(unread) })}</button>
      <span className="text-zinc-400">{t('this_takes_about_a_minute_for_a_large')}</span>
    </div>}
    {reading && <div className="space-y-2">
      <div className="flex items-center gap-3">
        <Loader2 className="h-4 w-4 animate-spin text-emerald-400"/>
        <span role="status">{t('read_done_of_total_maps', { done: number(reading.done), total: number(reading.total) })}</span>
        <button type="button" onClick={() => void search(true)} className={BUTTON}>{t('stop')}</button>
      </div>
      <progress className="h-1.5 w-full accent-emerald-500" max={reading.total} value={reading.done} aria-label={t('looking_for_faults_in_maps')}/>
    </div>}
    {found?.maps && (maps.length > 0 || !unread) && <>
      <div role="radiogroup" aria-label={t('kind_of_fault')} className="flex flex-wrap gap-1 text-xs">
        {FAULT_KINDS.map((one) => <button key={one} type="button" role="radio" aria-checked={kind === one} disabled={!!run} onClick={() => { setKind(one); setTicks(new Set()); setShown(PAGE); }}
          className={'rounded-md border px-2.5 py-1.5 font-semibold ' + (kind === one ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200' : 'border-zinc-800 text-zinc-400 hover:text-zinc-200')}>
          {kindName(one)} <span className="font-mono font-normal text-zinc-500">{number(counts[one])}</span></button>)}
      </div>
      {!list.length ? <p className="flex items-center gap-2 text-emerald-300"><CheckCircle2 className="h-4 w-4"/>{unread ? t('none_in_the_maps_read_so_far') : t('no_map_of_the_library_has_this_fault')}</p> : <>
        <p className="text-xs leading-relaxed text-zinc-400">{kindText(kind)}
          {repairedWith(kind).length > 1 && ' ' + t('faults_of_the_other_kinds_that_change')}</p>
        <div className="flex flex-wrap items-center gap-2">
          {run ? <>
            <span role="status" className="inline-flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin"/>{t('done_of_total', { done: number(run.done), total: number(run.total) })}</span>
            <button type="button" onClick={() => stop.current?.abort()} className={BUTTON}>{t('stop')}</button>
          </> : <>
            <button type="button" disabled={!chosen.length} onClick={() => void repair(chosen, false)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 font-medium text-white hover:bg-emerald-500 disabled:opacity-40">
              <Wrench className="h-4 w-4"/>{tp(chosen.length, 'write_repaired_copies_of_maps', { n: number(chosen.length) })}</button>
            {open.length > 0 && <button type="button" className={BUTTON} onClick={() => setTicks(chosen.length === open.length ? new Set() : new Set(open.map(({ id }) => id)))}>
              {chosen.length === open.length ? t('deselect_all') : t('tick_those_shown_below')}</button>}
          </>}
        </div>
      </>}
      {written && <ResultBox done={written.copies.length} failed={written.failed.length} stopped={written.stopped}
        title={tp(written.copies.length, 'repaired_copies_are_in_the_library', { n: number(written.copies.length) })}>
        {written.copies.slice(0, 5).map(({ id, name, copy, repaired }) => <p key={id} className="break-words text-xs text-zinc-300">{name} → <strong>{copy.name}</strong>: {repairText(repaired)}</p>)}
        {written.copies.length > 5 && <p className="text-xs text-zinc-400">{tp(written.copies.length - 5, 'and_more', { n: number(written.copies.length - 5) })}</p>}
        {written.failed.map(({ name, error }) => <p key={name} className="break-words text-xs text-red-200">{name}: {error}</p>)}
        {written.copies.length > 0 && <div className="flex flex-wrap gap-2 pt-1 text-xs">
          <button type="button" disabled={!!run} onClick={() => setPairs(written.copies.map(toPair))} className={BUTTON}><Columns2 className="h-3.5 w-3.5"/>{t('compare_with_the_originals')}</button>
          {canDelete && fresh.length > 0 && <button type="button" disabled={!!run} onClick={() => void removeCopies(fresh)} title={t('the_copies_go_to_the_bin_your_maps_stay')} className={BUTTON}>{t('remove_these_copies_again')}</button>}
        </div>}
      </ResultBox>}
      {list.length > 0 && <ul className="divide-y divide-zinc-800/70 rounded-lg border border-zinc-800 text-xs">
        {page.map((map) => <Row key={map.id} map={map} kind={kind} ticked={ticks.has(map.id) && !copyOf(map, kind)} estimate={estimates[map.id]} busy={!!run}
          onTick={() => setTicks((old) => { const next = new Set(old); if (!next.delete(map.id)) next.add(map.id); return next; })}
          onRepair={() => void repair([map], true)} onCompare={() => setPairs([pairOf(map)])}/>)}
      </ul>}
      {shown < list.length && <button type="button" onClick={() => setShown((n) => n + PAGE)} className={BUTTON}>{t('show_more_left', { n: number(list.length - shown) })}</button>}
      {found.unreadable > 0 && <p className="text-xs text-zinc-500">{tp(found.unreadable, 'maps_are_damaged_and_could_not_be_read', { n: number(found.unreadable) })}</p>}
    </>}
    {pairs && <RepairCompare pairs={pairs} canDelete={canDelete} undone={undone} onMetaUpdated={onMetaUpdated} onUndo={onUndo}
      onMapsRemoved={(ids, partial, result) => { onMapsRemoved?.(ids, partial, result); setWritten(undefined); }}
      onClose={() => { setPairs(undefined); setStep((n) => n + 1); }}/>}
  </div>;
}
