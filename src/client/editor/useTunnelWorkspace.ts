import { useCallback, useEffect, useMemo, useRef, useState, type RefObject, type SetStateAction } from 'react';
import { NEW_TUNNEL_SETTINGS, generateClimbTunnel, type TunnelPoint, type TunnelSettings } from '@shared/climbTunnel';
import { SOLDAT_MAP_LIMITS, type PmsMapData } from '@shared/pmsParser';
import { rebuildTunnelSection, tunnelSectionPolygonIndices, type TunnelProject, type TunnelSectionChange } from '@shared/tunnelProject';
import type { TunnelSketch } from '@shared/tunnelSketch';
import { EditorDocument, emptySelection, hasTunnelDraft, type EditorDocumentSnapshot, type StepName } from './EditorDocument';
import type { EditorCore } from './useEditorCore';
import type { SectionVariantReport } from './sectionVariantTrials';
import { useDraftRun } from './useDraftRun';
import { useStopRepairs } from './useStopRepairs';
import { useTunnelFullRun } from './useTunnelFullRun';
import type { RepairReport, RepairRequest } from './climbStopRepair';

/** A change of one section that is not applied yet */
interface SectionEdit {
  kind: 'edit';
  project: TunnelProject;
  knot: number;
  changes: TunnelSectionChange;
  repair?: RepairRequest;
}

interface SectionComparison {
  kind: 'compare';
  map: PmsMapData;
  project: TunnelProject;
  knot: number;
  selected: SectionVariantReport | null;
  stop?: TunnelPoint;
  fromSplit?: boolean;
}

const NO_PATH: TunnelPoint[] = [];
/** A slider changes the settings many times a second, and a long tunnel takes 0.15 s to build. */
const SETTINGS_REST = 150;

function useRested<T>(value: T, delay: number) {
  const [rested, setRested] = useState(value);
  useEffect(() => {
    if (rested === value) return;
    const timer = setTimeout(() => setRested(value), delay);
    return () => clearTimeout(timer);
  }, [value, rested, delay]);
  return rested;
}

export type TunnelWorkspace = ReturnType<typeof useTunnelWorkspace>;

