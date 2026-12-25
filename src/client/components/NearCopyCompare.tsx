import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode, type Ref } from 'react';
import {
  AlertTriangle, ArrowDown, ArrowLeft, ArrowLeftRight, ArrowRight, ArrowUp, ChevronLeft, ChevronRight, Columns2, Equal, History, Loader2, MoreHorizontal, Sparkles, SquareSplitHorizontal,
  Undo2, X,
} from 'lucide-react';
import { LONGEST_SERVER_NAME, nameInAdvance } from '@shared/mapNames';
import { mapMove } from '@shared/mapMove';
import type { PmsMapData } from '@shared/pmsParser';
import {
  changesPlay, compareKeyAction, keepsBoth, playLabels, playsDifferently, suggestionReason, type CompareAction, type MapDifference, type NearCopyGroup, type NearCopyMember,
  type PairComparison,
} from '@shared/nearCopyTypes';
import type { QualityHint } from '@shared/trainingLabels';
import { MapStage, StageControls } from './MapStage';
import { TerrainLegend } from './TerrainLegend';
import { locale, t, tp } from '../i18n';
import type { ChangeMarks } from '../renderer/changeMarks';
import { STAGE_OVERLAYS, type OverlayLayers } from '../renderer/types';
import { jobRequest } from '../utils/jobRequest';
import { changeAreas } from '../utils/changeAreas';
import { afterDecision, firstPair, isPairOf, lastPair, stepPair, type ShownPair } from '../utils/comparePairs';
import { fetchAndParseMap } from '../utils/mapCache';
import {
  cameraAt, movePairView, NEW_PAIR_VIEW, pairCameras, pairFrames, type PairSide, type PairStages, type PairView, type StageBox, type StageCamera, type WorldFrame,
} from '../utils/stageCamera';
import { useModalDismiss } from '../utils/useModalDismiss';
import { MenuButton, MenuItem } from './Menu';
import { AllObjectsButton, OverlayLayerChips, SceneryMotionChip, toggledObjects } from './OverlayLayerChips';
import { QualityBadge, useEstimates } from './QualityBadge';
import { changeMarks, seenChanges, ShowChanges, storeChangeChoice, storedChangeChoice, type ChangeChoice } from './ShowChanges';
import { RecordShown } from './StarPicker';

const percent = (n: number) => n.toLocaleString(locale, { style: 'percent', maximumFractionDigits: 1 });
const size = (bytes: number) => (bytes / 1024).toLocaleString(locale, { maximumFractionDigits: 0 }) + ' KB';
const date = (ms: number) => new Date(ms).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' });
export const button = 'inline-flex items-center justify-center gap-1.5 rounded-md border border-zinc-700 px-2.5 py-1.5 text-zinc-100 hover:bg-zinc-700 disabled:opacity-40';
type CameraChange = (camera: StageCamera) => StageCamera;
type StageReport = (stage?: StageBox) => void;
/** Two pictures next to each other, or one picture with a dividing line to drag */
type CompareMode = 'side' | 'split';
const MODE_KEY = 'soldat-map-studio.near-copies.compare.v1';

function storedMode(): CompareMode {
  try { return typeof window !== 'undefined' && window.localStorage.getItem(MODE_KEY) === 'split' ? 'split' : 'side'; }
  catch { return 'side'; }
}

const LAYERS_KEY = 'soldat-map-studio.near-copies.layers.v1';

/** What is drawn over the pictures of both maps: the layers of the main preview, as the owner left them here */
export function readLayers(stored: unknown): OverlayLayers {
  const saved = stored && typeof stored === 'object' ? stored as Record<string, unknown> : {};
  const layers = { ...STAGE_OVERLAYS };
  for (const name of Object.keys(layers) as Array<keyof OverlayLayers>) {
    const value = saved[name];
    if (typeof value === 'boolean') layers[name] = value;
  }
  return layers;
}

function storedLayers(): OverlayLayers {
  try { return readLayers(typeof window !== 'undefined' ? JSON.parse(window.localStorage.getItem(LAYERS_KEY) ?? 'null') : null); }
  catch { return readLayers(null); }
}

/**
 * Shown beside the suggestion: the two maps do not play the same, so the suggested one is not simply the
 * better copy. The lines that say why are marked in the list of differences.
 */
export function PlayCaution({ labels }: {
  /** What differs, as the list of differences names it; empty when only the search's digests are known */
  labels: string[];
}) {
  return <span className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-semibold text-amber-200"
    title={t('These two maps do not play the same: their polygon types, spawn points, bonuses, bot waypoints, colliders or kit and fuel settings differ. The marked lines below say how.')}>
    <AlertTriangle size={12}/>{labels.length ? t('Plays differently: {what}', { what: labels.map((label) => t(label)).join(', ') }) : t('Plays differently')}</span>;
}

/** Which map has the newer pictures of the sceneries, and which the older ones; in a mixed pair each map has both */
export function SceneryAge({ newer, older }: Pick<PaneHeadProps, 'newer' | 'older'>) {
  return <>
    {newer > 0 && <span className="inline-flex items-center gap-1 rounded bg-cyan-500/15 px-1.5 py-0.5 text-[11px] font-semibold text-cyan-200"
      title={t('So many scenery files have a larger picture here than in the other map: the same things drawn anew.')}>
      <Sparkles size={12}/>{t('New scenery: {count}', { count: newer.toLocaleString(locale) })}</span>}
    {older > 0 && <span className="inline-flex items-center gap-1 rounded bg-purple-500/20 px-1.5 py-0.5 text-[11px] font-semibold text-purple-200"
      title={t('So many scenery files have a smaller picture here than in the other map: the old drawings of the same things.')}>
      <History size={12}/>{t('Old scenery: {count}', { count: older.toLocaleString(locale) })}</span>}
  </>;
}

