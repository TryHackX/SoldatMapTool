import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PmsMapData } from '@shared/pmsParser';
import type { Point } from '@shared/polygonGeometry';
import { REACH_CELL } from '@shared/soldierReach';
import type { ReachPicture, ReachRequest } from './reachPicture';
import { startJob } from './workerJob';

/** The search starts when the map has not changed for this many milliseconds. */
export const REACH_DELAY = 600;

/** Only Alpha red, only Bravo blue, both green */
export const REACH_COLOURS = ['#ef4444', '#3b82f6', '#22c55e'] as const;

export interface ReachOverlay {
  picture: HTMLCanvasElement | null;
  left: number;
  top: number;
  width: number;
  height: number;
  from?: Point;
}

function paint({ cells, columns, rows }: ReachPicture): HTMLCanvasElement | null {
  const canvas = document.createElement('canvas'), ctx = cells.length ? canvas.getContext('2d') : null;
  if (!ctx) return null;
  canvas.width = columns;
  canvas.height = rows;
  const image = ctx.createImageData(columns, rows), pixels = new Uint32Array(image.data.buffer);
  const colours = REACH_COLOURS.map((c) => 0xff000000 | (parseInt(c.slice(5), 16) << 16) | (parseInt(c.slice(3, 5), 16) << 8) | parseInt(c.slice(1, 3), 16));
  cells.forEach((who, i) => { if (who) pixels[i] = colours[who - 1]; });
  ctx.putImageData(image, 0, 0);
  return canvas;
}

/**
 * Where a soldier can get to on the open map. The search runs in a worker, once the map has rested, while the view is
 * shown or `asked` for by the checks. Until the new answer is there the last one stays, marked as `pending`.
 */
export function useReach(map: PmsMapData | null, asked: boolean) {
  const [shown, setShown] = useState(false);
  const [from, setFrom] = useState<Point>();
  const [picking, setPicking] = useState(false);
  const [answer, setAnswer] = useState<{ request: object; picture: ReachPicture } | null>(null);
  const [failed, setFailed] = useState(false);
  const job = useRef<Worker | null>(null);
  const needed = !!map && (shown || asked);
  const { polygons, spawnpoints, startJetGame } = map ?? {}, start = shown ? from : undefined;

  const request = useMemo<ReachRequest | null>(
    () => (polygons && spawnpoints ? { map: { polygons, spawnpoints, startJetGame: startJetGame ?? 0 }, from: start } : null),
    [polygons, spawnpoints, startJetGame, start]
  );
  const known = !!request && answer?.request === request;
  useEffect(() => {
    if (!needed || !request || known) return;
    setFailed(false);
    const timer = setTimeout(() => {
      try {
        job.current = startJob<ReachPicture>(new Worker(new URL('./reach.worker.ts', import.meta.url), { type: 'module' }), request, (picture, worker) => {
          worker.terminate();
          if (job.current === worker) setAnswer({ request, picture });
        }, (worker) => { if (job.current === worker) setFailed(true); });
      } catch { setFailed(true); }
    }, REACH_DELAY);
    return () => {
      clearTimeout(timer);
      job.current?.terminate();
      job.current = null;
    };
  }, [needed, request, known]);

  const toggle = useCallback(() => {
    setShown((on) => !on);
    setPicking(false);
    setFrom(undefined);
  }, []);
  /** Another map: nothing of the last one stays */
  const reset = useCallback(() => {
    setShown(false);
    setPicking(false);
    setFrom(undefined);
    setAnswer(null);
  }, []);
  const choosePoint = useCallback((point: Point) => {
    setFrom(point);
    setPicking(false);
  }, []);
  const fromAllStarts = useCallback(() => {
    setFrom(undefined);
    setPicking(false);
  }, []);

  const picture = needed ? answer?.picture ?? null : null;
  const overlay = useMemo<ReachOverlay | null>(() => {
    if (!shown || !picture) return null;
    return { picture: paint(picture), left: picture.left, top: picture.top, width: picture.columns * REACH_CELL, height: picture.rows * REACH_CELL, from };
  }, [shown, picture, from]);
  return { shown, toggle, reset, from, picking, setPicking, choosePoint, fromAllStarts, picture, overlay, pending: needed && !known && !failed, failed: needed && failed };
}
export type ReachView = ReturnType<typeof useReach>;
