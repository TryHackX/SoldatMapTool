import { useCallback, useEffect, useRef, useState } from 'react';
import type { PmsMapData } from '@shared/pmsParser';
import type { TunnelProject } from '@shared/tunnelProject';
import { prepareProjectTrial } from './projectTrialRoute';
import type { TunnelTrialRequest, TunnelTrialResult } from './tunnelTrial';
import { RUN_DELAY, startTrial } from './components/tunnelTrialJob';

interface Scope { map: PmsMapData; project: TunnelProject }
interface Report { trial: TunnelTrialResult; reference?: TunnelTrialResult; sketch: boolean }
interface Request extends Scope { reference?: Report; sketch: boolean }
interface SectionRequest extends Scope { knot: number }

/** One simulation in a worker at a time. A new request or none ends the running one. */
function useTrial<T extends Scope>(request: T | null, prepare: (request: T) => TunnelTrialRequest,
  done: (request: T, trial: TunnelTrialResult) => void, fail: (request: T) => void) {
  const latest = useRef({ prepare, done, fail });
  latest.current = { prepare, done, fail };
  useEffect(() => {
    if (!request) return;
    let worker: Worker | undefined;
    try {
      worker = startTrial(latest.current.prepare(request), trial => latest.current.done(request, trial), () => latest.current.fail(request));
    } catch { latest.current.fail(request); }
    return () => {
      if (!worker) return;
      worker.onmessage = null;
      worker.terminate();
    };
  }, [request]);
}

const noMarkers = (trial: TunnelTrialResult) =>
  trial.reason === 'missing-spawn' || trial.reason === 'missing-flag' || trial.reason === 'invalid-route';

/** The runs through a tunnel on the map. A run starts by itself when an edit has rested, and its result belongs to
 * exactly this map and tunnel: undo finds an old one again. `unedited`: the state a pending section edit started from. */
export function useTunnelFullRun(map: PmsMapData | undefined, project: TunnelProject | undefined, active: boolean, unedited?: Scope) {
  const cache = useRef(new WeakMap<PmsMapData, Map<TunnelProject, Report>>());
  const latest = useRef<Request | null>(null);
  const [, setVersion] = useState(0);
  const [request, setRequest] = useState<Request | null>(null);
  const [failure, setFailure] = useState<Scope | null>(null);
  const [cancelled, setCancelled] = useState<Scope | null>(null);
  const [sectionRequest, setSectionRequest] = useState<SectionRequest | null>(null);
  const [sectionResult, setSectionResult] = useState<(SectionRequest & { trial?: TunnelTrialResult }) | null>(null);
  const here = (scope: Scope | null) => !!scope && scope.map === map && scope.project === project;
  const reportOf = useCallback((source?: PmsMapData, tunnel?: TunnelProject) =>
    source && tunnel ? cache.current.get(source)?.get(tunnel) : undefined, []);
  const report = reportOf(map, project);
  const before = reportOf(unedited?.map, unedited?.project);

  const remember = useCallback((source: PmsMapData, tunnel: TunnelProject, measured: Report) => {
    const reports = cache.current.get(source) ?? new Map<TunnelProject, Report>();
    reports.set(tunnel, measured);
    cache.current.set(source, reports);
    setVersion(version => version + 1);
  }, []);

  const measure = useCallback((source: PmsMapData, tunnel: TunnelProject, reference?: Report) => {
    const previous = latest.current;
    const again = previous?.map === source && previous.project === tunnel;
    latest.current = { map: source, project: tunnel, reference: reference ?? (again ? previous.reference : undefined), sketch: false };
    setFailure(null);
    setCancelled(null);
    setRequest(latest.current);
  }, []);
  const again = useCallback(() => { if (map && project) measure(map, project, before); }, [map, project, before, measure]);
  const checkSection = useCallback((knot: number) => {
    if (!map || !project) return;
    setSectionResult(null);
    setSectionRequest({ map, project, knot });
  }, [map, project]);
  const cancel = useCallback(() => {
    if (request) setCancelled(request);
    setRequest(null);
    setSectionRequest(null);
  }, [request]);
  const reset = useCallback(() => {
    setRequest(null);
    setSectionRequest(null);
    setSectionResult(null);
    setFailure(null);
    setCancelled(null);
    latest.current = null;
    cache.current = new WeakMap();
  }, []);

  useTrial(request, ({ map, project, sketch }) => prepareProjectTrial(map, project, undefined, sketch ? 'project' : 'map').request,
    (asked, trial) => {
      // Without a spawn or flag near the tunnel the run goes from end to end of the sketch
      if (!asked.sketch && noMarkers(trial) && prepareProjectTrial(asked.map, asked.project).usesSketchEnds) {
        setRequest({ ...asked, sketch: true });
        return;
      }
      const { reference, sketch } = asked;
      remember(asked.map, asked.project, { trial, sketch, reference: reference?.sketch === sketch ? reference.trial : undefined });
      setRequest(null);
    }, asked => { setFailure(asked); setRequest(null); });
  useTrial(sectionRequest, ({ map, project, knot }) => prepareProjectTrial(map, project, knot).request,
    (asked, trial) => { setSectionResult({ ...asked, trial }); setSectionRequest(null); },
    asked => { setSectionResult(asked); setSectionRequest(null); });

  useEffect(() => {
    if (request && (!active || !here(request))) setRequest(null);
    if (sectionRequest && (!active || !here(sectionRequest))) setSectionRequest(null);
  }, [active, map, project, request, sectionRequest]);

  const idle = !report && !here(request) && !here(failure) && !here(cancelled);
  useEffect(() => {
    if (!active || !map || !project || !idle) return;
    const timer = setTimeout(() => measure(map, project, before), RUN_DELAY);
    return () => clearTimeout(timer);
  }, [active, map, project, idle, before, measure]);

  return { report, reportOf, remember, measure, again, checkSection, cancel, reset,
    section: here(sectionResult) ? sectionResult : null,
    busy: active && (here(request) || here(sectionRequest)),
    error: here(failure) };
}