/** The parsed map of a library entry, for a preview: nothing while it loads, and `failed` when it could not be read */
interface LoadedMap { data?: PmsMapData; failed?: boolean }

/** A side of the comparison: a map of the library, or with `data` one that is not saved yet */
export type ComparedMap = NearCopyMember & { data?: PmsMapData };

/** Tells maps apart by what is in the file: a map that was renamed is the same, and another one may have its old name */
const contentOf = ({ key, id }: NearCopyMember) => key ?? id;
/** So long a pair has to stay before anything is asked for: a held key passes many of them */
const REST_MS = 80;

function useMap(map: ComparedMap): LoadedMap {
  const { id, data } = map, content = contentOf(map);
  const [loaded, setLoaded] = useState<LoadedMap & { content: string }>({ content: '' });
  useEffect(() => {
    if (!id || data || loaded.content === content) return;
    let active = true;
    const timer = setTimeout(() => {
      fetchAndParseMap(id).then((data) => { if (active) setLoaded({ content, data }); }).catch(() => { if (active) setLoaded({ content, failed: true }); });
    }, REST_MS);
    return () => { active = false; clearTimeout(timer); };
  }, [content, data]);
  if (data) return { data };
  // Never the map that was here before, not even for one drawing
  return loaded.content === content ? loaded : {};
}

const terrainOf = (map: PmsMapData): WorldFrame => map.polyBounds.width > 0 && map.polyBounds.height > 0 ? map.polyBounds : map.fullBounds;
const noPicture = (failed: boolean) =>
  <div className="grid h-full min-h-40 place-items-center bg-zinc-950 text-zinc-400" role="status">{failed ? t('No preview') : t('Loading…')}</div>;

interface PaneHeadProps {
  member: ComparedMap; members: NearCopyMember[]; side: PairSide; selectable: boolean; onPick: (id: string) => void;
  /** Set when the maps of the pair play differently and this side holds the suggested one: what differs */
  caution?: string[];
  /** How many scenery files have a newer picture on this side, and how many on the other one */
  newer: number; older: number;
  /** What the AI thinks of the map */
  estimate?: QualityHint;
}

/** Which map is on this side: its name or the choice of it, the suggestion and its size */
function PaneHead({ member, members, side, selectable, onPick, caution, newer, older, estimate, grow = false }: PaneHeadProps & { grow?: boolean }) {
  const why = member.suggested && suggestionReason(members);
  return <div className={'min-w-0 space-y-1.5' + (grow ? ' flex-1' : '')}>
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      <span className="text-[11px] uppercase tracking-wide text-zinc-500">{t(side === 'left' ? 'On the left' : 'On the right')}</span>
      {selectable ? <select className="min-w-40 max-w-full flex-1 rounded-md border border-zinc-700 bg-zinc-950 px-2 py-1 font-semibold text-white"
        aria-label={t(side === 'left' ? 'Map on the left' : 'Map on the right')} value={member.id} onChange={(e) => onPick(e.target.value)}>
        {members.map((m) => <option key={m.id} value={m.id}>{m.name}{m.suggested ? ' · ' + t('suggested') : ''}</option>)}
      </select> : <strong className="min-w-0 truncate text-base text-white" title={member.file}>{member.name}</strong>}
      {member.suggested && <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[11px] text-emerald-300">
        {why ? t('Suggested to keep: {why}', { why: t(why) }) : t('Suggested to keep')}</span>}
      <SceneryAge newer={newer} older={older}/>
      {caution && <PlayCaution labels={caution}/>}
    </div>
    <div className="flex min-w-0 items-end gap-3 text-[11px]">
      {/* The place of the number is there before the number */}
      {!member.data && <div className="shrink-0">
        <div className="min-h-4"><QualityBadge hint={estimate} rated={!!member.record?.rating}/></div>
        <div className="flex items-center gap-2"><RecordShown record={member.record} size={15} always/></div>
      </div>}
      <p className="min-w-0 truncate text-zinc-400" title={member.file}>
        {member.data ? t('not saved yet') : <>{size(member.size)} · {date(member.mtimeMs)}</>} · {t('{n} polygons', { n: member.polygons.toLocaleString(locale) })} · {t('{n} sceneries placed', { n: member.props.toLocaleString(locale) })}
      </p>
    </div>
  </div>;
}

/** While the two maps have changed places: how far each picture moves, and whether it is turned over to lie as the other one does */
interface Swap { x: number; y: number; turned: boolean; by: 'key' | 'pointer' }

function Pane({ map, frame, camera, onCamera, onStage, layers, changes, picture, swap, ...head }: PaneHeadProps & {
  map: LoadedMap; frame?: WorldFrame; changes?: ChangeMarks; picture: Ref<HTMLDivElement>; swap?: Swap;
  camera: StageCamera; onCamera: (change: CameraChange) => void; onStage: StageReport; layers: OverlayLayers;
}) {
  // On a wide screen the heading and the picture are cells of the grid around both panes
  return <div className="flex min-h-0 min-w-0 flex-col gap-1.5 lg:contents">
    <PaneHead {...head}/>
    <div ref={picture} className="relative min-h-40 flex-1 overflow-hidden rounded-lg border border-zinc-800" style={swap && { transform: `translate(${swap.x}px, ${swap.y}px)` }}>
      <div className="h-full" style={swap?.turned ? { transform: 'scaleX(-1)' } : undefined}>
        {map.data && frame ? <MapStage key={contentOf(head.member)} map={map.data} frame={frame}
          camera={camera} onCamera={onCamera} onStage={onStage} overlays={layers} changes={changes}/> : noPicture(!!map.failed)}
      </div>
      {swap && <span className="pointer-events-none absolute left-2 top-2 max-w-[60%] truncate rounded bg-zinc-950/85 px-1.5 py-0.5 text-[11px] text-zinc-100">{head.member.name}</span>}
    </div>
  </div>;
}

