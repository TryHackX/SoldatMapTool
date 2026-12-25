import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { REDRAW_KEEPS, type MapAiDetail, type Redrawn, type RedrawRequest } from '@shared/mapgen/api';
import { buriedWaypoints, type RedrawReport } from '@shared/mapgen/redraw';
import { imagePoint, type HalvesMirror } from '@shared/mirrorAxis';
import { prepareMapForSave } from '@shared/pmsCompiler';
import type { PmsMapData } from '@shared/pmsParser';
import type { Point } from '@shared/polygonGeometry';
import { t, tp } from '../i18n';
import { postJob } from '../utils/jobRequest';
import { REDRAWN } from './choiceHistory';
import { emptySelection, onlySaved } from './EditorDocument';
import { MAP_AI_MAX_SEED, pmsBase64, tellPartTaken } from './mapAiClient';
import { boxFrame, lassoFrame, lookAtPart, mapForJoin, outlineOf, withJoined, type JoinedPart, type JoinJob, type PartFacts, type PartFrame } from './partJoin';
import { dragPlace, grabPlace, type PlaceDrag } from './placedPicture';
import type { EditorCore } from './useEditorCore';
import { useMapAiJob } from './useMapAiJob';
import { useMapMode } from './useMapMode';
import { startJob } from './workerJob';

export const AT_ONCE = 3;
export type PartKeep = (typeof REDRAW_KEEPS)[number];
/** How fine the outlines of the new ground are: few polygons that are easy to edit, or as in a new map */
export type PartDetail = Extract<MapAiDetail, 'hand' | 'normal'>;

/** The map a proposal was drawn for, and what was found out about the part of it */
interface Basis { map: PmsMapData; mirror: HalvesMirror | null; facts: PartFacts }
interface Made { map: PmsMapData; report: RedrawReport }
export interface PartProposal { basis: Basis; drawn: Redrawn; made: Partial<Record<PartDetail, Made | 'failed'>> }

export type PartDrag =
  /** A new outline, which starts where the button was pressed */
  | { kind: 'part-outline'; from: Point; line: Point[] | null; before: PartFrame | null }
  | (PlaceDrag<PartFrame> & { kind: 'part-frame' });
export const isPartDrag = (drag: { kind: string } | null): drag is PartDrag => drag?.kind === 'part-outline' || drag?.kind === 'part-frame';

export interface PartOverlay {
  outline: readonly Point[];
  /** The same on the other half, which gets the mirror image */
  image?: readonly Point[];
  /** Its corners can be dragged */
  frame?: PartFrame;
  /** A drawing is shown: the outline only hints where it is */
  faint: boolean;
  closed: boolean;
}

/** A line or a box shorter than this on the screen was a click. */
const CLICK_PX = 8;

/** Puts a drawing into the map, in a worker. */
function join({ map, mirror, facts }: Basis, drawn: Redrawn, detail: PartDetail, signal: AbortSignal): Promise<Made> {
  return new Promise((resolve, reject) => {
    const job: JoinJob = { map: mapForJoin(map), outline: facts.outline, drawn, detail, locks: facts.locks, room: facts.room, mirror };
    const worker = startJob<JoinedPart>(new Worker(new URL('./partJoin.worker.ts', import.meta.url), { type: 'module' }), job, (joined, done) => {
      done.terminate();
      resolve({ map: withJoined(map, joined), report: joined.report });
    }, () => reject(Error(t('this_drawing_could_not_be_put'))));
    signal.addEventListener('abort', () => { worker.terminate(); reject(signal.reason); }, { once: true });
  });
}

/** "Draw a part again": a part of the open map is outlined, the Map AI draws it anew, and its proposals are looked at in
 * their place. The map stays as it is until one is taken. */