export function useTunnelWorkspace(docRef: RefObject<EditorDocument | null>, snapshot: EditorDocumentSnapshot | null,
  setSnapshot: (state: EditorDocumentSnapshot) => void, commitMutation: EditorCore['commitMutation'], active: boolean) {
  const [chosen, setChosen] = useState<number | null>(0);
  const [selectedKnot, setKnot] = useState(1);
  const [work, setWork] = useState<SectionEdit | SectionComparison | null>(null);
  const pending = work?.kind==='edit' ? work : null, comparison = work?.kind==='compare' ? work : null;
  // The settings a new tunnel starts with. Once one is changed, the sketch holds them, so undo brings the old ones back
  const [brush, setBrush] = useState(NEW_TUNNEL_SETTINGS);
  const brushRef = useRef(brush);
  const map = snapshot?.map;
  const tunnels = map?.editorTunnels;
  // After undoing the insert of another tunnel, its restored sketch is shown again instead of the last tunnel
  const index = chosen !== null && tunnels?.length && !(chosen >= tunnels.length && map?.editorSketch)
    ? Math.min(chosen, tunnels.length-1) : null;
  const project = index === null ? undefined : tunnels?.[index];
  const knotIndex = Math.max(1, Math.min(selectedKnot, (project?.knots.length ?? 3)-2));
  const comparing = active && comparison !== null && comparison.map === map &&
    comparison.project === project && comparison.knot === knotIndex;
  const variant = comparing ? comparison.selected : null;
  const manualChanges = pending?.project===project && pending?.knot===knotIndex ? pending?.changes : undefined;
  const changes = variant?.change ?? manualChanges;
  const originalPoint = project?.knots[knotIndex];
  const originalSection = project?.sections[knotIndex-1];
  const point = changes?.point ?? originalPoint;
  const landingHeight = changes?.landingHeight ?? originalSection?.landingHeight ?? 0;
  const bounce = changes?.bounce === undefined ? originalSection?.bounce ?? null : changes.bounce;
  const landingReach = changes?.landingReach ?? originalSection?.landingReach ?? 0;
  const savedWidthOffset = originalSection?.widthOffset ?? 0;
  const widthOffset = changes?.widthOffset ?? savedWidthOffset;
  const modified = Boolean(manualChanges && point && originalPoint && (point.x!==originalPoint.x || point.y!==originalPoint.y ||
    landingHeight!==originalSection?.landingHeight || landingReach!==(originalSection?.landingReach ?? 0) || bounce!==(originalSection?.bounce ?? null) || widthOffset!==savedWidthOffset));
  const sketch = map?.editorSketch;
  const settings = sketch?.settings ?? brush;
  const method = sketch?.method ?? 'draw';
  const path = sketch?.path ?? NO_PATH;

  const creatingTunnel = active && !project && !!map;
  const restedSettings = useRested(settings, SETTINGS_REST);
  const draft = useMemo(() => creatingTunnel && (method==='auto' || path.length>=2)
    ? generateClimbTunnel(restedSettings, method==='draw' ? path : undefined,
      SOLDAT_MAP_LIMITS.maxPolys - (map?.polygons.length ?? 0)) : null,
    [creatingTunnel,method,path,restedSettings,map?.polygons.length]);
  const draftReady = restedSettings===settings;
  // Spawn and flags come with the tunnel when the map has none, until the user decides himself
  const [wantMarkers, setMarkers] = useState<boolean | null>(null);
  const markers = wantMarkers ?? !map?.spawnpoints.length;
  const context = method==='draw' ? map : undefined;
  const draftRun = useDraftRun(useMemo(() => draft && draftReady ? {
    draft, settings:restedSettings, path:context && path, context, markers} : null, [draft,draftReady,restedSettings,context,path,markers]));
  const hasPreview = modified || variant !== null;
  const preview = useMemo(() => active && hasPreview && map && project && changes ?
    rebuildTunnelSection(map, project, knotIndex, changes) : null, [active, hasPreview, map, project, knotIndex, changes]);
  const sectionIndices = useMemo(() => active && map && project ? tunnelSectionPolygonIndices(map,project,knotIndex) : [],
    [active,map,project,knotIndex]);

  const pendingMap = modified && preview?.ok;
  const fullRun = useTunnelFullRun(pendingMap ? preview.map : modified ? undefined : map, pendingMap ? preview.project : project,
    active, pendingMap && map && project ? {map,project} : undefined);
  const {reset:resetRuns,measure:measureRun,remember:rememberRun,reportOf} = fullRun;
  const unedited = reportOf(map,project);
  const stopped = map && project && unedited && !unedited.trial.reached ? {map,project,trial:unedited.trial,sketch:unedited.sketch} : undefined;
  const repairs = useStopRepairs(active ? stopped : undefined);

  // Each comparison belongs to the exact revision the worker received. Revisiting a previous
  // history entry or reopening the inspector must never resurrect an old result.
  useEffect(() => {
    if (comparison && !comparing) setWork(null);
  }, [comparison, comparing]);

  const setComparing = useCallback((enabled: boolean) => {
    if (!enabled) setWork(now => now?.kind==='compare' ? null : now);
    else if (active && map && project && !modified && docRef.current?.getSnapshot().map === map) {
      setWork({kind:'compare', map, project, knot:knotIndex, selected:null});
    }
  }, [active,map,project,modified,knotIndex,docRef]);

  const compareSplit = useCallback((knot: number, stop?:TunnelPoint) => {
    if (!active || !map || !project || modified || docRef.current?.getSnapshot().map !== map ||
      !Number.isInteger(knot) || knot < 1 || knot > project.sections.length) return;
    setKnot(knot);
    setWork({kind:'compare',map,project,knot,selected:null,stop,fromSplit:true});
  },[active,map,project,modified,docRef]);

  const selectVariant = useCallback((selected: SectionVariantReport | null) => {
    if (selected?.reason || !comparing || docRef.current?.getSnapshot().map !== map) return;
    setWork(now => now?.kind==='compare' && now.project === project && now.map === map && now.knot === knotIndex
      ? {...now, selected} : now);
  }, [comparing,map,project,knotIndex,docRef]);

  const setSection = useCallback((knot: number, patch: TunnelSectionChange) => {
    if (comparing || !project || pending?.repair && pending.project===project || knot < 1 || knot >= project.knots.length-1 || (modified && knot!==knotIndex)) return;
    setKnot(knot);
    setWork(now => ({kind:'edit',project,knot,changes:{...(now?.kind==='edit' && now.project===project && now.knot===knot ? now.changes : {}),...patch}}));
  },[project,modified,knotIndex,comparing,pending]);

  const stageRepair = useCallback((source:RepairRequest, candidate:RepairReport) => {
    if (!active || comparing || !candidate.trial || modified && !pending?.repair ||
      source.project!==project || source.map!==map || docRef.current?.getSnapshot().map!==map) return;
    setKnot(candidate.knot);
    setWork({kind:'edit',project:source.project,knot:candidate.knot,changes:candidate.change,repair:source});
  },[active,comparing,modified,pending,project,map,docRef]);

  const repair=manualChanges ? pending?.repair : undefined;
  const selectKnot = useCallback((knot: number) => {
    if (!project || modified || knot < 1 || knot >= project.knots.length-1) return;
    setKnot(knot);
    setWork(comparing && map ? {kind:'compare', map, project, knot, selected:null} : null);
  },[project,map,modified,comparing]);

  const choose = useCallback((i:number | null) => {
    if (modified) return;
    setWork(null);
    setChosen(i);
    setKnot(1);
  },[modified]);

  /** After the insert the sketch is gone: the next tunnel starts with the same settings. */
  const inserted = useCallback((i:number, used:TunnelSettings) => {
    brushRef.current = used;
    setBrush(used);
    choose(i);
  },[choose]);

  /** Leaves the polygons as they are and forgets how they were built, so the map is an ordinary map again. */
  const finish = useCallback(() => {
    const doc = docRef.current;
    if (!doc || !map || !project || modified || doc.getSnapshot().map!==map) return false;
    const others = map.editorTunnels!.filter(item=>item!==project);
    setSnapshot(doc.commit({label:'finish_tunnel',nextMap:{...map,editorTunnels:others.length ? others : undefined}}));
    choose(0);
    return true;
  },[docRef,map,project,modified,setSnapshot,choose]);

  const open = useCallback((next: PmsMapData) => {
    resetRuns();
    setMarkers(null);
    setWork(null);
    setChosen(next.editorSketch ? null : 0);
    setKnot(1);
    brushRef.current = next.editorSketch?.settings ?? NEW_TUNNEL_SETTINGS;
    setBrush(brushRef.current);
  },[resetRuns]);

  const editSketch = useCallback((change: Partial<TunnelSketch>, label: StepName, transactionId?: string) => {
    const doc = docRef.current;
    if (!doc) return;
    const current = doc.getSnapshot().map;
    const base = current.editorSketch ?? { method:'draw', path:NO_PATH, settings:brushRef.current };
    const next = {...base,...change};
    if (next.settings===base.settings && next.method===base.method && next.path===base.path) return;
    setSnapshot(doc.commit({label, nextMap:{...current,editorSketch:next},transactionId}));
  },[docRef,setSnapshot]);

  const setSettings = useCallback((action: SetStateAction<TunnelSettings>) => {
    const prev = docRef.current?.getSnapshot().map.editorSketch?.settings ?? brushRef.current;
    const value = typeof action==='function' ? action(prev) : action;
    const keys = (Object.keys({...prev, ...value}) as (keyof TunnelSettings)[]).filter(k => prev[k] !== value[k]);
    // Moves of one slider merge into one undo step; a different control or a click on a toggle makes its own
    if (keys.length) editSketch({settings:value}, 'tunnel_settings', 'tunnel-settings:' + keys.sort().join(','));
  },[docRef,editSketch]);

  const setMethod = useCallback((method:TunnelSketch['method'])=>editSketch({method},'tunnel_route_mode'),[editSketch]);
  const setPath = useCallback((path:TunnelPoint[]) => {
    const map = docRef.current?.getSnapshot().map;
    if (!path.length && !(map && hasTunnelDraft(map))) return;
    editSketch({method:'draw',path},'edit_tunnel_sketch');
  },[docRef,editSketch]);
  const cancel = useCallback(()=>setWork(null),[]);
  // An unapplied section edit is drawn only in the Climb tunnel tool: leaving the tool discards it, so undo and redo
  // in another tool act on the map instead of on an invisible preview
  useEffect(() => { if (!active) cancel(); }, [active, cancel]);

  const apply = useCallback((candidate?: SectionVariantReport) => {
    const doc = docRef.current;
    if (!doc || index===null || !preview?.ok || !map || !project || doc.getSnapshot().map!==map) return;
    if (comparing && (!candidate || candidate !== variant)) return;
    if (candidate && !comparing) return;
    const updatedTunnels = map.editorTunnels!.map((item,i)=>i===index ? preview.project : item);
    const next = commitMutation(candidate ? 'apply_section_variant' : 'rebuild_tunnel_section',
      {...preview.map,editorTunnels:updatedTunnels},emptySelection(),undefined,{alone:true});
    if (!next) return;
    // The run through the preview went over exactly this terrain
    if (modified && fullRun.report) rememberRun(next.map,updatedTunnels[index],fullRun.report);
    else measureRun(next.map,updatedTunnels[index],unedited);
    cancel();
  },[docRef,map,index,preview,project,commitMutation,comparing,variant,cancel,modified,fullRun.report,rememberRun,measureRun,unedited]);

  const section = fullRun.section?.knot===knotIndex ? fullRun.section : null;
  const shownRun = project ? variant?.trial ?? section?.trial ?? fullRun.report?.trial : draftRun.trial;
  const stop = comparing && comparison.stop ? comparison.stop : shownRun && !shownRun.reached ? shownRun.trace.at(-1) : undefined;

  return { index, project, knotIndex, point, landingHeight, landingReach, bounce, widthOffset, modified, preview, sectionIndices, setSection, stageRepair, repair, changes,
    selectKnot, choose, open, settings, method, path, draft, draftReady, draftRun, markers, setMarkers, setSettings, setMethod, setPath, cancel, apply,
    comparing, setComparing, compareSplit, shownRun, stop, section, repairs,
    fromSplit:comparing && comparison.fromSplit === true,
    variant, selectVariant, hasPreview, inserted, finish, fullRun };
}