/**
 * Both maps in one picture: the left map up to the dividing line, the right map from it on. The right map is
 * laid exactly over the left one (a moved copy is moved back, a copy in another size is drawn as large, a
 * mirrored copy is turned over), so dragging the line across a place shows what changes there. The left map
 * takes the mouse; the right one only follows.
 */
function SplitStage({ left, right, under, over, frames, mirrored, swapped, cameras, onCamera, onLeftStage, onRightStage, layers, marks }: {
  left: NearCopyMember; right: NearCopyMember;
  /** The right map stands on the left of the line and the left one on its right */
  swapped: boolean;
  under: LoadedMap; over: LoadedMap; frames: { left?: WorldFrame; right?: WorldFrame };
  mirrored: boolean; cameras: PairView; onCamera: (change: CameraChange) => void; onLeftStage: StageReport; onRightStage: StageReport; layers: OverlayLayers;
  marks?: { left: ChangeMarks; right: ChangeMarks };
}) {
  // Where the right map begins, in percent of the width
  const [split, setSplit] = useState(50);
  const box = useRef<HTMLDivElement>(null);
  const drag = (e: ReactPointerEvent<HTMLDivElement>) => {
    const rect = box.current?.getBoundingClientRect();
    if (rect?.width && e.currentTarget.hasPointerCapture(e.pointerId)) setSplit(Math.min(100, Math.max(0, (e.clientX - rect.left) / rect.width * 100)));
  };
  // One legend for the picture: the types of either map, without counts that would add both maps up
  const terrain = useMemo(() => [...(under.data?.polygons ?? []), ...(over.data?.polygons ?? [])], [under.data, over.data]);
  const tag = 'pointer-events-none absolute max-w-[40%] truncate rounded bg-zinc-950/85 px-1.5 py-0.5 text-[11px] text-zinc-100';
  return <div ref={box} className="relative min-h-40 flex-1 overflow-hidden rounded-lg border border-zinc-800">
    <div className="absolute inset-0">
      {under.data && over.data && frames.left ? <MapStage key={contentOf(left)} map={under.data} frame={frames.left} controls={false}
        overlays={layers} changes={marks?.left} camera={cameras.left} onCamera={onCamera} onStage={onLeftStage}/> : noPicture(!!under.failed || !!over.failed)}
    </div>
    {under.data && over.data && frames.right && <>
      <div className="pointer-events-none absolute inset-0" style={{ clipPath: swapped ? `inset(0 ${100 - split}% 0 0)` : `inset(0 0 0 ${split}%)` }}>
        <div className="h-full" style={mirrored ? { transform: 'scaleX(-1)' } : undefined}>
          <MapStage key={contentOf(right)} map={over.data} frame={frames.right} controls={false}
            overlays={layers} changes={marks?.right} flipped={mirrored} camera={cameras.right} onCamera={onCamera} onStage={onRightStage}/>
        </div>
      </div>
      {layers.showPolyTypes && <TerrainLegend polygons={terrain} counts={false}/>}
      <StageControls camera={cameras.left} onCamera={onCamera}/>
      <span className={tag + ' left-2 top-2'}>{swapped ? right.name : <>{t('On the left')} · {left.name}</>}</span>
      <span className={tag + ' right-2 top-11'}>{swapped ? left.name : <>{t('On the right')} · {right.name}</>}</span>
      <div className="absolute inset-y-0 z-10 w-0" style={{ left: split + '%' }}>
        <div className="pointer-events-none absolute inset-y-0 -left-px w-0.5 bg-white/85 shadow-[0_0_6px_rgba(0,0,0,0.8)]"/>
        {/* Not a focusable slider: in this window the arrow keys keep and delete maps */}
        <div role="separator" aria-orientation="vertical" aria-valuenow={Math.round(split)} aria-valuemin={0} aria-valuemax={100}
          aria-label={t('Dividing line between the two maps')}
          title={t('Drag the line to show more of one map. A double click puts it back in the middle.')}
          className="absolute inset-y-0 -left-2 w-4 cursor-ew-resize touch-none"
          onPointerDown={(e) => { if (e.button !== 0) return; e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); drag(e); }}
          onPointerMove={drag} onDoubleClick={() => setSplit(50)}>
          <span className="absolute left-1/2 top-1/2 flex h-10 w-5 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded bg-zinc-100 text-xs font-bold text-zinc-900 shadow-lg">⇔</span>
        </div>
      </div>
    </>}
  </div>;
}

/** Parameters that are words of the application and not of the map: the label of a line and the names of polygon types */
const WORDS = ['label', 'from', 'to'];
const differenceText = (d: MapDifference) =>
  t(d.message, d.params && Object.fromEntries(Object.entries(d.params).map(([name, value]) => [name, WORDS.includes(name) ? t(String(value)) : value])));

/**
 * What differs between the two maps. The server compares the left map with the right one, so in every line
 * with an arrow the left map comes first; the caption over the list says so in the words of the labels above the two maps.
 */
export function PairDifferences({ comparison }: { comparison: PairComparison }) {
  if (comparison.differences.length === 0) return <span className="text-emerald-300">{comparison.identicalBytes
    ? t('No differences in the map data.') : t('No differences in the compared map data; the files differ in other bytes.')}</span>;
  // As many columns as fit, so a longer list is seen at once
  return <div className="max-h-25 overflow-auto"><ul className="columns-2xs space-y-0.5">{comparison.differences.map((d, i) =>
    <li key={i} className={'break-inside-avoid ' + (d.message === '{file}' ? 'pl-3 font-mono text-[11px] text-zinc-400' : changesPlay(d) ? 'text-amber-200' : '')}>
      {differenceText(d)}</li>)}</ul></div>;
}

/** The left and the right map once `id` was chosen for one side. Chosen for the side opposite its own, the two change places. */
export const chooseMap = (left: string, right: string, side: PairSide, id: string): [string, string] =>
  side === 'left' ? [id, id === right ? left : right] : [id === left ? right : left, id];

