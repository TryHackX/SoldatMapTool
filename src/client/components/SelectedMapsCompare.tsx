import { useEffect, useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { EditorVersion, MapIndexEntry } from '@shared/apiTypes';
import type { PairComparison, SelectedMaps } from '@shared/nearCopyTypes';
import { serializePms, type PmsMapData } from '@shared/pmsParser';
import { readVersion } from '../editor/keptMaps';
import { locale, t, tp } from '../i18n';
import { uint8ToBase64 } from '../utils/binary';
import { jobRequest, postJob } from '../utils/jobRequest';
import { reasonOf } from '../utils/mapCache';
import type { PairSide } from '../utils/stageCamera';
import { useModalDismiss } from '../utils/useModalDismiss';
import { button, chooseMap, type ComparedMap, CompareWindow, usePairComparison } from './NearCopyCompare';

/** The keys that go through the pairs of the near copies. Left and right keep a map there, so here they do nothing. */
const STEP_KEYS: Record<string, number> = { ArrowUp: -1, ArrowDown: 1, ' ': 1 };
type Steps = SelectedMaps['steps'];
/** The pair on screen: one of the steps, or two maps chosen by hand at that step */
interface ShownPair { step: number; chosen?: Steps[number] }

/** The step before or after the pair on screen, if there is one. From a chosen pair the way back leads to the step it was chosen at. */
export function stepFrom(steps: Steps, { step, chosen }: ShownPair, by: number): ShownPair | undefined {
  const to = !chosen ? step + by : by < 0 ? step : Math.min(step + 1, steps.length - 1);
  return steps[to] && { step: to };
}

export function pickMap(steps: Steps, shown: ShownPair, side: PairSide, id: string): ShownPair {
  const [left, right] = shown.chosen ?? steps[shown.step], chosen = chooseMap(left, right, side, id);
  const at = steps.findIndex((pair) => pair.join('|') === chosen.join('|'));
  return at < 0 ? { step: shown.step, chosen } : { step: at };
}

/**
 * The maps selected on the list, compared in pairs: the versions of one map one after another, the older one on the
 * left. The server puts maps that are alike together; any other two can be chosen. Nothing is deleted here.
 */
export function SelectedMapsCompare({ ids, onClose }: { ids: string[]; onClose: () => void }) {
  const [maps, setMaps] = useState<SelectedMaps>();
  const [problem, setProblem] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    jobRequest<SelectedMaps>('/api/library/near-copies/selected', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }), signal: controller.signal,
    }).then(setMaps).catch((e) => { if (!controller.signal.aborted) setProblem(e instanceof Error ? e.message : String(e)); });
    return () => controller.abort();
  }, [ids]);
  if (maps?.steps.length) return <SelectedPairs maps={maps} onClose={onClose}/>;
  return <CompareNotice label={t('Compare selected maps')} problem={maps ? t('Could not read: {names}', { names: maps.unreadable.join(', ') }) : problem} onClose={onClose}/>;
}

/** A map on the left and on the right the preview of a repair or a merging, which is not saved yet. The server does not know
 * the preview, so what differs is only marked on the maps. */
export function PreviewCompare({ map, preview, onClose }: { map: MapIndexEntry; preview: PmsMapData; onClose: () => void }) {
  const original: ComparedMap = { id: map.id, name: map.baseName, file: map.fullPath, size: map.fileSize, mtimeMs: map.mtimeMs, polygons: map.polygonCount, props: map.activePropCount,
    waypoints: map.activeWaypointCount, gameplay: map.id, suggested: false };
  const changed: ComparedMap = { ...original, id: map.id + '|preview', name: t('preview of changes'), polygons: preview.polygons.length, props: preview.props.filter((prop) => prop.active).length, data: preview };
  return <CompareWindow label={t('Compare a preview with its original')} left={original} right={changed} members={[changed]} fixed="left" onPick={() => {}}
    result={{ settled: true, problem: t('The list of differences is there once the map is saved.') }} place={null} onKey={() => false} onClose={onClose}
    hint={t('On the left the map as it is, on the right the preview of changes.')}/>;
}