export function usePartRedraw(core: EditorCore, focus: (b: { left: number; right: number; top: number; bottom: number }) => void) {
  const { docRef, snapshot, locks, layers } = core;
  // The answer comes a minute later, when layers and locks may be others
  const latest = useRef(core);
  latest.current = core;
  const [open, setOpen] = useState(false);
  const job = useMapAiJob(open);
  const { run, stop } = job;
  const { mode } = useMapMode(snapshot, job.status?.model, open);
  const [freehand, setFreehand] = useState(false);
  const [frame, setFrame] = useState<PartFrame | null>(null);
  /** The freehand line while it is drawn */
  const [line, setLine] = useState<Point[] | null>(null);
  const [keep, setKeep] = useState<PartKeep>(0);
  const [detail, setDetail] = useState<PartDetail>('hand');
  const [proposals, setProposals] = useState<PartProposal[]>([]);
  /** 0 is the map as it is, the others are the proposals */
  const [at, setAt] = useState(0);
  const [step, setStep] = useState(1);

  const map = snapshot?.map ?? null, mirror = snapshot?.mirror ?? null;
  const rested = useDeferredValue(frame);
  const facts = useMemo(() => (open && map && rested ? lookAtPart(map, rested, locks, layers, mirror) : null), [open, map, rested, locks, layers, mirror]);
  const framing = open && !job.running && !proposals.length;

  const again = useCallback(() => {
    stop();
    setProposals([]);
    setAt(0);
    setFrame(null);
    setLine(null);
  }, [stop]);
  /** Another map, or a proposal was taken: nothing stays. */
  const drop = useCallback(() => {
    again();
    setOpen(false);
  }, [again]);
  /** Closes the panel. What was drawn for this map is there again when it is opened. */
  const close = useCallback(() => {
    stop();
    setOpen(false);
    setLine(null);
  }, [stop]);
  const last = proposals.at(-1)?.basis.map;
  const begin = useCallback(() => {
    if (!onlySaved(last, docRef.current?.getSnapshot().map)) again();
    setOpen(true);
  }, [last, again]);

  const setMade = useCallback((drawn: Redrawn, detail: PartDetail, made: Made | 'failed') =>
    setProposals((list) => list.map((p) => (p.drawn === drawn ? { ...p, made: { ...p.made, [detail]: made } } : p))), []);

  const draw = useCallback(async () => {
    const doc = docRef.current, { locks, layers } = latest.current;
    if (!doc || !frame || !mode) return;
    const { map, mirror } = doc.getSnapshot(), facts = lookAtPart(map, frame, locks, layers, mirror);
    if (facts.problem) return;
    const basis: Basis = { map, mirror, facts }, first = proposals.length;
    await run(async (next, signal) => {
      const pms = pmsBase64(map), seed = Math.floor(Math.random() * (MAP_AI_MAX_SEED - AT_ONCE));
      for (let k = 0; k < AT_ONCE; k++) {
        setStep(k + 1);
        const drawn = await postJob<Redrawn>('/api/editor/map-ai/redraw', {
          requestId: next(), mode, seed: seed + k, keep, pmsBase64: pms, part: facts.outline.map(({ x, y }) => [x, y]), stay: facts.stay,
        } satisfies RedrawRequest, signal);
        const made = await join(basis, drawn, detail, signal);
        if (signal.aborted) return;
        setProposals((list) => [...list, { basis, drawn, made: { [detail]: made } }]);
        if (!k) setAt(first + 1);
      }
    });
  }, [frame, mode, keep, detail, proposals.length, run]);

  const proposal = open ? proposals[at - 1] : undefined, made = proposal?.made[detail];
  /** Undo, an edit or the switch for both halves came after the drawing. */
  const outdated = !!proposal && (!onlySaved(proposal.basis.map, map) || proposal.basis.mirror !== mirror);
  const wanted = proposal && !made && !outdated ? proposal : undefined;
  // The outlines were changed after the drawing: the same drawing is put into the map again.
  useEffect(() => {
    if (!wanted) return;
    const own = new AbortController();
    join(wanted.basis, wanted.drawn, detail, own.signal).then((result) => setMade(wanted.drawn, detail, result), () => { if (!own.signal.aborted) setMade(wanted.drawn, detail, 'failed'); });
    return () => own.abort();
  }, [wanted?.drawn, detail, setMade]);

  const result = made && made !== 'failed' && !outdated ? made : undefined, unfit = result?.report.unfit ?? 0;
  const shown = result && !unfit ? result.map : null;

  const take = useCallback(() => {
    if (!shown || !proposal) return;
    const { commitMutation, notify, openLayers, updateSelection, setSnapshot } = latest.current, before = proposal.basis.map;
    // What is new belongs to no group, also when one is open.
    const doc = docRef.current, { drawing, sourceMapId } = doc?.getSnapshot() ?? {};
    if (doc && doc.getSnapshot().openGroup !== null) setSnapshot(doc.setOpenGroup(null, emptySelection()));
    if (!commitMutation(REDRAWN, shown, emptySelection(), undefined, { alone: true })) return;
    const { facts: { outline }, mirror } = proposal.basis, drawn = !!proposal.drawn.drawing;
    if (drawn || drawing || sourceMapId) tellPartTaken(drawn ? prepareMapForSave(shown, { geometryDirty: true }) : shown,
      { outlines: [outline, ...(mirror ? [outline.map((p) => imagePoint(mirror, p))] : [])], drawing, sourceMapId, drawn });
    const buried = buriedWaypoints(before, shown);
    if (buried.length) {
      notify('info', tp(buried.length, 'the_part_is_on_the_map_bot_points_stand'), { label: t('show'), run: () => {
        const now = latest.current.docRef.current?.getSnapshot().map, points = buried.flatMap((i) => (now?.waypoints === shown.waypoints ? now.waypoints[i] ?? [] : []));
        if (!points.length) return;
        if (openLayers(['waypoints'])) updateSelection({ ...emptySelection(), waypoints: buried });
        const xs = points.map((p) => p.x), ys = points.map((p) => p.y), around = 160;
        focus({ left: Math.min(...xs) - around, right: Math.max(...xs) + around, top: Math.min(...ys) - around, bottom: Math.max(...ys) + around });
      } });
    } else notify('success', t('the_part_is_on_the_map_ctrl_z_brings'));
    drop();
  }, [shown, proposal, focus, drop]);

  /** A press on the map: it holds the frame or starts a new one. Undefined when the press is to move the view. */
  const press = useCallback((x: number, y: number, zoom: number): PartDrag | undefined => {
    if (!framing) return undefined;
    const held = frame && grabPlace(frame, x, y, zoom);
    if (held) return { ...held, kind: 'part-frame' };
    if (freehand) setLine([{ x, y }]);
    return { kind: 'part-outline', from: { x, y }, line: freehand ? [{ x, y }] : null, before: frame };
  }, [framing, frame, freehand]);
  const drag = useCallback((held: PartDrag, x: number, y: number, zoom: number, keepShape: boolean) => {
    if (held.kind === 'part-frame') { setFrame(dragPlace(held, x, y, !keepShape)); return; }
    if (!held.line) { setFrame(boxFrame(held.from, { x, y })); return; }
    const before = held.line.at(-1)!;
    if (Math.hypot(x - before.x, y - before.y) * zoom < 3) return;
    held.line.push({ x, y });
    setLine([...held.line]);
  }, []);
  const restore = useCallback((held: PartDrag) => {
    setLine(null);
    setFrame(held.kind === 'part-frame' ? held.start : held.before);
  }, []);
  const release = useCallback((held: PartDrag, x: number, y: number, zoom: number) => {
    if (held.kind === 'part-frame') return;
    const drawn = held.line ? (held.line.length > 2 ? lassoFrame(held.line) : null) : boxFrame(held.from, { x, y });
    setLine(null);
    setFrame(drawn && Math.min(drawn.width, drawn.height) * zoom >= CLICK_PX ? drawn : held.before);
  }, []);

  const overlay = useMemo<PartOverlay | null>(() => {
    if (!open) return null;
    if (line) return { outline: line, faint: false, closed: false };
    if (!frame) return null;
    // Once something is drawn the part is what lay on the map of the frame
    const outline = framing ? outlineOf(frame) : proposal?.basis.facts.outline ?? facts?.outline ?? outlineOf(frame);
    return { outline, image: mirror ? outline.map((p) => imagePoint(mirror, p)) : undefined, frame: framing ? frame : undefined, faint: !!shown, closed: true };
  }, [open, line, frame, framing, proposal, facts, mirror, shown]);

  return {
    open, begin, close, drop, again, job, mode, freehand, setFreehand, frame, facts, framing, keep, setKeep, detail, setDetail, draw, step,
    proposals, at, look: (n: number) => { if (n <= proposals.length) setAt(n); }, proposal, outdated, joining: !!wanted, failed: made === 'failed', unfit, shown, take,
    /** What Enter means: to draw while a part is outlined, then to take what is shown */
    go: () => { if (framing) void draw(); else take(); },
    press, drag, release, restore, overlay,
  };
}
export type PartRedraw = ReturnType<typeof usePartRedraw>;