interface PairResult {
  comparison?: PairComparison;
  problem?: string;
  /** The comparison of the pair on screen has come back or has failed: a keep acts only on a pair the owner has had in front of him */
  settled: boolean;
}

/** What the server says of these two maps. It compares the left one with the right one, in this order. */
export function usePairComparison(left?: NearCopyMember, right?: NearCopyMember): PairResult {
  const [result, setResult] = useState<{ pair: string; comparison?: PairComparison; problem?: string }>({ pair: '' });
  const pair = left && right ? contentOf(left) + '|' + contentOf(right) : '';
  useEffect(() => {
    if (!left || !right) return;
    const controller = new AbortController(), { signal } = controller;
    const timer = setTimeout(() => {
      jobRequest<PairComparison>(`/api/library/near-copies/compare?a=${encodeURIComponent(left.id)}&b=${encodeURIComponent(right.id)}`, { signal })
        .then((comparison) => { if (!signal.aborted) setResult({ pair, comparison }); })
        .catch((e) => { if (!signal.aborted) setResult({ pair, problem: e instanceof Error ? e.message : String(e) }); });
    }, REST_MS);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [pair]);
  // Never the comparison of the pair that was here before
  return pair && result.pair === pair ? { ...result, settled: true } : { settled: false };
}

/**
 * The window in which two maps are compared, each rendered like the library preview: side by side, or in one picture
 * with a dividing line to drag. Side by side, zooming or dragging one map moves the other the same way, so both always
 * show the same place, until the owner unlinks them. What can be done with the pair is up to the caller.
 */
export function CompareWindow({ label, left, right, members, fixed, marked = false, onPick, result: { comparison, problem, settled }, place, actions, hint, onKey, onSeen, onClose }: {
  label: string; left: ComparedMap; right: ComparedMap;
  /** The maps to choose from for each side, or only for the other one when the map of a side is `fixed` */
  members: NearCopyMember[]; fixed?: PairSide; onPick: (side: PairSide, id: string) => void;
  /** The changes are marked from the start: without that the two pictures look the same */
  marked?: boolean;
  result: PairResult;
  /** Where the pair stands among the others and the way to them, at the start of the top row */
  place: ReactNode;
  /** Buttons beside the differences */
  actions?: ReactNode; hint: ReactNode;
  /** Says whether the window has a use for this key */
  onKey: (key: string, repeat: boolean) => boolean;
  /** Called once both maps are there or cannot be read */
  onSeen?: (left: ComparedMap, right: ComparedMap) => void;
  onClose: () => void;
}) {
  const backdrop = useModalDismiss(true, onClose);
  // The keys belong to the window and not to its first button, which Space would press
  useEffect(() => backdrop.ref.current?.focus({ preventScroll: true }), []);
  const byPointer = useRef(false);
  const [linked, setLinked] = useState(true);
  const [mode, setMode] = useState<CompareMode>(storedMode);
  const [layers, setLayers] = useState<OverlayLayers>(storedLayers);
  const [shown, setShown] = useState<ChangeChoice>(() => ({ ...storedChangeChoice(), ...(marked && { on: true }) }));
  // The cameras as they were last set, each with the stage it was set on. The two views have stages of other shapes, and
  // a stage changes with the window: `cameras` finds the same place on the stages that are there now.
  const [view, setView] = useState(NEW_PAIR_VIEW);
  const [stages, setStages] = useState<PairStages>({});
  const leftStage = useCallback<StageReport>((stage) => setStages((now) => ({ ...now, left: stage })), []);
  const rightStage = useCallback<StageReport>((stage) => setStages((now) => ({ ...now, right: stage })), []);
  const mirrored = !!comparison?.mirrored;
  const leftMap = useMap(left), rightMap = useMap(right);
  const loaded = (map: LoadedMap) => !!map.data || !!map.failed, seen = loaded(leftMap) && loaded(rightMap);
  useEffect(() => { if (seen) onSeen?.(left, right); }, [seen, contentOf(left), contentOf(right)]);
  const estimates = useEstimates([left, right].filter((map) => !map.data).map((map) => map.id), JSON.stringify([left.record, right.record, left.key, right.key]));
  const maps = useMemo(() => leftMap.data && rightMap.data && { left: leftMap.data, right: rightMap.data,
    move: mapMove(leftMap.data.polygons, rightMap.data.polygons, mirrored) }, [leftMap.data, rightMap.data, mirrored]);
  // Both views put the same place of the two maps at the same place of their stages
  const frames = useMemo((): { left?: WorldFrame; right?: WorldFrame } => {
    if (maps) return pairFrames(terrainOf(maps.left), terrainOf(maps.right), maps.move, mirrored);
    // A map stands in its own bounds while its partner loads, and when that one cannot be read
    return { left: leftMap.data && terrainOf(leftMap.data), right: rightMap.data && terrainOf(rightMap.data) };
  }, [maps, leftMap.data, rightMap.data, mirrored]);
  // Not before the comparison has come back: it says whether the right map is mirrored
  const pictures = comparison?.otherPictures;
  const changes = useMemo(() => settled && maps ? seenChanges(maps.left, maps.right, maps.move, mirrored, pictures) : undefined, [settled, maps, mirrored, pictures]);
  const marks = useMemo(() => shown.on && changes ? changeMarks(changes, shown) : undefined, [changes, shown]);
  // Also while nothing is marked: the kinds of changes that are switched off are left out
  const areas = useMemo(() => {
    const all = changes && changeMarks(changes, { ...shown, on: true });
    return all && maps && frames.left && frames.right ? changeAreas(maps, all, { left: frames.left, right: frames.right }, mirrored) : [];
  }, [changes, shown, maps, frames, mirrored]);
  const [stop, setStop] = useState({ areas, at: -1 });
  const stopAt = stop.areas === areas ? stop.at : -1;
  // One picture holds both maps, so there they always move as one
  const together = linked || mode === 'split';
  const leftContent = contentOf(left), rightContent = contentOf(right);
  const cameras = useMemo(() => pairCameras(view, leftContent, rightContent, together, mirrored, stages),
    [view, leftContent, rightContent, together, mirrored, stages]);
  const move = useCallback((side: PairSide, change: CameraChange) => setView((old) => {
    const now = pairCameras(old, leftContent, rightContent, together, mirrored, stages);
    return movePairView(now, side, change(now[side]), together, mirrored, stages);
  }), [leftContent, rightContent, together, mirrored, stages]);
  const moveLeft = useCallback((change: CameraChange) => move('left', change), [move]);
  const moveRight = useCallback((change: CameraChange) => move('right', change), [move]);
  /** Both maps go to the next place that differs, after the last one to the first again */
  function toChange(by: 1 | -1) {
    const { left: stage } = stages;
    if (!stage || !areas.length) return;
    const at = stopAt < 0 ? (by > 0 ? 0 : areas.length - 1) : (stopAt + by + areas.length) % areas.length;
    setStop({ areas, at });
    setView((old) => movePairView(pairCameras(old, leftContent, rightContent, together, mirrored, stages), 'left', cameraAt(stage, areas[at]), true, mirrored, stages));
  }

  // Held, a key or the button puts each map in the place of the other one: what differs blinks
  const leftPicture = useRef<HTMLDivElement>(null), rightPicture = useRef<HTMLDivElement>(null);
  const [swap, setSwap] = useState<Swap>();
  function swapMaps(by: Swap['by']) {
    // Moved pictures cannot be measured: the first hold counts until it ends
    if (swap) return;
    const [a, b] = [leftPicture, rightPicture].map(({ current }) => current?.getBoundingClientRect());
    setSwap({ x: a && b ? b.left - a.left : 0, y: a && b ? b.top - a.top : 0, turned: mirrored, by });
  }
  useEffect(() => {
    if (!swap) return;
    const end = () => setSwap(undefined), ends = swap.by === 'key' ? ['keyup', 'blur'] : ['pointerup', 'pointercancel', 'blur'];
    for (const name of ends) window.addEventListener(name, end);
    return () => { for (const name of ends) window.removeEventListener(name, end); };
  }, [swap]);

  // Two maps that have little in common play differently as a matter of course
  const caution = settled && comparison?.alike !== false && playsDifferently(left, right, comparison);
  const cautionAt = !caution ? undefined : left.suggested ? 'left' : right.suggested ? 'right' : 'top';
  const differs = playLabels(comparison);
  const newerOn = (side: PairSide) => pictures?.filter((p) => p.newer === side).length ?? 0;
  const headOf = (side: PairSide): PaneHeadProps => ({
    member: side === 'left' ? left : right, members, side, selectable: side !== fixed && members.length > (fixed ? 1 : 2), caution: cautionAt === side ? differs : undefined,
    onPick: (id) => {
      onPick(side, id);
      // Chosen with the mouse, the list gives the keys back to the window
      if (byPointer.current) backdrop.ref.current?.focus({ preventScroll: true });
    }, newer: newerOn(side), older: newerOn(side === 'left' ? 'right' : 'left'), estimate: estimates[(side === 'left' ? left : right).id],
  });
  const leftHead = headOf('left'), rightHead = headOf('right');

  function toggleLinked() {
    // Both maps stay where they are now. Linked again, the right map goes to the place the left one shows.
    setView(cameras);
    setLinked(!linked);
  }
  function chooseMode(next: CompareMode) {
    // The cameras stay as they were set, so coming back without a move brings back exactly what was there
    setMode(next);
    try { window.localStorage.setItem(MODE_KEY, next); } catch { /* The choice then lasts until the window closes. */ }
  }
  const modeButton = (on: boolean) => 'inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 ' +
    (on ? 'bg-cyan-500/15 text-cyan-100' : 'text-zinc-300 hover:bg-zinc-700');
  function showLayers(next: OverlayLayers) {
    setLayers(next);
    try { window.localStorage.setItem(LAYERS_KEY, JSON.stringify(next)); } catch { /* The choice then lasts until the window closes. */ }
  }
  const toggleLayer = (layer: keyof OverlayLayers) => showLayers({ ...layers, [layer]: !layers[layer] });

  return <div {...backdrop} className="fixed inset-0 z-[60] flex items-center justify-center bg-black/85 p-2 sm:p-4"
    aria-label={label}
    onPointerDownCapture={() => { byPointer.current = true; }} onKeyDownCapture={() => { byPointer.current = false; }}
    onClick={(e) => {
      backdrop.onClick(e);
      // After a click with the mouse the keys go on working, and Space does not press that button once more
      if (e.detail > 0 && e.target instanceof Element && e.currentTarget.contains(e.target) && e.target.closest('button')) e.currentTarget.focus({ preventScroll: true });
    }}
    onKeyDown={(e) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.target instanceof Element && e.target.closest('select,input,textarea')) return;
      // Whoever goes through the buttons with Tab presses them with Space; the arrows go on deciding
      if (e.key === ' ' && e.target instanceof Element && e.target.closest('button')) return;
      const key = e.key.toLowerCase();
      if (key === 'v') { if (!e.repeat) swapMaps('key'); }
      else if (key === 'c') toChange(e.shiftKey ? -1 : 1);
      else if (!onKey(e.key, e.repeat)) return;
      e.preventDefault();
    }}>
    <div className="flex h-[min(95dvh,1100px)] w-full max-w-[1800px] flex-col gap-2 rounded-xl border border-zinc-700 bg-zinc-900 p-3 text-xs text-zinc-200 shadow-2xl">
      <div className="flex flex-wrap items-start gap-2 lg:flex-nowrap">
        <div className="flex min-w-0 grow basis-full flex-wrap items-center gap-2 lg:basis-0">
          {place}
          {comparison && <span className="font-semibold text-cyan-200">
            {t('Similarity {score} · terrain {terrain} · scenery {scenery}', { score: percent(comparison.score), terrain: percent(comparison.terrain), scenery: percent(comparison.scenery) })}
            {comparison.mirrored && ' · ' + t('mirrored')}{comparison.identicalBytes && ' · ' + t('identical files')}
          </span>}
          {comparison?.alike === false && <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-semibold text-amber-200"
            title={t('These two maps look different and share few polygons, so they are hardly versions of one map.')}>{t('Little in common')}</span>}
          {cautionAt === 'top' && <PlayCaution labels={differs}/>}
        </div>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-2 lg:shrink-0">
          <div className="inline-flex overflow-hidden rounded-md border border-zinc-700" role="group" aria-label={t('How to compare')}>
            <button type="button" aria-pressed={mode === 'side'} className={modeButton(mode === 'side')} onClick={() => chooseMode('side')}
              title={t('Two pictures next to each other.')}><Columns2 size={15}/>{t('Side by side')}</button>
            <button type="button" aria-pressed={mode === 'split'} className={modeButton(mode === 'split')} onClick={() => chooseMode('split')}
              title={t('One picture with a line down the middle: the left map on its left, the right map on its right. Drag the line.')}>
              <SquareSplitHorizontal size={15}/>{t('Slider')}</button>
          </div>
          <button type="button" className={button + ' touch-none select-none'} aria-pressed={!!swap} aria-keyshortcuts="V"
            title={t('Hold it, or the key V: each map stands in the place of the other one, so what differs blinks.')}
            onPointerDown={(e) => { if (e.button === 0) swapMaps('pointer'); }}
            onKeyDown={(e) => { if (!e.repeat && (e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); swapMaps('key'); } }}><ArrowLeftRight size={15}/>{t('Swap for a moment')} (V)</button>
          <button type="button" className={button} aria-label={t('Close')} onClick={onClose}><X size={16}/>Esc</button>
        </div>
      </div>
      {/* The same buttons, icons and drawing as the main preview */}
      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-zinc-400" role="group" aria-label={t('Show on the maps')}>
        <span>{t('Show on the maps')}:</span>
        <OverlayLayerChips short layers={layers} onToggle={toggleLayer}/>
        <SceneryMotionChip/>
        <AllObjectsButton onClick={() => showLayers(toggledObjects(layers))}/>
        <MenuButton button={<><MoreHorizontal size={14}/>{t('More')}</>} className={'inline-flex cursor-pointer items-center gap-1 rounded border px-2 py-1 text-xs hover:bg-zinc-700 ' +
          (layers.showWireframe || layers.showGrid || !linked ? 'border-cyan-500/40 text-cyan-200' : 'border-zinc-800 text-zinc-300')}>
          <MenuItem checked={layers.showWireframe} onSelect={() => toggleLayer('showWireframe')}>{t('Wireframe')}</MenuItem>
          <MenuItem checked={layers.showGrid} onSelect={() => toggleLayer('showGrid')}>{t('Sectors')}</MenuItem>
          {mode === 'side' && <MenuItem checked={!linked} onSelect={toggleLinked}
            title={t('Otherwise zooming or dragging one map moves the other one the same way.')}>{t('Move each map by itself')}</MenuItem>}
        </MenuButton>
      </div>
      {mode === 'split' ? <div className="flex min-h-0 flex-1 flex-col gap-1.5">
        <div className="flex flex-col gap-x-3 gap-y-1.5 lg:flex-row">
          <PaneHead grow {...leftHead}/>
          <PaneHead grow {...rightHead}/>
        </div>
        <SplitStage left={left} right={right} under={leftMap} over={rightMap} frames={frames} mirrored={mirrored} swapped={!!swap} cameras={cameras} onCamera={moveLeft}
          onLeftStage={leftStage} onRightStage={rightStage} layers={layers} marks={marks}/>
      </div> : <div className="grid min-h-0 flex-1 grid-rows-2 gap-3 lg:grid-flow-col lg:grid-cols-2 lg:grid-rows-[auto_minmax(0,1fr)] lg:gap-y-1.5">
        {/* Both headings share a row, so a longer one moves neither picture: they stand level, in one size, as high as the slider's */}
        <Pane {...leftHead} map={leftMap} frame={frames.left} camera={cameras.left} onCamera={moveLeft} onStage={leftStage} layers={layers} changes={marks?.left} picture={leftPicture} swap={swap}/>
        <Pane {...rightHead} map={rightMap} frame={frames.right} camera={cameras.right} onCamera={moveRight} onStage={rightStage} layers={layers} changes={marks?.right} picture={rightPicture} swap={swap && { ...swap, x: -swap.x, y: -swap.y }}/>
      </div>}
      <div className={'grid gap-2 ' + (actions ? 'lg:grid-cols-[minmax(20rem,1fr)_auto]' : '')}>
        <div className="rounded-md bg-zinc-950/60 px-2 py-1.5 text-zinc-300" aria-label={t('Differences')}>
          {/* The same row for every pair: its buttons stay where they are */}
          <div className="mb-0.5 flex flex-wrap items-start gap-x-4 gap-y-1">
            <p className="text-[11px] uppercase leading-[26px] tracking-wide text-zinc-400">{t('On the left') + ' → ' + t('On the right')}</p>
            <div role="group" aria-label={t('Places that differ')} className="flex items-center gap-1 text-[11px]">
              <button type="button" className={button + ' px-1 py-1'} disabled={!areas.length} aria-label={t('Previous change')} title={t('Previous change') + ' (Shift+C)'} aria-keyshortcuts="Shift+C" onClick={() => toChange(-1)}><ChevronLeft size={14}/></button>
              <span role="status" className="min-w-20 text-center tabular-nums">{!changes ? '…' : stopAt < 0 ? tp(areas.length, '{n} change', '{n} changes', { n: areas.length.toLocaleString(locale) })
                : t('{i} of {n}', { i: (stopAt + 1).toLocaleString(locale), n: areas.length.toLocaleString(locale) })}</span>
              <button type="button" className={button + ' px-1 py-1'} disabled={!areas.length} aria-label={t('Next change')} title={t('Both maps go to the next place that differs.') + ' (C)'} aria-keyshortcuts="C" onClick={() => toChange(1)}><ChevronRight size={14}/></button>
            </div>
            <ShowChanges choice={shown} seen={changes} onChoice={(next) => { setShown(next); storeChangeChoice(next); }}/>
          </div>
          {comparison ? <PairDifferences comparison={comparison}/> : <span className="text-zinc-500">{problem || t('Comparing…')}</span>}
        </div>
        {actions}
      </div>
      <p className="text-[11px] text-zinc-500">{hint} {t('Hold V: the two maps change places. C goes to the next change, Shift+C to the previous one.')}</p>
    </div>
  </div>;
}

