import { useCallback, useEffect, useRef, useState } from 'react';
import type { RepairReport, RepairRequest } from './climbStopRepair';
import { startJob } from './workerJob';

/** The measured repairs of one stopped run. They stay while one of them is previewed, and go with the run. */
export function useStopRepairs(run: RepairRequest | undefined) {
  const [reports, setReports] = useState<RepairReport[]>([]);
  const [phase, setPhase] = useState<'idle' | 'working' | 'done' | 'error'>('idle');
  const worker = useRef<Worker | null>(null);
  const end = useCallback((next: typeof phase) => {
    worker.current?.terminate();
    worker.current = null;
    setPhase(next);
  }, []);
  const cancel = useCallback(() => { end('idle'); setReports([]); }, [end]);
  useEffect(() => cancel, [run?.trial, run?.map, run?.project, cancel]);

  function start() {
    if (worker.current || !run) return;
    setReports([]);
    setPhase('working');
    try {
      worker.current = startJob<{ report?: RepairReport; done?: boolean }>(new Worker(new URL('./climbStopRepair.worker.ts', import.meta.url), { type: 'module' }), run, ({ report, done }, job) => {
        if (worker.current !== job) return;
        if (report) setReports(before => [...before, report]);
        if (done) end('done');
      }, job => { if (worker.current === job) end('error'); });
    } catch { end('error'); }
  }
  return { run, reports, phase, start, cancel };
}
