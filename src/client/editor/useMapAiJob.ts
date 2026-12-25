import { useCallback, useEffect, useRef, useState } from 'react';
import type { MapAiProgress, MapAiStatus } from '@shared/mapgen/api';
import { t } from '../i18n';
import { fetchMapAiProgress, fetchMapAiStatus, mapAiStatusText, newMapAiRequestId } from './mapAiClient';

/** `next` gives the id for the request that is sent now; the progress shown is that of the last one. */
export type MapAiWork<T> = (next: () => string, signal: AbortSignal) => Promise<T>;

/** What a window asks of the Map AI: whether it can draw now, one piece of work at a time, how far it is, and the stop.
 * `open`: the window is there. Closing it stops the work. */
export function useMapAiJob(open = true) {
  const [status, setStatus] = useState<MapAiStatus | null>(null);
  const [unreachable, setUnreachable] = useState(false);
  const [checking, setChecking] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const look = useCallback(() => setAttempt((n) => n + 1), []);
  useEffect(() => {
    if (!open) return;
    const request = new AbortController();
    setChecking(true);
    fetchMapAiStatus(AbortSignal.any([request.signal, AbortSignal.timeout(30000)]))
      .then((next) => { if (!request.signal.aborted) { setStatus(next); setUnreachable(false); } })
      .catch(() => { if (!request.signal.aborted) setUnreachable(true); })
      .finally(() => { if (!request.signal.aborted) setChecking(false); });
    return () => request.abort();
  }, [open, attempt]);

  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<MapAiProgress | null>(null);
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState('');
  const active = useRef<AbortController | null>(null);
  const stop = useCallback(() => {
    active.current?.abort();
    active.current = null;
    setRunning(false);
    setProgress(null);
  }, []);
  useEffect(() => {
    if (!open) return;
    setError('');
    return stop;
  }, [open, stop]);

  /** Undefined when the work was stopped or failed; `error` then says why it failed. */
  const run = useCallback(async <T,>(work: MapAiWork<T>): Promise<T | undefined> => {
    const own = new AbortController(), started = performance.now();
    let id = '';
    active.current?.abort();
    active.current = own;
    setRunning(true);
    setError('');
    setProgress(null);
    setSeconds(0);
    const timer = window.setInterval(() => {
      setSeconds(Math.round((performance.now() - started) / 1000));
      if (id) fetchMapAiProgress(id, own.signal).then((next) => { if (next && !own.signal.aborted) setProgress(next); }).catch(() => undefined);
    }, 700);
    try {
      const result = await work(() => (id = newMapAiRequestId()), own.signal);
      return own.signal.aborted ? undefined : result;
    } catch (failure) {
      if (own.signal.aborted) return undefined;
      setError(failure instanceof TypeError ? t('Could not reach the Map AI. Check that the program is still running.')
        : (failure as Error).message || t('The Map AI could not draw this map.'));
      look();
      return undefined;
    } finally {
      window.clearInterval(timer);
      if (active.current === own) {
        active.current = null;
        setRunning(false);
        setProgress(null);
      }
    }
  }, [look]);

  return {
    status, unreachable, checking, look, running, progress, seconds, error, setError, run, stop,
    /** Why it cannot draw now, or that this is being looked up; empty when it can */
    problem: checking && !status && !unreachable ? t('Checking the Map AI…') : mapAiStatusText(status, unreachable),
  };
}
export type MapAiJobView = ReturnType<typeof useMapAiJob>;