/** What a decision in the window has done: the groups as they are now, and the map the comparison goes on with */
export interface Decided { groups: NearCopyGroup[]; stays: string }

/** The names a kept map can get. Without a choice of his each side has the one chosen in advance. `only`: the one side that
 * can get another name. */
export function useKeptName(left: NearCopyMember, right: NearCopyMember, only?: PairSide) {
  const pair = contentOf(left) + '|' + contentOf(right);
  const [picked, setPicked] = useState<{ pair: string; name?: string }>({ pair });
  const name = picked.pair === pair ? picked.name : undefined;
  const advance = { left: nameInAdvance(left.name, [right.name], left.firstName), right: nameInAdvance(right.name, [left.name], right.firstName) };
  const one = only ? advance[only] : advance.left === advance.right ? advance.left : undefined;
  const names = [one, left.name, right.name, left.firstName, right.firstName].filter((name, i, all) => i === 0 || (name && all.findIndex((other) => other?.toLowerCase() === name.toLowerCase()) === i));
  const chosen = name ?? one;
  return {
    names, chosen, own: advance.left === left.name && advance.right === right.name, of: (side: PairSide) => chosen ?? advance[side], pick: (next?: string) => setPicked({ pair, name: next }),
    next: () => setPicked({ pair, name: names[(names.indexOf(chosen) + 1) % names.length] }),
  };
}