/** On the left an earlier save of a map, on the right the map as it is in the editor. */
export function VersionCompare({ version, time, map, onClose }: { version: EditorVersion; time: string; map: PmsMapData; onClose: () => void }) {
  const [old, setOld] = useState<PmsMapData>();
  const [problem, setProblem] = useState('');
  const [comparison, setComparison] = useState<PairComparison>();
  useEffect(() => {
    const controller = new AbortController(), { signal } = controller;
    const fail = (err: unknown) => { if (!signal.aborted) setProblem(reasonOf(err)); };
    readVersion(version, map).then((read) => { if (!signal.aborted) setOld(read); }).catch(fail);
    postJob<PairComparison>(`/api/editor/versions/${encodeURIComponent(version.id)}/compare`, { pmsBase64: uint8ToBase64(serializePms(map)) }, signal)
      .then((read) => { if (!signal.aborted) setComparison(read); }).catch(fail);
    return () => controller.abort();
  }, [version, map]);
  const label = t('Compare an earlier save with the map in the editor');
  if (!old) return <CompareNotice label={label} problem={problem} onClose={onClose}/>;
  const side = (name: string, data: PmsMapData): ComparedMap => ({ id: name, name, file: '', size: 0, mtimeMs: 0, polygons: data.polygons.length, props: data.props.filter((prop) => prop.active).length,
    waypoints: data.waypoints.filter((point) => point.active).length, gameplay: '', suggested: false, data });
  const left = side(`${version.name} · ${time}`, old), right = side(t('in the editor'), map);
  return <CompareWindow label={label} left={left} right={right} members={[right]} fixed="left" onPick={() => {}}
    result={{ settled: !!comparison || !!problem, comparison, problem: problem || undefined }} place={null} onKey={() => false} onClose={onClose}
    hint={t('On the left the earlier save, on the right the map in the editor.')}/>;
}

/** In the place of a comparison window: that it is being prepared, or why there is nothing to compare */
export function CompareNotice({ label, problem, children, onKey, onClose }: {
  label: string; problem?: string; children?: ReactNode;
  /** Says whether there is a use for this key */
  onKey?: (key: string, repeat: boolean) => boolean; onClose: () => void;
}) {
  const backdrop = useModalDismiss(true, onClose);
  return <div {...backdrop} aria-label={label} onKeyDown={(e) => { if (onKey?.(e.key, e.repeat)) e.preventDefault(); }}
    className="fixed inset-0 z-[60] flex items-center justify-center bg-black/85 p-4">
    <div className="flex max-w-xl flex-wrap items-center gap-4 rounded-xl border border-zinc-700 bg-zinc-900 px-5 py-4 text-sm text-zinc-200 shadow-2xl">
      {problem ? <span role="alert" className="text-amber-200">{problem}</span> : <span role="status">{t('Comparing…')}</span>}
      {children}
      <button type="button" className={button} onClick={onClose}>{t('Close')}</button>
    </div>
  </div>;
}

export function SelectedPairs({ maps: { members, steps, apart, unreadable }, onClose }: { maps: SelectedMaps; onClose: () => void }) {
  const [shown, setShown] = useState<ShownPair>({ step: 0 });
  const [left, right] = (shown.chosen ?? steps[shown.step]).map((id) => members.find((m) => m.id === id)!);
  const result = usePairComparison(left, right);
  const previous = stepFrom(steps, shown, -1), next = stepFrom(steps, shown, 1);
  const go = (to?: ShownPair) => { if (to) setShown(to); };
  return <CompareWindow label={t('Compare selected maps')} left={left} right={right} members={members} result={result} onClose={onClose}
    onPick={(side, id) => setShown(pickMap(steps, shown, side, id))}
    onKey={(key) => {
      if (!STEP_KEYS[key]) return false;
      go(STEP_KEYS[key] < 0 ? previous : next);
      return true;
    }}
    place={<>
      <button type="button" className={button} disabled={!previous} aria-label={t('Previous pair')} onClick={() => go(previous)}><ChevronLeft size={16}/></button>
      <span className="tabular-nums">{shown.chosen ? t('Chosen pair') : t('Pair {i} of {n}', { i: shown.step + 1, n: steps.length })}</span>
      <button type="button" className={button} disabled={!next} aria-label={t('Next pair')} onClick={() => go(next)}><ChevronRight size={16}/></button>
      {members.length > 2 && <span className="text-zinc-400">{tp(members.length, '{n} selected map', '{n} selected maps', { n: members.length.toLocaleString(locale) })}
        {apart.length > 0 && <span title={apart.join(', ')}> · {tp(apart.length, '{n} is like no other', '{n} are like no other', { n: apart.length.toLocaleString(locale) })}</span>}</span>}
      {unreadable.length > 0 && <span className="text-amber-300">{t('Could not read: {names}', { names: unreadable.join(', ') })}</span>}
    </>}
    hint={members.length > 2 ? t('↑ ↓ go through the pairs, the older map on the left. You can also choose any two of the maps above the pictures. Nothing is deleted here.')
      : t('The older map is on the left. Nothing is deleted here.')}/>;
}