/** The line with the choice of the name, between the differences and the buttons. `longest`: the most characters it can have now */
export function KeptName({ names, longest }: { names: ReturnType<typeof useKeptName>; longest: number }) {
  return <div className="flex basis-full flex-wrap items-center justify-end gap-x-2 gap-y-1">
    <div role="radiogroup" aria-label={t('The map that stays is called:')} aria-keyshortcuts="N" className="flex flex-wrap items-center gap-1">
      <span className="text-zinc-400">{t('The map that stays is called:')}</span>
      {names.names.map((name) => <button key={name ?? ''} type="button" role="radio" aria-checked={names.chosen === name} onClick={() => names.pick(name)}
        className={'rounded border px-2 py-0.5 ' + (names.chosen === name ? 'border-cyan-500/50 bg-cyan-500/15 text-cyan-100' : 'border-zinc-700 text-zinc-300 hover:bg-zinc-700')}>
        {name ?? (names.own ? t('as it is called now') : t('as the buttons say'))}</button>)}
      <kbd className="rounded border border-zinc-700 px-1 text-[10px] text-zinc-400">N</kbd>
    </div>
    {longest > LONGEST_SERVER_NAME && <span className="text-amber-200">{t('{n} characters: servers take at most {most}.', { n: longest, most: LONGEST_SERVER_NAME })}</span>}
  </div>;
}

/**
 * The maps of the near-copy groups, compared in pairs. The owner keeps one and the other moves to the backup folder
 * (Map management must be on), or he keeps both and is not asked about them again.
 */
export function NearCopyCompare({ groups, all = false, start, canDelete, notice, undone = 0, onDelete, onBoth, onUndo, onClose }: {
  groups: NearCopyGroup[];
  /** Pairs he keeps both of are shown as well */
  all?: boolean;
  start: number; canDelete: boolean;
  /** What the last decision did besides moving a file */
  notice?: string;
  /** Counts the steps that were undone: the window then goes back to the pair of the last one */
  undone?: number;
  /** Moves a map to the backup folder; the one that stays gets the name and becomes the suggestion of its group */
  onDelete: (member: NearCopyMember, kept: NearCopyMember, name: string) => Promise<Decided | undefined>;
  onBoth: (left: NearCopyMember, right: NearCopyMember, both: boolean) => Promise<Decided | undefined>;
  /** Takes the last step back; not given while there is none */
  onUndo?: () => void;
  /** `at`: the group that was on screen */
  onClose: (at: number) => void;
}) {
  const [{ index, shown }, setPlace] = useState<{ index: number; shown?: ShownPair }>(() => ({ index: start, shown: firstPair(groups[start], all) }));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [atEnd, setAtEnd] = useState(false);
  const [seen, setSeen] = useState('');
  /** The pairs he decided about here, the last one at the end */
  const decided = useRef<Array<{ index: number; shown: ShownPair }>>([]);
  useEffect(() => {
    const last = decided.current.pop();
    if (!last) return;
    setPlace(last);
    setAtEnd(false);
  }, [undone]);

  // While a filter is on, groups still come to the list: the pair stays on the screen wherever its group stands by now
  const own = shown ? groups.findIndex((g) => isPairOf(g, shown)) : -1;
  const at = own < 0 ? Math.min(index, groups.length - 1) : own, group = groups[at], pair = shown && own >= 0 ? shown : firstPair(group, all);
  const [left, right] = [pair.left, pair.right].map((id) => group.members.find((m) => m.id === id)!);
  const result = usePairComparison(left, right), content = contentOf(left) + '|' + contentOf(right);
  const ready = !busy && result.settled && seen === content;
  const names = useKeptName(left, right), both = keepsBoth(group, left.id, right.id);

  function go(next: { index: number; shown?: ShownPair }) {
    setAtEnd(next.index >= groups.length);
    if (next.index < 0 || next.index >= groups.length) return;
    setPlace({ index: next.index, shown: next.shown ?? firstPair(groups[next.index], all) });
    setProblem('');
  }
  async function decide(work: () => Promise<Decided | undefined>, held: PairSide, stay = false) {
    setBusy(true);
    setProblem('');
    try {
      const done = await work();
      if (!done) return;
      if (!stay) decided.current.push({ index: at, shown: pair });
      const next = stay ? { index: at, shown: pair } : afterDecision(done.groups, at, group, pair, done.stays, held, all);
      setPlace(next);
      setAtEnd(next.index >= done.groups.length);
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  function act(action: CompareAction) {
    if (busy) return;
    if (action === 'undo') onUndo?.();
    else if (action === 'previous' || action === 'next') {
      const by = action === 'next' ? 1 : -1, next = stepPair(group, pair, by, all);
      go(next ? { index: at, shown: next } : { index: at + by, shown: by < 0 && at > 0 ? lastPair(groups[at - 1], all) : undefined });
    } else if (!ready) return;
    else if (action === 'both') void decide(() => onBoth(left, right, !both), pair.held, both);
    else if (!canDelete) return;
    else if (action === 'name') names.next();
    else void decide(() => action === 'left' ? onDelete(right, left, names.of('left')) : onDelete(left, right, names.of('right')), action);
  }
  const keepLabel = (side: PairSide) => {
    const own = side === 'left' ? left.name : right.name, name = names.of(side);
    return side === 'left' ? name === own ? t('Keep left, delete right') : t('Keep left as {name}, delete right', { name })
      : name === own ? t('Keep right, delete left') : t('Keep right as {name}, delete left', { name });
  };
  const longest = canDelete ? Math.max(names.of('left').length, names.of('right').length) : 0;
  const keep = button + ' border-emerald-500/40 text-emerald-200';

  return <CompareWindow label={t('Compare near copies')} left={left} right={right} members={group.members} result={result} onClose={() => onClose(at)}
    onSeen={(a, b) => setSeen(contentOf(a) + '|' + contentOf(b))}
    onPick={(side, id) => {
      const [toLeft, toRight] = chooseMap(left.id, right.id, side, id);
      setPlace({ index: at, shown: { left: toLeft, right: toRight, held: side === 'left' ? 'right' : 'left' } });
      setAtEnd(false);
    }}
    onKey={(key, repeat) => {
      const action = compareKeyAction(key, repeat, ready);
      if (action) act(action);
      return !!action || !!compareKeyAction(key, false, true);
    }}
    place={<>
      <button type="button" className={button} disabled={busy || at <= 0} aria-label={t('Previous group')} title={t('Previous group')} onClick={() => go({ index: at - 1 })}><ChevronLeft size={16}/></button>
      <span className="tabular-nums">{t('Group {i} of {n}', { i: (at + 1).toLocaleString(locale), n: groups.length.toLocaleString(locale) })}</span>
      <button type="button" className={button} disabled={busy || at + 1 >= groups.length} aria-label={t('Next group')} title={t('Next group')} onClick={() => go({ index: at + 1 })}><ChevronRight size={16}/></button>
      <span className="text-zinc-400">{tp(group.members.length, '{n} map in this group', '{n} maps in this group')}</span>
    </>}
    actions={<div className="flex flex-wrap content-start items-center justify-end gap-2 lg:max-w-3xl">
      {!canDelete && <span className="basis-full text-right text-amber-300">{t('Turn on Map management in Settings to delete maps here.')}</span>}
      {problem ? <span role="alert" className="basis-full text-right text-rose-300">{problem}</span>
        : atEnd && <span role="status" className="basis-full text-right text-cyan-200">{t('That was the last group.')}</span>}
      {canDelete && names.names.length > 1 && <KeptName names={names} longest={longest}/>}
      <button type="button" className={keep} disabled={!canDelete || !ready} aria-keyshortcuts="ArrowLeft" onClick={() => act('left')}><ArrowLeft size={15}/>{keepLabel('left')}</button>
      <button type="button" className={keep} disabled={!canDelete || !ready} aria-keyshortcuts="ArrowRight" onClick={() => act('right')}>{keepLabel('right')}<ArrowRight size={15}/></button>
      <button type="button" className={button} disabled={!ready} aria-pressed={all ? both : undefined} aria-keyshortcuts="B" onClick={() => act('both')}
        title={t('Both maps stay, and this pair does not come up again until one of the files changes.')}><Equal size={15}/>{both ? t('Ask about them again') : t('Keep both')} (B)</button>
      <button type="button" className={button} disabled={busy} aria-label={t('Previous pair')} title={t('Previous pair')} aria-keyshortcuts="ArrowUp" onClick={() => act('previous')}><ArrowUp size={15}/></button>
      <button type="button" className={button} disabled={busy} aria-keyshortcuts="ArrowDown" onClick={() => act('next')}><ArrowDown size={15}/>{t('Next pair')}</button>
      <button type="button" className={button} disabled={busy || !onUndo} aria-keyshortcuts="Backspace" onClick={() => act('undo')}
        title={t('Takes the last deletion or “Keep both” back.')}>{busy ? <Loader2 size={15} className="animate-spin"/> : <Undo2 size={15}/>}{t('Undo')}</button>
    </div>}
    hint={<>{notice && <span role="status" className="text-emerald-300">{notice} · </span>}
      {t('← keeps the left map, → the right one, B keeps both. ↑ ↓ go through the pairs and decide nothing. Backspace takes the last step back. Deleted maps move to the backup folder.')}</>}/>;
}
